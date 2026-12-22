import {
  PdfInspectRequest,
  type PdfInspectResult,
  type PdfRenderRequest,
  type PdfRenderResult,
  type PdfTextRequest,
} from "@backslash/shared";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSandboxedPdf } from "./sandbox.ts";

const MAX_PNG_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_BYTES = 64 * 1024;
const PDFINFO_FAILED = 2;
const INVALID_PAGE_COUNT = 3;
const PAGE_OUT_OF_RANGE = 4;

const EXTRACT_PAGES_SNIPPET = `
info=$(pdfinfo /in/input.pdf) || exit ${PDFINFO_FAILED}
pages=""
while IFS= read -r line; do
  case "$line" in
    Pages:*)
      set -- \${line#Pages:}
      pages=$1
      break
      ;;
  esac
done <<EOF
$info
EOF
case "$pages" in
  ''|*[!0-9]*) exit ${INVALID_PAGE_COUNT} ;;
esac
if [ "$pages" -lt 1 ]; then exit ${INVALID_PAGE_COUNT}; fi
printf '%s\\n' "$pages" > /out/pages.txt
`;

const RENDER_SCRIPT = `
page=$1
dpi=$2
set -f
${EXTRACT_PAGES_SNIPPET}
if [ "$page" -gt "$pages" ]; then exit ${PAGE_OUT_OF_RANGE}; fi
pdftoppm -png -r "$dpi" -f "$page" -l "$page" -singlefile /in/input.pdf /out/page
`;

const TEXT_SCRIPT = `
from=$1
to=$2
set -f
${EXTRACT_PAGES_SNIPPET}
if [ "$from" -gt "$pages" ]; then exit ${PAGE_OUT_OF_RANGE}; fi
if [ "$to" -gt "$pages" ]; then to=$pages; fi
pdftotext -f "$from" -l "$to" /in/input.pdf -
`;

export interface PdfInspectDirs {
  blobDir: string;
  compileDir: string;
}

async function resolveDirs(dirs?: PdfInspectDirs): Promise<PdfInspectDirs> {
  if (dirs) return dirs;
  const { env } = await import("./config.ts");
  return { blobDir: env.BLOB_DIR, compileDir: env.COMPILE_DIR };
}

function parsePositiveInt(raw: string): number | null {
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1 ? value : null;
}

async function readPagesCount(path: string): Promise<number | null> {
  const raw = await readFile(path, "utf8").catch(() => null);
  return raw === null ? null : parsePositiveInt(raw.trim());
}

function sliceUtf8Bytes(buf: Buffer, maxBytes: number): string {
  if (buf.length <= maxBytes) return buf.toString("utf8");
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  return buf.subarray(0, end).toString("utf8");
}

async function readCachedRender(
  cachedPng: string,
  pagesFile: string,
  page: number,
  cacheFile: string,
): Promise<PdfRenderResult | null> {
  const [pngStat, totalPages] = await Promise.all([
    stat(cachedPng).catch(() => null),
    readPagesCount(pagesFile),
  ]);
  if (
    !pngStat?.isFile() ||
    pngStat.size === 0 ||
    pngStat.size > MAX_PNG_BYTES ||
    totalPages === null ||
    page > totalPages
  ) {
    return null;
  }
  return {
    kind: "render",
    page,
    totalPages,
    cacheFile,
    size: pngStat.size,
  };
}

