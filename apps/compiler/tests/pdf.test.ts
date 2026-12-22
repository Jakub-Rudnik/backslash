import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { pdfInspectJob } from "../src/pdf.ts";
import { checkSandbox, runSandboxedPdf } from "../src/sandbox.ts";

const available = await checkSandbox().then(
  () => true,
  () => false,
);

const SAMPLE_PDF = resolve(import.meta.dirname, "../../web/public/sample.pdf");
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe.skipIf(!available)("pdf inspection sandbox", () => {
  let root: string;
  let blobDir: string;
  let compileDir: string;
  let sampleHash: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "backslash-pdf-test-"));
    blobDir = join(root, "blobs");
    compileDir = join(root, "compiles");
    await mkdir(blobDir);
    await mkdir(compileDir);
    const bytes = await readFile(SAMPLE_PDF);
    sampleHash = createHash("sha256").update(bytes).digest("hex");
    await writeFile(join(blobDir, sampleHash), bytes);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("renders page 1 to a valid PNG and hits disk cache on repeat call", async () => {
    const first = await pdfInspectJob(
      { kind: "render", pdfHash: sampleHash, page: 1, dpi: 120 },
      { blobDir, compileDir },
    );
    expect(first.kind).toBe("render");
    if (first.kind !== "render") return;

    expect(first.page).toBe(1);
    expect(first.totalPages).toBeGreaterThanOrEqual(1);
    expect(first.cacheFile).toBe(`pdf-${sampleHash}/p1-120.png`);
    expect(first.size).toBeGreaterThan(PNG_MAGIC.length);

    const png = await readFile(join(compileDir, first.cacheFile));
    expect(png.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)).toBe(true);
    expect(png.length).toBe(first.size);

    await writeFile(join(blobDir, sampleHash), "not-a-pdf");

    const second = await pdfInspectJob(
      { kind: "render", pdfHash: sampleHash, page: 1, dpi: 120 },
      { blobDir, compileDir },
    );
    expect(second).toEqual(first);
  });

  test("returns out of range error when rendering beyond last page", async () => {
    const result = await pdfInspectJob(
      { kind: "render", pdfHash: sampleHash, page: 999, dpi: 120 },
      { blobDir, compileDir },
    );
    expect(result.kind).toBe("error");
    if (result.kind !== "error") return;
    expect(result.message).toMatch(/out of range/);
  });

  test("extracts text from page 1 and clamps toPage to totalPages", async () => {
    const result = await pdfInspectJob(
      { kind: "text", pdfHash: sampleHash, fromPage: 1, toPage: 1 },
      { blobDir, compileDir },
    );
    expect(result.kind).toBe("text");
    if (result.kind !== "text") return;
    expect(result.totalPages).toBeGreaterThanOrEqual(1);
    expect(result.fromPage).toBe(1);
    expect(result.toPage).toBe(1);
    expect(result.truncated).toBe(false);
    expect(result.text.trim().length).toBeGreaterThan(0);

    const clamped = await pdfInspectJob(
      { kind: "text", pdfHash: sampleHash, fromPage: 1, toPage: 50 },
      { blobDir, compileDir },
    );
    expect(clamped.kind).toBe("text");
    if (clamped.kind !== "text") return;
    expect(clamped.toPage).toBe(clamped.totalPages);
  });

  test("returns out of range error when text fromPage exceeds totalPages", async () => {
    const result = await pdfInspectJob(
      { kind: "text", pdfHash: sampleHash, fromPage: 999, toPage: 999 },
      { blobDir, compileDir },
    );
    expect(result.kind).toBe("error");
    if (result.kind !== "error") return;
    expect(result.message).toMatch(/out of range/);
  });

  test("returns not found error for missing PDF hash", async () => {
    const missingHash = "0".repeat(64);
    const result = await pdfInspectJob(
      { kind: "render", pdfHash: missingHash, page: 1, dpi: 120 },
      { blobDir, compileDir },
    );
    expect(result.kind).toBe("error");
    if (result.kind !== "error") return;
    expect(result.message).toMatch(/not found/i);
  });

  test("isolates PDF sandbox from host files and kills on timeout", async () => {
    const outDir = join(root, "out");
    await mkdir(outDir);
    const secretPath = join(blobDir, "secret.txt");
    await writeFile(secretPath, "TOPSECRET");

    const isolated = await runSandboxedPdf(
      join(blobDir, sampleHash),
      outDir,
      'cat "$1" 2>&1 || true',
      [secretPath],
    );
    expect(isolated.stdout.toString("utf8")).not.toContain("TOPSECRET");

    const started = Date.now();
    const timedOut = await runSandboxedPdf(
      join(blobDir, sampleHash),
      outDir,
      "while :; do :; done",
      [],
      400,
    );
    expect(timedOut.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
