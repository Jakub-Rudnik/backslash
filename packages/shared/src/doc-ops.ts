import { createHash } from "node:crypto";
import { simpleDiffString } from "lib0/diff";
import * as Y from "yjs";
import * as z from "zod";
import { ProjectType } from "./api.ts";
import {
  BuiltInStyle,
  canBeMainFile,
  createBlobFile,
  createFile,
  deleteFile as deleteDocFile,
  isInFolder,
  listFiles,
  listFolders,
  renameFile,
  renameFolder,
  replaceFile,
  setBuiltInStyle,
  setMainFile as setDocMainFile,
  setStyleSheet,
} from "./doc.ts";
import { BlobHash, MAX_FILE_SIZE, MAX_PROJECT_SIZE } from "./index.ts";
import { FilePath, isStyleSheetFile } from "./paths.ts";

const TextEdit = z.object({
  old_string: z.string().min(1),
  new_string: z.string(),
  replace_all: z.boolean().optional(),
});

const EditTextOp = z.object({
  op: z.literal("editText"),
  path: FilePath,
  edits: z.array(TextEdit).min(1).max(50),
});

const WriteTextOp = z.object({
  op: z.literal("writeText"),
  path: FilePath,
  content: z.string(),
  expectedVersion: z.string().min(1).max(64).optional(),
});

const MovePathOp = z.object({
  op: z.literal("movePath"),
  from: FilePath,
  to: FilePath,
});

const DeleteFileOp = z.object({
  op: z.literal("deleteFile"),
  path: FilePath,
});

const SetMainFileOp = z.object({
  op: z.literal("setMainFile"),
  path: FilePath,
});

const PutBlobOp = z.object({
  op: z.literal("putBlob"),
  path: FilePath,
  hash: BlobHash,
  size: z.number().int().nonnegative(),
});

const SetStyleOp = z
  .object({
    op: z.literal("setStyle"),
    style: BuiltInStyle.optional(),
    styleSheet: FilePath.nullable().optional(),
  })
  .refine((v) => v.style !== undefined || v.styleSheet !== undefined, {
    message: "Provide style or styleSheet",
  });

const DocOp = z.discriminatedUnion("op", [
  EditTextOp,
  WriteTextOp,
  MovePathOp,
  DeleteFileOp,
  SetMainFileOp,
  PutBlobOp,
  SetStyleOp,
]);

const DocOpsRequest = z.object({
  type: ProjectType,
  ops: z.array(DocOp).min(1).max(50),
});

const DocOpResult = z.object({
  ok: z.literal(true),
  versions: z.record(z.string(), z.string()),
  applied: z.number().int().nonnegative(),
});

const DocOpErrorCode = z.enum(["not_found", "conflict", "invalid", "too_large", "not_text"]);

type TextEdit = z.infer<typeof TextEdit>;
type DocOp = z.infer<typeof DocOp>;
type DocOpsRequest = z.infer<typeof DocOpsRequest>;
type DocOpResult = z.infer<typeof DocOpResult>;
type DocOpErrorCode = z.infer<typeof DocOpErrorCode>;

class DocOpError extends Error {
  readonly code: DocOpErrorCode;

  constructor(code: DocOpErrorCode, message: string) {
    super(message);
    this.name = "DocOpError";
    this.code = code;
  }
}

function normalizeText(text: string): string {
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

function fileVersion(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 12);
}

const MAX_LISTED_LINES = 20;

function formatMatchLines(text: string, offsets: number[]): string {
  const lines: number[] = [];
  let line = 1;
  let cursor = 0;
  const limit = Math.min(offsets.length, MAX_LISTED_LINES);
  for (let i = 0; i < limit; i++) {
    const offset = offsets[i]!;
    while (cursor < offset) {
      if (text.charCodeAt(cursor) === 10) line++;
      cursor++;
    }
    lines.push(line);
  }
  return offsets.length > MAX_LISTED_LINES ? `${lines.join(", ")}, ...` : lines.join(", ");
}

function wrapPathMutation<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof DocOpError) throw err;
    const message = err instanceof Error ? err.message : "Invalid path";
    if (message.includes("exists")) {
      throw new DocOpError("conflict", message);
    }
    if (message.includes("at most")) {
      throw new DocOpError("too_large", message);
    }
    throw new DocOpError("invalid", message);
  }
}

