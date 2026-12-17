import type { CollabSession } from "@/features/editor/use-collab";
import { readerFile } from "@/features/reader/reader-file";

export interface ReaderSource {
  path: string | null;
  text: string | null;
}

export const EMPTY_SOURCE: ReaderSource = { path: null, text: null };

export function readMarkdownSource(session: CollabSession, activeId: string | null): ReaderSource {
  const target = readerFile(session.doc, activeId);
  if (!target) return EMPTY_SOURCE;
  return { path: target.path, text: target.text.toJSON() };
}
