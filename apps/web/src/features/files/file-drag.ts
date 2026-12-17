import { BlobHash, FilePath, ProjectId } from "@backslash/shared";
import type { DocFile } from "@backslash/shared/doc";
import * as z from "zod";
import type { RawUpload } from "@/features/files/upload-sources";

const TYPE = "application/x-backslash-files";
const WINDOW_TYPE = `application/x-backslash-window-${crypto.randomUUID()}`;

const Payload = z.object({
  projectId: ProjectId,
  files: z.array(
    z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("text"),
        path: z.string(),
        sourcePath: FilePath.optional(),
        text: z.string(),
      }),
      z.object({
        kind: z.literal("blob"),
        path: z.string(),
        sourcePath: FilePath.optional(),
        hash: BlobHash,
        size: z.number().int().nonnegative(),
      }),
    ]),
  ),
});

export interface DraggedProjectFile {
  kind: "text" | "blob";
  path: string;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

interface DragSource {
  setData(format: string, data: string): void;
}

interface DragTarget {
  readonly types: readonly string[];
  getData(format: string): string;
}

export function startFileDrag(
  dt: DragSource,
  projectId: string,
  files: { file: DocFile; path: string }[],
) {
  dt.setData(WINDOW_TYPE, "");
  if (files.length === 0) return;
  const payload: z.input<typeof Payload> = {
    projectId,
    files: files.map(({ file, path }) =>
      file.kind === "text"
        ? { kind: "text", path, sourcePath: file.path, text: file.text.toJSON() }
        : { kind: "blob", path, sourcePath: file.path, hash: file.hash, size: file.size },
    ),
  };
  dt.setData(TYPE, JSON.stringify(payload));
}

export function isOwnDrag(dt: DragTarget) {
  return dt.types.includes(WINDOW_TYPE);
}

export function isOwnFileDrag(dt: DragTarget) {
  return isOwnDrag(dt) && dt.types.includes(TYPE);
}

export function carriesFiles(dt: DragTarget) {
  return dt.types.includes("Files") || (dt.types.includes(TYPE) && !isOwnDrag(dt));
}

export function readOwnFileDrag(dt: DragTarget, projectId: string): DraggedProjectFile[] | null {
  if (!isOwnFileDrag(dt)) return null;
  const parsed = Payload.safeParse(parseJson(dt.getData(TYPE)));
  if (!parsed.success || parsed.data.projectId !== projectId) return null;
  return parsed.data.files.map((f) => ({ kind: f.kind, path: f.sourcePath ?? f.path }));
}

export function readFileDrag(dt: DragTarget): RawUpload[] | null {
  if (!dt.types.includes(TYPE)) return null;
  const parsed = Payload.safeParse(parseJson(dt.getData(TYPE)));
  if (!parsed.success) throw new Error("unrecognized drag data");
  const { projectId, files } = parsed.data;
  return files.map((f) =>
    f.kind === "text"
      ? { path: f.path, copy: { text: f.text } }
      : { path: f.path, copy: { projectId, hash: f.hash, size: f.size } },
  );
}
