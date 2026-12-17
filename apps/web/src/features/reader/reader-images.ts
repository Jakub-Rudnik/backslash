import type { DocFile } from "@backslash/shared/doc";
import { previewType } from "@/features/files/mime";
import { fetchBlob } from "@/lib/api";

export interface ImageBlobRequest {
  key: string;
  hash: string;
  mime: string;
}

export type ImageBlobState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; url: string };

export function imageMimeType(path: string): string | null {
  const type = previewType(path);
  return type?.startsWith("image/") ? type : null;
}

export function blobKey(projectId: string, hash: string, mime: string): string {
  return `${projectId}\0${hash}\0${mime}`;
}

export function blobQuery(projectId: string, hash: string, mime: string) {
  return {
    queryKey: ["blob", projectId, hash, mime],
    queryFn: () => fetchBlob(projectId, hash, mime),
    staleTime: Infinity,
  };
}

export function imageBlobRequests(
  imagePaths: string[],
  filesByPath: Map<string, DocFile>,
  projectId: string,
): ImageBlobRequest[] {
  const seen = new Set<string>();
  const list: ImageBlobRequest[] = [];
  for (const path of imagePaths) {
    const file = filesByPath.get(path);
    if (!file || file.kind !== "blob") continue;
    const mime = imageMimeType(file.path);
    if (!mime) continue;
    const key = blobKey(projectId, file.hash, mime);
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({ key, hash: file.hash, mime });
  }
  return list;
}
