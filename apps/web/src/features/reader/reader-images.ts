import { previewType } from "@/features/files/mime";
import { fetchBlob } from "@/lib/api";

export type ImageBlobState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; url: string };

export function imageMimeType(path: string): string | null {
  const type = previewType(path);
  return type?.startsWith("image/") ? type : null;
}

export function blobQuery(projectId: string, hash: string, mime: string) {
  return {
    queryKey: ["blob", projectId, hash, mime],
    queryFn: () => fetchBlob(projectId, hash, mime),
    staleTime: Infinity,
  };
}
