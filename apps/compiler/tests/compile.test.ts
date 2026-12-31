import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { trimToSize } from "../src/cleanup.ts";
import { checkSandbox } from "../src/sandbox.ts";

const available = await checkSandbox().then(
  () => true,
  () => false,
);

const HYPERREF = "\\usepackage{hyperref}";

function source(body: string, preamble = "") {
  return `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`;
}

describe.skipIf(!available)("project build cache", () => {
  let root: string;
  let compileJob: typeof import("../src/compile.ts").compileJob;
  let jobs = 0;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "backslash-compile-test-"));
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("COMPILE_DIR", join(root, "compiles"));
    vi.stubEnv("CACHE_DIR", join(root, "cache"));
    vi.stubEnv("BLOB_DIR", join(root, "blobs"));
    ({ compileJob } = await import("../src/compile.ts"));
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  const compile = (projectId: string, content: string, others: Record<string, string> = {}) =>
    compileJob(`job${jobs++}`, {
      projectId,
      mainFile: "main.tex",
      files: Object.entries({ "main.tex": content, ...others }).map(([path, text]) => ({
        path,
        content: text,
      })),
    });
  const cached = (projectId: string) => readdir(join(root, "cache", projectId)).catch(() => []);

  test("survives a mistake in the document", async () => {
    const id = "survivesmistake1";
    const good = source("\\tableofcontents\\section{One}");
    expect((await compile(id, good)).status).toBe("success");

    const broken = await compile(id, source("\\tableofcontents\\section{One}\\nope"));
    expect(broken.errors[0]).toMatchObject({ file: "main.tex", line: 4 });
    expect(await cached(id)).toContain("output.aux");
    expect((await compile(id, good)).status).toBe("success");
  });

  test("never fails a document that compiles from scratch", async () => {
    const id = "stalecachefiles1";
    const macro = "\\newcommand{\\gone}{Gone}";
    const heading = "\\tableofcontents\\section{\\protect\\gone}";
    expect((await compile(id, source(heading, macro))).status).toBe("success");
    const result = await compile(id, source("\\tableofcontents\\section{One}"));
    expect(result).toMatchObject({ status: "success", errors: [] });
  });

  test("may be incomplete", async () => {
    const id = "incompletecache1";
    const bib = { "refs.bib": "@book{a, author={A}, title={T}, publisher={P}, year={2020}}" };
    const cite = "\\cite{a}\\bibliographystyle{plain}\\bibliography{refs}";
    expect((await compile(id, source(cite), bib)).status).toBe("success");
    await rm(join(root, "cache", id, "output.aux"));
    expect((await compile(id, source(`Edited ${cite}`), bib)).status).toBe("success");
  });

  test("is not trusted after two failures in a row", async () => {
    const id = "poisonedcache001";
    const body = "\\makeatletter\\ifdefined\\poison\\nope\\fi\\makeatother Hi";
    expect((await compile(id, source(body, HYPERREF))).status).toBe("success");
    await writeFile(join(root, "cache", id, "output.aux"), "\\relax\\gdef\\poison{}\n");

    expect((await compile(id, source(`${body}!`, HYPERREF))).status).toBe("error");
    expect((await compile(id, source(`${body}!`, HYPERREF))).status).toBe("success");
  });

  test("is dropped when a build without it fails differently", async () => {
    const id = "poisonedcache002";
    const body = "\\makeatletter\\ifdefined\\poison\\nope\\fi\\makeatother Hi";
    expect((await compile(id, source(body, HYPERREF))).status).toBe("success");
    await writeFile(join(root, "cache", id, "output.aux"), "\\relax\\gdef\\poison{}\n");

    expect((await compile(id, source(`${body}!`, HYPERREF))).status).toBe("error");
    expect((await compile(id, source(`${body}\n\\typo`, HYPERREF))).status).toBe("error");
    expect((await compile(id, source(`${body}!`, HYPERREF))).status).toBe("success");
  });

  test("outlives the same mistake made twice", async () => {
    const id = "samemistake00001";
    expect((await compile(id, source("Hi"))).status).toBe("success");
    expect((await compile(id, source("Hi \\typo"))).status).toBe("error");
    expect((await compile(id, source("Hi \\typo"))).status).toBe("error");
    expect(await cached(id)).toContain("output.aux");
  });
});

test("trimming keeps the most recently used directories", async () => {
  const root = await mkdtemp(join(tmpdir(), "backslash-trim-test-"));
  try {
    for (const [name, age] of [
      ["old", 300],
      ["recent", 200],
      ["newest", 100],
    ] satisfies [string, number][]) {
      await mkdir(join(root, name, "nested"), { recursive: true });
      await writeFile(join(root, name, "nested", "file"), Buffer.alloc(400));
      const time = Date.now() / 1000 - age;
      await utimes(join(root, name), time, time);
    }
    await trimToSize(root, 1000);
    expect((await readdir(root)).toSorted()).toEqual(["newest", "recent"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an oversized cache doesn't evict older ones that still fit", async () => {
  const root = await mkdtemp(join(tmpdir(), "backslash-trim-test-"));
  try {
    for (const [name, size, ageMs] of [
      ["newest", 400, 0],
      ["oversized", 900, 1000],
      ["oldest", 400, 2000],
    ] as const) {
      await mkdir(join(root, name));
      await writeFile(join(root, name, "output.aux"), "x".repeat(size));
      const usedAt = new Date(Date.now() - ageMs);
      await utimes(join(root, name), usedAt, usedAt);
    }
    await trimToSize(root, 1000);
    expect((await readdir(root)).toSorted()).toEqual(["newest", "oldest"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