function applyEditText(doc: Y.Doc, op: z.infer<typeof EditTextOp>, touchedIds: Set<string>): void {
  const file = listFiles(doc).find((f) => f.path === op.path);
  if (!file) throw new DocOpError("not_found", `File not found: ${op.path}`);
  if (file.kind !== "text") throw new DocOpError("not_text", `Cannot edit binary file: ${op.path}`);

  for (const edit of op.edits) {
    const oldStr = normalizeText(edit.old_string);
    const newStr = normalizeText(edit.new_string);
    if (oldStr.length === 0) {
      throw new DocOpError("invalid", "old_string must not be empty");
    }
    const current = file.text.toJSON();
    const offsets: number[] = [];
    for (
      let pos = current.indexOf(oldStr);
      pos !== -1;
      pos = current.indexOf(oldStr, pos + oldStr.length)
    ) {
      offsets.push(pos);
    }
    if (offsets.length === 0) {
      throw new DocOpError(
        "conflict",
        `old_string not found in "${op.path}"; re-read the file to check exact content and whitespace`,
      );
    }
    if (offsets.length > 1 && !edit.replace_all) {
      const lines = formatMatchLines(current, offsets);
      throw new DocOpError(
        "conflict",
        `old_string matches ${offsets.length} times at lines ${lines}; add surrounding context or set replace_all: true`,
      );
    }
    if (oldStr !== newStr) {
      for (let i = offsets.length - 1; i >= 0; i--) {
        const offset = offsets[i]!;
        file.text.delete(offset, oldStr.length);
        if (newStr.length > 0) {
          file.text.insert(offset, newStr);
        }
      }
    }
  }
  touchedIds.add(file.id);
}

function applyWriteText(
  doc: Y.Doc,
  op: z.infer<typeof WriteTextOp>,
  touchedIds: Set<string>,
): void {
  const next = normalizeText(op.content);
  const existing = listFiles(doc).find((f) => f.path === op.path);
  if (existing) {
    if (existing.kind !== "text") {
      throw new DocOpError("not_text", `Cannot overwrite binary file: ${op.path}`);
    }
    const current = existing.text.toJSON();
    const curVersion = fileVersion(current);
    if (op.expectedVersion === undefined) {
      throw new DocOpError(
        "conflict",
        `File already exists (version ${curVersion}); use edit_file or pass expected_version to overwrite`,
      );
    }
    if (op.expectedVersion !== curVersion) {
      throw new DocOpError(
        "conflict",
        `Version mismatch: expected ${op.expectedVersion}, current is ${curVersion}; re-read file first`,
      );
    }
    const diff = simpleDiffString(current, next);
    if (diff.remove > 0) existing.text.delete(diff.index, diff.remove);
    if (diff.insert.length > 0) existing.text.insert(diff.index, diff.insert);
    touchedIds.add(existing.id);
    return;
  }
  if (op.expectedVersion !== undefined) {
    throw new DocOpError("not_found", `File not found: ${op.path}`);
  }
  const id = wrapPathMutation(() => createFile(doc, op.path, next));
  touchedIds.add(id);
}

function applyMovePath(doc: Y.Doc, op: z.infer<typeof MovePathOp>, touchedIds: Set<string>): void {
  const files = listFiles(doc);
  const file = files.find((f) => f.path === op.from);
  if (file) {
    wrapPathMutation(() => renameFile(doc, file.id, op.to));
    if (file.kind === "text") touchedIds.add(file.id);
    return;
  }
  const folders = listFolders(doc, files);
  const movedFiles = files.filter((f) => isInFolder(f.path, op.from));
  const hasFolder = folders.some((d) => d === op.from || isInFolder(d, op.from));
  if (!hasFolder && movedFiles.length === 0) {
    throw new DocOpError("not_found", `Path not found: ${op.from}`);
  }
  wrapPathMutation(() => renameFolder(doc, op.from, op.to));
  for (const f of movedFiles) {
    if (f.kind === "text") touchedIds.add(f.id);
  }
}

function applyDeleteFile(doc: Y.Doc, op: z.infer<typeof DeleteFileOp>): void {
  const file = listFiles(doc).find((f) => f.path === op.path);
  if (!file) throw new DocOpError("not_found", `File not found: ${op.path}`);
  deleteDocFile(doc, file.id);
}

function applySetMainFile(doc: Y.Doc, type: ProjectType, op: z.infer<typeof SetMainFileOp>): void {
  const file = listFiles(doc).find((f) => f.path === op.path);
  if (!file) throw new DocOpError("not_found", `File not found: ${op.path}`);
  if (file.kind !== "text") {
    throw new DocOpError("not_text", `Main file must be a text file: ${op.path}`);
  }
  if (!canBeMainFile(type, file.path)) {
    throw new DocOpError(
      "invalid",
      `File "${op.path}" cannot be the main file for a ${type} project`,
    );
  }
  setDocMainFile(doc, file.id);
}

