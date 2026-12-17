import { extension } from "@backslash/shared";
import type { DocFile } from "@backslash/shared/doc";
import { File01Icon, Image01Icon, Pdf01Icon } from "@hugeicons/core-free-icons";

const PREVIEWABLE = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["svg", "image/svg+xml"],
  ["pdf", "application/pdf"],
]);

export function previewType(path: string): string | null {
  return PREVIEWABLE.get(extension(path)) ?? null;
}

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

export function fileIcon(file: DocFile) {
  if (file.kind === "text") return File01Icon;
  const type = previewType(file.path);
  if (type === "application/pdf") return Pdf01Icon;
  return type ? Image01Icon : File01Icon;
}
