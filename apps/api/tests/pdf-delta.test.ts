import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { offeredDictionary, pdfDelta, servedPdfs } from "../src/features/compile/pdf-delta.ts";

const HEADER_SIZE = 40;
const digest = (data: Buffer) => createHash("sha256").update(data).digest();

describe("PDF delta", () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "pdf-delta-"));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  async function delta(previous: Buffer, next: Buffer) {
    const [from, to] = [join(dir, "previous"), join(dir, "next")];
    await Promise.all([writeFile(from, previous), writeFile(to, next)]);
    const hash = digest(previous).toString("hex");
    return pdfDelta({ path: from, hash }, { path: to, size: next.length });
  }

  test.each([1, 10])("sends only what changed in a %i MB PDF", async (megabytes) => {
    const images = randomBytes(megabytes * 1024 * 1024);
    const previous = Buffer.concat([Buffer.from("%PDF-1.5 page one"), images]);
    const next = Buffer.concat([Buffer.from("%PDF-1.5 page one, edited"), images]);
    const body = await delta(previous, next);

    expect(body!.length).toBeLessThan(2048);
    expect(body!.subarray(0, 8).toString("hex")).toBe("5e2a4d1820000000");
    expect(body!.subarray(8, HEADER_SIZE)).toEqual(digest(previous));
    const decoded = zstdDecompressSync(body!.subarray(HEADER_SIZE), { dictionary: previous });
    expect(decoded.equals(next)).toBe(true);
  });

  test("falls back to the whole PDF when the browser couldn't decode a delta", async () => {
    expect(await delta(randomBytes(1024), randomBytes(9 * 1024 * 1024))).toBeNull();
    const missing = { path: join(dir, "gone"), hash: "0".repeat(64) };
    expect(await pdfDelta(missing, { path: join(dir, "next"), size: 10 })).toBeNull();
  });

  test("falls back to the whole PDF when a delta would save little", async () => {
    expect(await delta(randomBytes(1024 * 1024), randomBytes(1024 * 1024))).toBeNull();
  });

  test("shares work between viewers and caps how many deltas run at once", async () => {
    const shared = randomBytes(200_000);
    const pdfs = await Promise.all(
      ["a", "b", "c", "d"].map(async (name) => {
        const path = join(dir, name);
        await writeFile(path, Buffer.concat([Buffer.from(name), shared]));
        return { path, hash: "0".repeat(64), size: shared.length + 1 };
      }),
    );
    const [a, b, c, d] = pdfs;
    const first = pdfDelta(a!, b!);
    expect(pdfDelta(a!, b!)).toBe(first);
    const second = pdfDelta(a!, c!);
    expect(await pdfDelta(a!, d!)).toBeNull();
    expect(await Promise.all([first, second])).not.toContain(null);
    expect(await pdfDelta(a!, d!)).not.toBeNull();
  });

  test("reads the offered dictionary only when the browser accepts dcz", () => {
    const hash = digest(Buffer.from("pdf"));
    const offered = `:${hash.toString("base64")}:`;
    expect(offeredDictionary(offered, "gzip, br, dcb, dcz")).toBe(hash.toString("hex"));
    expect(offeredDictionary(offered, "gzip, br, zstd")).toBeNull();
    expect(offeredDictionary(undefined, "dcz")).toBeNull();
    expect(offeredDictionary(":../../etc/passwd:", "dcz")).toBeNull();
  });

  test("remembers which project a PDF was served to", () => {
    const served = servedPdfs();
    served.add("project-a", "hash");
    expect(served.has("project-a", "hash")).toBe(true);
    expect(served.has("project-b", "hash")).toBe(false);
  });
});
