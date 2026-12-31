import { readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

type Dir = { path: string; mtimeMs: number };

async function listDirs(root: string) {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const dirs = await Promise.all(
    entries
      .filter((e) => e.isDirectory())
      .map(async (e) => {
        const path = join(root, e.name);
        const info = await stat(path).catch(() => null);
        return info && { path, mtimeMs: info.mtimeMs };
      }),
  );
  return dirs.filter((dir) => dir !== null);
}

async function removeUnlessUsed({ path, mtimeMs }: Dir) {
  const info = await stat(path).catch(() => null);
  if (info?.mtimeMs !== mtimeMs) return;
  const removed = `${path}.removed`;
  await rename(path, removed).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== "ENOENT") throw err;
  });
  await rm(removed, { recursive: true, force: true });
}

async function sizeOf(dir: string) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const sizes = await Promise.all(
    entries
      .filter((e) => e.isFile())
      .map(async (e) => (await stat(join(e.parentPath, e.name))).size),
  );
  return sizes.reduce((total, size) => total + size, 0);
}

export async function cleanupOldCompiles(root: string, ttlMs: number) {
  const cutoff = Date.now() - ttlMs;
  await Promise.all(
    (await listDirs(root)).filter(({ mtimeMs }) => mtimeMs < cutoff).map(removeUnlessUsed),
  );
}

export async function trimToSize(root: string, maxBytes: number) {
  const newestFirst = (await listDirs(root)).toSorted((a, b) => b.mtimeMs - a.mtimeMs);
  let total = 0;
  for (const dir of newestFirst) {
    const size = await sizeOf(dir.path).catch(() => 0);
    if (total + size > maxBytes) await removeUnlessUsed(dir);
    else total += size;
  }
}
