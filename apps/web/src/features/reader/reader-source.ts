import type { BuiltInStyle, DocFile } from "@backslash/shared/doc";
import { getBuiltInStyle, getStyleSheet, listFiles } from "@backslash/shared/doc";
import type { CollabSession } from "@/features/editor/use-collab";
import { readerFile } from "@/features/reader/reader-file";
import type { ReaderFile } from "@/features/reader/reader-messages";

export interface ReaderSource {
  path: string | null;
  text: string | null;
  style: BuiltInStyle;
  sheet: { id: string; path: string; text: string } | null;
}

export const EMPTY_SOURCE: ReaderSource = { path: null, text: null, style: "default", sheet: null };

export function readMarkdownSource(session: CollabSession, activeId: string | null): ReaderSource {
  const files = listFiles(session.doc);
  const target = readerFile(session.doc, activeId);
  const sheet = getStyleSheet(session.doc, files);
  return {
    path: target?.path ?? null,
    text: target?.text.toJSON() ?? null,
    style: getBuiltInStyle(session.doc),
    sheet: sheet ? { id: sheet.id, path: sheet.path, text: sheet.text.toJSON() } : null,
  };
}

export function readerFiles(files: DocFile[]): ReaderFile[] {
  return files.map((file) =>
    file.kind === "text"
      ? { kind: "text", id: file.id, path: file.path }
      : { kind: "blob", id: file.id, path: file.path, hash: file.hash },
  );
}