function applyPutBlob(doc: Y.Doc, op: z.infer<typeof PutBlobOp>): void {
  const existing = listFiles(doc).find((f) => f.path === op.path);
  if (existing) {
    if (existing.kind === "text") {
      throw new DocOpError(
        "conflict",
        `Cannot replace text file "${op.path}" with an uploaded file; delete it first`,
      );
    }
    replaceFile(doc, existing.id, { hash: op.hash, size: op.size });
    return;
  }
  wrapPathMutation(() => createBlobFile(doc, op.path, op.hash, op.size));
}

function applySetStyle(doc: Y.Doc, type: ProjectType, op: z.infer<typeof SetStyleOp>): void {
  if (type !== "markdown") {
    throw new DocOpError("invalid", "Reader styles apply only to Markdown projects");
  }
  if (op.styleSheet !== undefined && op.styleSheet !== null) {
    if (!isStyleSheetFile(op.styleSheet)) {
      throw new DocOpError("invalid", `Style sheet must be a .css file: ${op.styleSheet}`);
    }
    const file = listFiles(doc).find((f) => f.path === op.styleSheet);
    if (!file) throw new DocOpError("not_found", `Style sheet not found: ${op.styleSheet}`);
    if (file.kind !== "text") {
      throw new DocOpError("not_text", `Style sheet must be a text file: ${op.styleSheet}`);
    }
    setStyleSheet(doc, file.id);
  } else if (op.styleSheet === null) {
    setStyleSheet(doc, null);
  }
  if (op.style !== undefined) {
    setBuiltInStyle(doc, op.style);
  }
}

function executeOps(doc: Y.Doc, type: ProjectType, ops: DocOp[]): Record<string, string> {
  const touchedIds = new Set<string>();
  for (const op of ops) {
    switch (op.op) {
      case "editText":
        applyEditText(doc, op, touchedIds);
        break;
      case "writeText":
        applyWriteText(doc, op, touchedIds);
        break;
      case "movePath":
        applyMovePath(doc, op, touchedIds);
        break;
      case "deleteFile":
        applyDeleteFile(doc, op);
        break;
      case "setMainFile":
        applySetMainFile(doc, type, op);
        break;
      case "putBlob":
        applyPutBlob(doc, op);
        break;
      case "setStyle":
        applySetStyle(doc, type, op);
        break;
    }
  }
  const versions: Record<string, string> = {};
  for (const file of listFiles(doc)) {
    if (file.kind === "text" && touchedIds.has(file.id)) {
      versions[file.path] = fileVersion(file.text.toJSON());
    }
  }
  return versions;
}

function measureTextSizes(doc: Y.Doc): { byId: Map<string, number>; total: number } {
  const byId = new Map<string, number>();
  let total = 0;
  for (const file of listFiles(doc)) {
    if (file.kind === "text") {
      const len = file.text.length;
      byId.set(file.id, len);
      total += len;
    }
  }
  return { byId, total };
}

function checkSizeLimits(
  scratch: Y.Doc,
  before: { byId: Map<string, number>; total: number },
): void {
  let afterTotal = 0;
  for (const file of listFiles(scratch)) {
    if (file.kind !== "text") continue;
    const size = file.text.length;
    afterTotal += size;
    const beforeSize = before.byId.get(file.id) ?? 0;
    if (size > MAX_FILE_SIZE && size > beforeSize) {
      throw new DocOpError(
        "too_large",
        `File "${file.path}" exceeds maximum size of ${MAX_FILE_SIZE} characters`,
      );
    }
  }
  if (afterTotal > MAX_PROJECT_SIZE && afterTotal > before.total) {
    throw new DocOpError(
      "too_large",
      `Project exceeds maximum size of ${MAX_PROJECT_SIZE} characters`,
    );
  }
}

function applyOps(doc: Y.Doc, type: ProjectType, ops: DocOp[]): DocOpResult {
  const scratch = new Y.Doc();
  try {
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(doc));
    const before = measureTextSizes(scratch);
    executeOps(scratch, type, ops);
    checkSizeLimits(scratch, before);
  } finally {
    scratch.destroy();
  }

  let versions: Record<string, string> = {};
  doc.transact(() => {
    versions = executeOps(doc, type, ops);
  }, "mcp");

  return {
    ok: true,
    versions,
    applied: ops.length,
  };
}

export {
  applyOps,
  DocOp,
  DocOpError,
  DocOpErrorCode,
  DocOpResult,
  DocOpsRequest,
  fileVersion,
  normalizeText,
  TextEdit,
};
