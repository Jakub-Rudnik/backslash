import { ProjectId, type CompileJobData, type CompileResult } from "@backslash/shared";
import { copyFile, mkdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { saveCache } from "./cache.ts";
import { env } from "./config.ts";
import { parseLog } from "./parse-log.ts";
import { INPUT_TOO_LARGE, OUTPUT, OUTPUT_FAILED, runLatexmk, type LatexmkRun } from "./sandbox.ts";

const MAX_LOG_LENGTH = 200_000;

type Build = { run: LatexmkRun; result: CompileResult };

const suspectCaches = new Set<string>();

async function exists(path: string) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function markUsed(cacheDir: string) {
  const now = new Date();
  try {
    await utimes(cacheDir, now, now);
    return true;
  } catch {
    return false;
  }
}

class MissingBlobError extends Error {
  constructor(readonly path: string) {
    super(`Uploaded file missing on server: ${path}`);
  }
}

async function writeFiles(dir: string, files: CompileJobData["files"]) {
  for (const file of files) {
    const target = resolve(dir, file.path);
    if (!target.startsWith(dir + sep)) throw new Error(`Invalid path: ${file.path}`);
    await mkdir(dirname(target), { recursive: true });
    if ("content" in file) {
      await writeFile(target, file.content);
    } else {
      await copyFile(join(env.BLOB_DIR, file.hash), target).catch((err: NodeJS.ErrnoException) => {
        throw err.code === "ENOENT" ? new MissingBlobError(file.path) : err;
      });
    }
  }
}

export async function compileJob(
  jobId: string,
  { files, mainFile, projectId }: CompileJobData,
): Promise<CompileResult> {
  const outputDir = resolve(env.COMPILE_DIR, jobId);
  const inputDir = `${outputDir}.input`;
  const cacheDir = resolve(env.CACHE_DIR, ProjectId.parse(projectId));
  const deadline = Date.now() + env.COMPILE_TIMEOUT_MS;

  async function build(cache: string | null): Promise<Build> {
    await rm(outputDir, { recursive: true, force: true });
    await mkdir(outputDir, { recursive: true });
    const timeoutMs = Math.max(1, deadline - Date.now());
    const run = await runLatexmk(inputDir, cache, outputDir, mainFile, timeoutMs);
    return { run, result: await readResult(outputDir, files, run) };
  }

  try {
    await mkdir(inputDir, { recursive: true });
    await writeFiles(inputDir, files);
    const cached = await markUsed(cacheDir);
    const first = await build(cached ? cacheDir : null);
    if (!cached || !isLatexError(first)) {
      await updateCache(first, outputDir, cacheDir, files, jobId);
      suspectCaches.delete(projectId);
      return first.result;
    }

    const blameCache = suspectCaches.has(projectId) || !first.result.errors[0]?.file;
    if (!blameCache) {
      suspectCaches.add(projectId);
      return first.result;
    }
    suspectCaches.delete(projectId);
    const clean = await build(null);
    const sameError =
      isLatexError(clean) && isDeepStrictEqual(clean.result.errors[0], first.result.errors[0]);
    if (!sameError) await updateCache(clean, outputDir, cacheDir, files, jobId);
    return clean.run.timedOut ? first.result : clean.result;
  } catch (err) {
    if (!(err instanceof MissingBlobError)) throw err;
    return {
      status: "error",
      log: "",
      errors: [{ file: err.path, line: null, message: err.message }],
    };
  } finally {
    await rm(inputDir, { recursive: true, force: true });
  }
}

function isLatexError({ run, result }: Build) {
  return (
    result.status === "error" &&
    !run.timedOut &&
    run.code !== INPUT_TOO_LARGE &&
    run.code !== OUTPUT_FAILED
  );
}

async function updateCache(
  { result }: Build,
  outputDir: string,
  cacheDir: string,
  files: CompileJobData["files"],
  jobId: string,
) {
  try {
    if (result.status === "success") {
      await saveCache(outputDir, cacheDir, new Set(files.map((f) => f.path)), jobId);
    } else {
      await rm(cacheDir, { recursive: true, force: true });
    }
  } catch (err) {
    console.error(`build cache update failed for job ${jobId}:`, err);
  }
}

async function readResult(
  outputDir: string,
  files: CompileJobData["files"],
  run: LatexmkRun,
): Promise<CompileResult> {
  const texLog = await readFile(join(outputDir, `${OUTPUT}.log`), "utf8").catch(() => null);
  const log = (texLog ?? run.output).slice(0, MAX_LOG_LENGTH);
  const fail = (message: string): CompileResult => ({
    status: "error",
    log,
    errors: [{ file: null, line: null, message }],
  });

  if (run.timedOut) return fail("Compilation timed out");
  if (run.code === INPUT_TOO_LARGE) return fail("Project is too large to compile");
  if (run.code === OUTPUT_FAILED) return fail("Couldn't save the build output");

  const projectFiles = new Set(files.map((f) => f.path));
  const errors = texLog ? parseLog(texLog, projectFiles) : [];
  const hasPdf = await exists(join(outputDir, `${OUTPUT}.pdf`));

  if (run.code === 0 && hasPdf) return { status: "success", log, errors };
  return errors.length > 0 ? { status: "error", log, errors } : fail("Compilation failed");
}
