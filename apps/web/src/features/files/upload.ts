import { isTextPath, MAX_BLOB_SIZE, MAX_FILE_SIZE } from "@backslash/shared";
import type { FileContent } from "@backslash/shared/doc";
import { toast } from "sonner";
import { formatSize } from "@/features/files/mime";
import { message, type CopiedFile, type RawUpload } from "@/features/files/upload-sources";
import { fetchBlob, uploadBlob } from "@/lib/api";

const PARALLEL = 4;

export interface UploadTarget {
  upsert: (path: string, content: FileContent) => string;
}

export interface UploadedFile {
  id: string;
  path: string;
}

export interface UploadFailure {
  path: string;
  error: string;
}

export interface UploadResult {
  uploaded: UploadedFile[];
  failed: UploadFailure[];
}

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

async function mapLimit<T>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<void>,
) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      await fn(items[index]!, index);
    }
  });
  await Promise.all(workers);
}

export function toastUploadErrors(errors: string[], toastId?: string | number) {
  if (errors.length === 0) return;
  const idOption = toastId === undefined ? {} : { id: toastId };
  if (errors.length === 1) {
    toast.error(errors[0]!, idOption);
    return;
  }
  toast.error(`Couldn't upload ${errors.length} files`, {
    ...idOption,
    description: errors.join("\n"),
    classNames: {
      description: "max-h-40 overflow-y-auto whitespace-pre-line break-all",
    },
  });
}

export async function uploadFiles(
  projectId: string,
  project: UploadTarget,
  items: RawUpload[],
): Promise<UploadResult> {
  if (items.length === 0) return { uploaded: [], failed: [] };

  const progressLabel = (done: number) =>
    items.length === 1 ? `Uploading ${items[0]!.path}…` : `Uploading ${done}/${items.length}…`;
  const toastId = toast.loading(progressLabel(0));
  const uploadedByIndex = new Map<number, UploadedFile>();
  const failedByIndex = new Map<number, UploadFailure>();
  let done = 0;
  let settled = false;

  try {
    await mapLimit(items, PARALLEL, async (item, index) => {
      try {
        const content = await toContent(projectId, item);
        const id = project.upsert(item.path, content);
        uploadedByIndex.set(index, { id, path: item.path });
      } catch (err) {
        failedByIndex.set(index, { path: item.path, error: message(err) });
      }
      done += 1;
      if (done < items.length) toast.loading(progressLabel(done), { id: toastId });
    });

    const uploaded: UploadedFile[] = [];
    const failed: UploadFailure[] = [];
    for (let i = 0; i < items.length; i++) {
      const ok = uploadedByIndex.get(i);
      if (ok) uploaded.push(ok);
      const err = failedByIndex.get(i);
      if (err) failed.push(err);
    }

    const errorLines = failed.map((f) => `${f.path}: ${f.error}`);
    if (uploaded.length > 0 && failed.length === 0) {
      toast.success(
        uploaded.length === 1
          ? `Uploaded ${uploaded[0]!.path}`
          : `Uploaded ${uploaded.length} files`,
        { id: toastId },
      );
    } else if (uploaded.length === 0 && failed.length > 0) {
      toastUploadErrors(errorLines, toastId);
    } else if (uploaded.length > 0 && failed.length > 0) {
      toast.success(`Uploaded ${uploaded.length} of ${items.length} files`, { id: toastId });
      toastUploadErrors(errorLines);
    } else {
      toast.dismiss(toastId);
    }
    settled = true;
    return { uploaded, failed };
  } finally {
    if (!settled) toast.dismiss(toastId);
  }
}
