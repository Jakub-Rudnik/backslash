import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { saveCache } from "../src/cache.ts";
import { checkSandbox, runLatexmk } from "../src/sandbox.ts";

const available = await checkSandbox().then(
  () => true,
  () => false,
);

const SECRET = "TOPSECRETVALUE";

describe.skipIf(!available)("compile sandbox", () => {
  let root: string;
  let input: string;
  let output: string;
  let cache: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "backslash-sandbox-test-"));
    input = join(root, "job.input");
    output = join(root, "job");
    cache = join(root, "cache");
    await mkdir(input);
    await mkdir(output);
    await writeFile(join(root, "secret.tex"), SECRET);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function compile(body: string, timeoutMs = 20_000) {
    const source = `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;
    await writeFile(join(input, "main.tex"), source);
    const run = await runLatexmk(input, cache, output, "main.tex", timeoutMs);
    const log = await readFile(join(output, "output.log"), "utf8").catch(() => "");
    return { run, log };
  }

  test("compiles and returns only the files the build produced", async () => {
    const { run } = await compile("Hello");
    expect(run.code).toBe(0);
    const files = await readdir(output);
    expect(files).toContain("output.pdf");
    expect(files).not.toContain("main.tex");
  });

  test("can't read files outside the project by absolute path", async () => {
    const { run, log } = await compile(`\\input{${join(root, "secret.tex")}}`);
    expect(run.code).not.toBe(0);
    expect(log).toContain("not found");
    expect(log + run.output).not.toContain(SECRET);
  });

  test("can't read files outside the project by relative path", async () => {
    const { run, log } = await compile("\\input{../secret.tex}");
    expect(run.code).not.toBe(0);
    expect(log + run.output).not.toContain(SECRET);
  });

  test("can't read the host file system", async () => {
    const { run, log } = await compile(`\\input{${join(process.cwd(), "package.json")}}`);
    expect(run.code).not.toBe(0);
    expect(log).toContain("not found");
  });

  test("is killed when it runs too long", async () => {
    const started = Date.now();
    const { run } = await compile("\\loop\\iftrue\\repeat", 1500);
    expect(run.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test("runaway macros hit TeX's own limits instead of the host's", async () => {
    for (const body of [
      "\\def\\a{\\a\\a}\\a",
      "\\def\\x{aaaaaaaaaa}\\loop\\edef\\x{\\x\\x}\\iftrue\\repeat",
    ]) {
      await rm(join(output, "output.log"), { force: true });
      const { run, log } = await compile(body);
      expect(run.timedOut).toBe(false);
      expect(run.code).not.toBe(0);
      expect(log).toContain("TeX capacity exceeded");
    }
  });

  test("can't run shell commands", async () => {
    const { run } = await compile("\\immediate\\write18{touch pwned.txt}Hello");
    expect(run.code).toBe(0);
    expect(await readdir(output)).not.toContain("pwned.txt");
  });

  test("reuses the project's build cache", async () => {
    const body = "\\tableofcontents\\section{One}";
    expect((await compile(body)).run.code).toBe(0);
    await saveCache(output, cache, new Set(["main.tex"]), "job1");
    expect(await readdir(cache)).not.toContain("main.tex");

    output = join(root, "job2");
    await mkdir(output);
    const { run } = await compile(body);
    expect(run.code).toBe(0);
    expect(run.output).toContain("up-to-date");
    expect(await readdir(output)).toContain("output.pdf");
  });

  test("the cache never brings back the project's own files", async () => {
    await writeFile(join(input, "chapter.tex"), "Chapter");
    expect((await compile("\\input{chapter}")).run.code).toBe(0);
    await writeFile(join(output, "chapter.tex"), "Changed during the build");
    await saveCache(output, cache, new Set(["main.tex", "chapter.tex"]), "job1");
    const cached = await readdir(cache);
    expect(cached).toContain("output.aux");
    expect(cached).not.toContain("chapter.tex");
  });
});
