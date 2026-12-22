import { PdfInspectResult, type PdfInspectRequest } from "@backslash/shared";
import type { QueueEvents } from "bullmq";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

export type PdfInspectBackend = {
  inspect(request: PdfInspectRequest): Promise<PdfInspectResult>;
  cachePath(cacheFile: string): string;
};

export interface PdfInspectJob {
  waitUntilFinished(events: QueueEvents, ttl?: number): Promise<PdfInspectResult>;
  getState(): Promise<string>;
  remove(): Promise<void>;
}

export interface PdfInspectQueue {
  add(name: "pdf", data: PdfInspectRequest): Promise<PdfInspectJob>;
}

const WAIT_MS = 20_000;

async function readCachedRender(
  compileDir: string,
  pdfHash: string,
  page: number,
  dpi: number,
): Promise<PdfInspectResult | null> {
  const dirName = `pdf-${pdfHash}`;
  const fileName = `p${page}-${dpi}.png`;
  const cacheDir = join(compileDir, dirName);
  const [pngStat, pagesRaw] = await Promise.all([
    stat(join(cacheDir, fileName)).catch(() => null),
    readFile(join(cacheDir, "pages.txt"), "utf8").catch(() => null),
  ]);
  if (!pngStat?.isFile() || pagesRaw === null) return null;
  const totalPages = Number.parseInt(pagesRaw.trim(), 10);
  if (!Number.isInteger(totalPages) || totalPages < 1 || page > totalPages) return null;
  return {
    kind: "render",
    page,
    totalPages,
    cacheFile: `${dirName}/${fileName}`,
    size: pngStat.size,
  };
}

export function queuePdfBackend(
  queue: PdfInspectQueue,
  events: QueueEvents,
  compileDir: string,
): PdfInspectBackend {
  return {
    async inspect(request) {
      if (request.kind === "render") {
        const cached = await readCachedRender(
          compileDir,
          request.pdfHash,
          request.page,
          request.dpi,
        );
        if (cached) return cached;
      }

      const job = await queue.add("pdf", request);
      try {
        const raw = await job.waitUntilFinished(events, WAIT_MS);
        const parsed = PdfInspectResult.safeParse(raw);
        if (!parsed.success) return { kind: "error", message: "Invalid PDF inspection result" };
        return parsed.data;
      } catch (err) {
        const state = await job.getState();
        if (state === "waiting") await job.remove().catch(() => {});
        if (
          state === "waiting" ||
          state === "active" ||
          (err instanceof Error && /timed out/i.test(err.message))
        ) {
          return { kind: "error", message: "PDF inspection timed out" };
        }
        throw err;
      }
    },
    cachePath: (cacheFile) => join(compileDir, cacheFile),
  };
}
