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
export const INPUT_TOO_LARGE = 90;
export const OUTPUT_FAILED = 91;

export const OUTPUT = "output";

const READ_ONLY_PATHS = [
  "/usr",
  "/opt",
  "/etc/texmf",
  "/etc/fonts",
  "/etc/ld.so.cache",
  "/var/lib/texmf",
];
const ROOT_LINKS = ["/bin", "/sbin", "/lib", "/lib64", "/lib32"];

function rootLinkArgs() {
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

function bwrapArgs(inputDir: string, cacheDir: string, outputDir: string) {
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
    "--setenv",
    "max_print_line",
    "10000",
    "--setenv",
    "openout_any",
    "p",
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
    "--size",
    String(DISK_LIMIT_BYTES),
    "--tmpfs",
    COMPILE_WORKDIR,
    "--ro-bind",
    inputDir,
    "/in",
    "--ro-bind-try",
    cacheDir,
    "/cache",
    "--bind",
    outputDir,
    "/out",
    "--chdir",
    COMPILE_WORKDIR,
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
  cacheDir: string,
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

export async function checkSandbox() {
  const dir = await mkdtemp(join(tmpdir(), "backslash-sandbox-"));
  try {
    await promisify(execFile)("bwrap", [
      ...bwrapArgs(dir, dir, dir),
      "sh",
      "-c",
      "command -v latexmk",
    ]);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Compile sandbox unavailable (needs bubblewrap >= 0.10, latexmk and prlimit): ${detail}`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
