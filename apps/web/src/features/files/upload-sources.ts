import {
  extension,
  FilePath,
  findPathConflict,
  MAX_BLOB_SIZE,
  MAX_FILES,
  sanitizePath,
} from "@backslash/shared";
import { unzip } from "fflate";

export type CopiedFile = { text: string } | { projectId: string; hash: string; size: number };
export type RawUpload = { path: string; data: Blob } | { path: string; copy: CopiedFile };

const IGNORED = /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini)(\/|$)|(^|\/)\./;
const MAX_ZIP_TOTAL = 100 * 1024 * 1024;

export function isIgnored(path: string) {
  return IGNORED.test(path);
}

export function fromFileList(files: FileList | File[]): RawUpload[] {
  return [...files].map((f) => ({ path: f.name, data: f }));
}

function isFileEntry(entry: FileSystemEntry): entry is FileSystemFileEntry {
  return entry.isFile;
}

function isDirectoryEntry(entry: FileSystemEntry): entry is FileSystemDirectoryEntry {
  return entry.isDirectory;
}

async function readEntry(entry: FileSystemEntry, prefix: string): Promise<RawUpload[]> {
  if (isFileEntry(entry)) {
    const file = await new Promise<File>((resolve, reject) => entry.file(resolve, reject));
    return [{ path: prefix + entry.name, data: file }];
  }
  if (!isDirectoryEntry(entry)) return [];
  const reader = entry.createReader();
  const children: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (batch.length === 0) break;
    children.push(...batch);
  }
  const nested = await Promise.all(children.map((c) => readEntry(c, `${prefix}${entry.name}/`)));
  return nested.flat();
}

export function fromDataTransfer(dt: DataTransfer): Promise<RawUpload[]> {
  const entries = [...dt.items]
    .map((item) => item.webkitGetAsEntry?.())
    .filter((e): e is FileSystemEntry => !!e);
  if (entries.length === 0) return Promise.resolve(fromFileList(dt.files));
  return Promise.all(entries.map((e) => readEntry(e, ""))).then((r) => r.flat());
}

function stripCommonRoot(paths: string[]): string[] {
  const roots = new Set(paths.map((p) => (p.includes("/") ? p.slice(0, p.indexOf("/")) : null)));
  const [root] = roots;
  if (roots.size !== 1 || root === null || root === undefined) return paths;
  return paths.map((p) => p.slice(root.length + 1));
}

export async function fromZip(zip: Blob): Promise<RawUpload[]> {
  const data = new Uint8Array(await zip.arrayBuffer());
  let total = 0;
  let count = 0;
  let tooLarge = false;
  const files = await new Promise<Record<string, Uint8Array>>((resolve, reject) =>
    unzip(
      data,
      {
        filter: (f) => {
          if (f.name.endsWith("/") || isIgnored(f.name)) return false;
          total += f.originalSize;
          count += 1;
          if (f.originalSize > MAX_BLOB_SIZE || total > MAX_ZIP_TOTAL || count > MAX_FILES) {
            tooLarge = true;
            return false;
          }
          return true;
        },
      },
      (err, result) => (err ? reject(err) : resolve(result)),
    ),
  );
  if (tooLarge) throw new Error("ZIP is too large or has too many files");
  const names = Object.keys(files);
  const paths = stripCommonRoot(names);
  return names.map((name, i) => ({
    path: paths[i]!,
    data: new Blob([files[name]!.slice()]),
  }));
}

export const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function prepare(
  raw: RawUpload[],
  dir: string,
  existing: Set<string>,
  folders: string[],
  failed: string[],
) {
  const expanded: RawUpload[] = [];
  for (const r of raw) {
    if ("copy" in r || extension(r.path) !== "zip") {
      expanded.push(r);
      continue;
    }
    try {
      expanded.push(...(await fromZip(r.data)));
    } catch (err) {
      failed.push(`${r.path}: ${message(err)}`);
    }
  }

  const byPath = new Map<string, RawUpload>();
  for (const r of expanded.filter((r) => !isIgnored(r.path))) {
    const path = sanitizePath(dir ? `${dir}/${r.path}` : r.path);
    if (byPath.has(path)) failed.push(`${path}: more than one dropped file has this name`);
    else byPath.set(path, { ...r, path });
  }

  const taken = [...existing];
  const items: RawUpload[] = [];
  for (const item of byPath.values()) {
    if (!existing.has(item.path)) {
      const error = !FilePath.safeParse(item.path).success
        ? "invalid name"
        : findPathConflict([...taken, item.path], folders)
          ? "a file or folder with this name exists"
          : taken.length >= MAX_FILES
            ? `a project can have at most ${MAX_FILES} files`
            : null;
      if (error) {
        failed.push(`${item.path}: ${error}`);
        continue;
      }
      taken.push(item.path);
    }
    items.push(item);
  }
  return items;
}
