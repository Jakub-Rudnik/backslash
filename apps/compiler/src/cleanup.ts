import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

async function listDirs(root: string) {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  return Promise.all(
    entries
      .filter((e) => e.isDirectory())
      .map(async (e) => {
        const path = join(root, e.name);
        const { mtimeMs } = await stat(path);
        return { path, mtimeMs };
      }),
  );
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
    (await listDirs(root))
      .filter(({ mtimeMs }) => mtimeMs < cutoff)
      .map(({ path }) => rm(path, { recursive: true, force: true })),
  );
}

export async function trimToSize(root: string, maxBytes: number) {
  const newestFirst = (await listDirs(root)).toSorted((a, b) => b.mtimeMs - a.mtimeMs);
  let total = 0;
  for (const { path } of newestFirst) {
    total += await sizeOf(path).catch(() => 0);
    if (total > maxBytes) await rm(path, { recursive: true, force: true });
  }
}
