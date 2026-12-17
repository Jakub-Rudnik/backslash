import { useRef, useState } from "react";
import { toast } from "sonner";
import { readFileDrag } from "@/features/files/file-drag";
import { toastUploadErrors, uploadFiles } from "@/features/files/upload";
import {
  fromDataTransfer,
  message,
  prepare,
  type RawUpload,
} from "@/features/files/upload-sources";
import type { ProjectFiles } from "@/features/files/use-project-files";

export function useUpload(
  projectId: string,
  project: ProjectFiles,
  onUploaded?: (fileId: string) => void,
) {
  const [pending, setPending] = useState<{ items: RawUpload[]; replacing: string[] } | null>(null);
  const busy = useRef(false);
  const [isBusy, setIsBusy] = useState(false);

  function setBusy(value: boolean) {
    busy.current = value;
    setIsBusy(value);
  }

  async function commit(items: RawUpload[]) {
    setPending(null);
    let result;
    try {
      result = await uploadFiles(projectId, project, items);
    } finally {
      setBusy(false);
    }
    if (result.uploaded.length === 1 && items.length === 1) onUploaded?.(result.uploaded[0]!.id);
  }

  async function start(raw: RawUpload[], dir: string) {
    if (busy.current) {
      toast.error("Another upload is in progress");
      return;
    }
    setBusy(true);
    const failed: string[] = [];
    try {
      const existing = new Set(project.current().map((f) => f.path));
      const items = await prepare(raw, dir, existing, project.currentFolders(), failed);
      toastUploadErrors(failed);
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
      toast.error(`Upload failed: ${message(err)}`);
    }
    setBusy(false);
  }

  return {
    start,
    drop: (dt: DataTransfer, dir: string) => {
      const read = async () => readFileDrag(dt) ?? fromDataTransfer(dt);
      read()
        .then((raw) => start(raw, dir))
        .catch((err: unknown) => toast.error(`Couldn't read dropped files: ${message(err)}`));
    },
    busy: isBusy,
    replacing: pending?.replacing ?? null,
    confirm: () => pending && void commit(pending.items),
    cancel: () => {
      setPending(null);
      setBusy(false);
    },
  };
}