async function renderPdfPage(
  request: PdfRenderRequest,
  pdfPath: string,
  compileDir: string,
): Promise<PdfInspectResult> {
  const cacheDirName = `pdf-${request.pdfHash}`;
  const cacheDir = join(compileDir, cacheDirName);
  const cacheFile = `${cacheDirName}/p${request.page}-${request.dpi}.png`;
  const cachedPng = join(compileDir, cacheFile);
  const pagesFile = join(cacheDir, "pages.txt");

  const cached = await readCachedRender(cachedPng, pagesFile, request.page, cacheFile);
  if (cached) return cached;

  const tmpOut = await mkdtemp(join(tmpdir(), "backslash-pdf-"));
  const token = randomUUID();
  const tmpPages = join(cacheDir, `.pages.${token}.tmp`);
  const tmpPng = join(cacheDir, `.p${request.page}-${request.dpi}.${token}.tmp`);
  try {
    const run = await runSandboxedPdf(pdfPath, tmpOut, RENDER_SCRIPT, [
      String(request.page),
      String(request.dpi),
    ]);
    if (run.timedOut) {
      return { kind: "error", message: "PDF rendering timed out" };
    }

    const totalPages = await readPagesCount(join(tmpOut, "pages.txt"));
    if (run.code === PAGE_OUT_OF_RANGE && totalPages !== null) {
      return {
        kind: "error",
        message: `Page ${request.page} out of range (PDF has ${totalPages} pages)`,
      };
    }
    if (run.code !== 0 || totalPages === null) {
      return { kind: "error", message: "Failed to render PDF page" };
    }

    const renderedPng = join(tmpOut, "page.png");
    const pngStat = await stat(renderedPng).catch(() => null);
    if (!pngStat?.isFile() || pngStat.size === 0) {
      return { kind: "error", message: "Failed to render PDF page" };
    }
    if (pngStat.size > MAX_PNG_BYTES) {
      return { kind: "error", message: "Rendered PDF page exceeds maximum size limit" };
    }

    await mkdir(cacheDir, { recursive: true });
    await writeFile(tmpPages, String(totalPages));
    await rename(tmpPages, pagesFile);
    await copyFile(renderedPng, tmpPng);
    await rename(tmpPng, cachedPng);

    return {
      kind: "render",
      page: request.page,
      totalPages,
      cacheFile,
      size: pngStat.size,
    };
  } finally {
    await Promise.all([
      rm(tmpOut, { recursive: true, force: true }),
      rm(tmpPages, { force: true }),
      rm(tmpPng, { force: true }),
    ]);
  }
}

async function extractPdfText(request: PdfTextRequest, pdfPath: string): Promise<PdfInspectResult> {
  if (request.toPage < request.fromPage) {
    return { kind: "error", message: "Invalid page range: toPage must be >= fromPage" };
  }

  const tmpOut = await mkdtemp(join(tmpdir(), "backslash-pdf-"));
  try {
    const run = await runSandboxedPdf(pdfPath, tmpOut, TEXT_SCRIPT, [
      String(request.fromPage),
      String(request.toPage),
    ]);
    if (run.timedOut) {
      return { kind: "error", message: "PDF text extraction timed out" };
    }

    const totalPages = await readPagesCount(join(tmpOut, "pages.txt"));
    if (run.code === PAGE_OUT_OF_RANGE && totalPages !== null) {
      return {
        kind: "error",
        message: `Page ${request.fromPage} out of range (PDF has ${totalPages} pages)`,
      };
    }
    if (run.code !== 0 || totalPages === null) {
      return { kind: "error", message: "Failed to extract PDF text" };
    }

    const actualToPage = Math.min(request.toPage, totalPages);
    const truncated = run.stdoutTruncated || run.stdout.length > MAX_TEXT_BYTES;
    const text = sliceUtf8Bytes(run.stdout, MAX_TEXT_BYTES);

    return {
      kind: "text",
      totalPages,
      fromPage: request.fromPage,
      toPage: actualToPage,
      text,
      truncated,
    };
  } finally {
    await rm(tmpOut, { recursive: true, force: true });
  }
}

export async function pdfInspectJob(
  request: PdfInspectRequest,
  dirs?: PdfInspectDirs,
): Promise<PdfInspectResult> {
  const parsed = PdfInspectRequest.safeParse(request);
  if (!parsed.success) {
    return { kind: "error", message: "Invalid PDF inspection request" };
  }

  const { blobDir, compileDir } = await resolveDirs(dirs);
  const pdfPath = join(blobDir, parsed.data.pdfHash);
  const pdfStat = await stat(pdfPath).catch(() => null);
  if (!pdfStat?.isFile()) {
    return { kind: "error", message: "PDF not found on server" };
  }

  if (parsed.data.kind === "render") {
    return renderPdfPage(parsed.data, pdfPath, compileDir);
  }
  return extractPdfText(parsed.data, pdfPath);
}
