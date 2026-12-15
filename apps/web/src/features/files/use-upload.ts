import { isTextPath, MAX_BLOB_SIZE, MAX_FILE_SIZE } from "@backslash/shared";
import type { FileContent } from "@backslash/shared/doc";
import { useRef, useState } from "react";
import type { ProjectFiles } from "@/features/files/use-project-files";
import { fetchBlob, uploadBlob } from "@/lib/api";
import { readFileDrag } from "@/features/files/file-drag";
import { formatSize } from "@/features/files/mime";
import {
  fromDataTransfer,
  message,
  prepare,
  type CopiedFile,
  type RawUpload,
} from "@/features/files/upload-sources";

const PARALLEL = 4;

async function copyContent(projectId: string, copy: CopiedFile): Promise<FileContent> {
  if ("text" in copy) return { text: copy.text };
  if (copy.projectId === projectId) return { hash: copy.hash, size: copy.size };
  return uploadBlob(projectId, await fetchBlob(copy.projectId, copy.hash));
}

async function toContent(projectId: string, item: RawUpload): Promise<FileContent> {
  if ("copy" in item) return copyContent(projectId, item.copy);
  const { path, data } = item;
  if (isTextPath(path) && data.size <= MAX_FILE_SIZE) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await data.arrayBuffer());
      return { text };
    } catch {}
  }
  if (data.size > MAX_BLOB_SIZE) {
    throw new Error(`too large (${formatSize(data.size)}, max ${formatSize(MAX_BLOB_SIZE)})`);
  }
  return uploadBlob(projectId, data);
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    for (let item = queue.shift(); item; item = queue.shift()) await fn(item);
  });
  await Promise.all(workers);
}

export function useUpload(
  projectId: string,
  project: ProjectFiles,
  onUploaded?: (fileId: string) => void,
) {
  const [pending, setPending] = useState<{ items: RawUpload[]; replacing: string[] } | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const busy = useRef(false);
  const [isBusy, setIsBusy] = useState(false);

  const report = (...messages: string[]) =>
    messages.length > 0 && setErrors((e) => [...e, ...messages]);

  function setBusy(value: boolean) {
    busy.current = value;
    setIsBusy(value);
  }

  async function commit(items: RawUpload[]) {
    setPending(null);
    setProgress({ done: 0, total: items.length });
    const failed: string[] = [];
    const ids: string[] = [];
    try {
      await mapLimit(items, PARALLEL, async (item) => {
        try {
          const content = await toContent(projectId, item);
          ids.push(project.upsert(item.path, content));
        } catch (err) {
          failed.push(`${item.path}: ${message(err)}`);
        }
        setProgress((p) => p && { ...p, done: p.done + 1 });
      });
    } finally {
      setProgress(null);
      setBusy(false);
      report(...failed);
    }
    if (ids.length === 1 && items.length === 1) onUploaded?.(ids[0]!);
  }

  async function start(raw: RawUpload[], dir: string) {
    if (busy.current) {
      report("Another upload is in progress");
      return;
    }
    setBusy(true);
    setErrors([]);
    const failed: string[] = [];
    try {
      const existing = new Set(project.current().map((f) => f.path));
      const items = await prepare(raw, dir, existing, project.currentFolders(), failed);
      report(...failed);
      const replacing = items.filter((i) => existing.has(i.path)).map((i) => i.path);
      if (replacing.length > 0) {
        setPending({ items, replacing });
        return;
      }
      if (items.length > 0) {
        await commit(items);
        return;
      }
    } catch (err) {
      report(`Upload failed: ${message(err)}`);
    }
    setBusy(false);
  }

  return {
    start,
    drop: (dt: DataTransfer, dir: string) => {
      const read = async () => readFileDrag(dt) ?? fromDataTransfer(dt);
      read()
        .then((raw) => start(raw, dir))
        .catch((err: unknown) => report(`Couldn't read dropped files: ${message(err)}`));
    },
    busy: isBusy,
    replacing: pending?.replacing ?? null,
    confirm: () => pending && void commit(pending.items),
    cancel: () => {
      setPending(null);
      setBusy(false);
    },
    progress,
    errors,
    dismissErrors: () => setErrors([]),
    report: (msg: string) => report(msg),
  };
}
