import { COMPILE_WORKDIR } from "@backslash/shared";
import { execFile, spawn } from "node:child_process";
import { lstatSync, readlinkSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const MAX_OUTPUT_LENGTH = 200_000;
const DISK_LIMIT_BYTES = 512 * 1024 * 1024;
const TMP_LIMIT_BYTES = 64 * 1024 * 1024;
const MEMORY_LIMIT_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_PROCESSES = 64;
const PDF_MEMORY_LIMIT_BYTES = 1024 * 1024 * 1024;
const PDF_MAX_PROCESSES = 32;
const PDF_TIMEOUT_MS = 15_000;
const PDF_MAX_STDOUT_BYTES = 128 * 1024;
const PDF_MAX_STDERR_BYTES = 32 * 1024;
export const INPUT_TOO_LARGE = 90;
export const OUTPUT_FAILED = 91;

export const OUTPUT = "output";

const READ_ONLY_PATHS = [
  "/usr",
  "/opt",
  "/etc/alternatives",
  "/etc/texmf",
  "/etc/fonts",
  "/etc/ld.so.cache",
  "/var/lib/texmf",
];
const ROOT_LINKS = ["/bin", "/sbin", "/lib", "/lib64", "/lib32"];

export function rootLinkArgs() {
  return ROOT_LINKS.flatMap((path) => {
    try {
      return lstatSync(path).isSymbolicLink()
        ? ["--symlink", readlinkSync(path), path]
        : ["--ro-bind", path, path];
    } catch {
      return [];
    }
  });
}

function baseBwrapArgs() {
  return [
    "--unshare-all",
    "--die-with-parent",
    "--new-session",
    "--clearenv",
    "--setenv",
    "PATH",
    "/usr/local/bin:/usr/bin:/bin",
    "--setenv",
    "HOME",
    "/tmp",
    ...READ_ONLY_PATHS.flatMap((path) => ["--ro-bind-try", path, path]),
    ...rootLinkArgs(),
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--size",
    String(TMP_LIMIT_BYTES),
    "--tmpfs",
    "/tmp",
  ];
}

function bwrapArgs(inputDir: string, cacheDir: string | null, outputDir: string) {
  return [
    ...baseBwrapArgs(),
    "--setenv",
    "max_print_line",
    "10000",
    "--setenv",
    "openout_any",
    "p",
    "--size",
    String(DISK_LIMIT_BYTES),
    "--tmpfs",
    COMPILE_WORKDIR,
    "--ro-bind",
    inputDir,
    "/in",
    ...(cacheDir ? ["--ro-bind-try", cacheDir, "/cache"] : []),
    "--bind",
    outputDir,
    "/out",
    "--chdir",
    COMPILE_WORKDIR,
  ];
}

function pdfBwrapArgs(pdfPath: string, outputDir: string) {
  return [
    ...baseBwrapArgs(),
    "--ro-bind",
    pdfPath,
    "/in/input.pdf",
    "--bind",
    outputDir,
    "/out",
    "--chdir",
    "/tmp",
  ];
}

const SCRIPT = `
cp -R /in/. ${COMPILE_WORKDIR}/ || exit ${INPUT_TOO_LARGE}
if [ -d /cache ]; then cp -Rn /cache/. ${COMPILE_WORKDIR}/ 2>/dev/null; fi
touch /tmp/.started
prlimit --nproc=${MAX_PROCESSES} --as=${MEMORY_LIMIT_BYTES} -- \\
  latexmk -pdf -synctex=1 -norc -interaction=nonstopmode -halt-on-error -no-shell-escape -file-line-error \\
  -jobname=${OUTPUT} "./$1"
code=$?
find . -type f > /tmp/.files || exit ${OUTPUT_FAILED}
while IFS= read -r f; do
  if [ "$f" -nt /tmp/.started ] || [ ! -e "/in/$f" ]; then
    cp --parents -- "$f" /out/ || exit ${OUTPUT_FAILED}
  fi
done < /tmp/.files
exit $code
`;

export type LatexmkRun = { code: number | null; timedOut: boolean; output: string };

export function runLatexmk(
  inputDir: string,
  cacheDir: string | null,
  outputDir: string,
  mainFile: string,
  timeoutMs: number,
): Promise<LatexmkRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "bwrap",
      [...bwrapArgs(inputDir, cacheDir, outputDir), "sh", "-c", SCRIPT, "sh", mainFile],
      { detached: true, stdio: ["ignore", "pipe", "pipe"] },
    );

    let output = "";
    const append = (chunk: Buffer) => {
      if (output.length < MAX_OUTPUT_LENGTH) output += chunk.toString();
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {}
    }, timeoutMs);

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, timedOut, output });
    });
  });
}

export interface PdfSandboxRun {
  code: number | null;
  timedOut: boolean;
  stdout: Buffer;
  stderr: string;
  stdoutTruncated: boolean;
}

export function runSandboxedPdf(
  pdfPath: string,
  outputDir: string,
  script: string,
  args: string[] = [],
  timeoutMs = PDF_TIMEOUT_MS,
): Promise<PdfSandboxRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "bwrap",
      [
        ...pdfBwrapArgs(pdfPath, outputDir),
        "prlimit",
        `--nproc=${PDF_MAX_PROCESSES}`,
        `--as=${PDF_MEMORY_LIMIT_BYTES}`,
        "--",
        "sh",
        "-c",
        script,
        "sh",
        ...args,
      ],
      { detached: true, stdio: ["ignore", "pipe", "pipe"] },
    );

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stdoutTruncated = false;
    child.stdout.on("data", (chunk: Buffer) => {
      if (stdoutBytes >= PDF_MAX_STDOUT_BYTES) {
        stdoutTruncated = true;
        return;
      }
      const remaining = PDF_MAX_STDOUT_BYTES - stdoutBytes;
      if (chunk.length > remaining) {
        stdoutChunks.push(chunk.subarray(0, remaining));
        stdoutBytes = PDF_MAX_STDOUT_BYTES;
        stdoutTruncated = true;
      } else {
        stdoutChunks.push(chunk);
        stdoutBytes += chunk.length;
      }
    });

    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < PDF_MAX_STDERR_BYTES) {
        stderr += chunk.toString("utf8");
      }
    });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {}
    }, timeoutMs);

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        code,
        timedOut,
        stdout: Buffer.concat(stdoutChunks, stdoutBytes),
        stderr,
        stdoutTruncated,
      });
    });
  });
}

export async function checkSandbox() {
  const dir = await mkdtemp(join(tmpdir(), "backslash-sandbox-"));
  try {
    await promisify(execFile)("bwrap", [
      ...bwrapArgs(dir, dir, dir),
      "sh",
      "-c",
      "command -v latexmk && command -v pdftoppm && command -v pdftotext && command -v pdfinfo",
    ]);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Compile sandbox unavailable (needs bubblewrap >= 0.10, latexmk, poppler-utils and prlimit): ${detail}`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
