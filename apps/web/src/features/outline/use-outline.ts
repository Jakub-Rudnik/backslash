import type { ProjectType } from "@backslash/shared";
import { getMainFile, listFiles } from "@backslash/shared/doc";
import type { CollabSession } from "@/features/editor/use-collab";
import { useDocValue } from "@/features/editor/use-doc-value";
import {
  buildMarkdownOutline,
  buildOutline,
  type OutlineHeading,
} from "@/features/outline/outline";
import { readerFile } from "@/features/reader/reader-file";

export interface OutlineEntry extends OutlineHeading {
  fileId: string;
  depth: number;
}

export type Outline = { mainPath: string | null; headings: OutlineEntry[] };

const EMPTY: Outline = { mainPath: null, headings: [] };

function toEntries(headings: OutlineHeading[], fileId: (path: string) => string | undefined) {
  const top = Math.min(...headings.map((h) => h.level));
  return headings.flatMap((h): OutlineEntry[] => {
    const id = fileId(h.path);
    return id ? [{ ...h, fileId: id, depth: h.level - top }] : [];
  });
}

function readLatexOutline(session: CollabSession): Outline {
  const files = listFiles(session.doc);
  const main = getMainFile(session.doc, "latex", files);
  if (!main) return EMPTY;
  const byPath = new Map(files.map((f) => [f.path, f]));
  const readFile = (path: string) => {
    const file = byPath.get(path);
    return file?.kind === "text" ? file.text.toJSON() : null;
  };
  return {
    mainPath: main.path,
    headings: toEntries(buildOutline(main.path, readFile), (path) => byPath.get(path)?.id),
  };
}

function readMarkdownOutline(session: CollabSession, activeId: string | null): Outline {
  const file = readerFile(session.doc, activeId);
  if (!file) return EMPTY;
  return {
    mainPath: file.path,
    headings: toEntries(buildMarkdownOutline(file.path, file.text.toJSON()), () => file.id),
  };
}

export function useOutline(
  session: CollabSession | null,
  type: ProjectType,
  activeId: string | null,
): Outline {
  const markdown = type === "markdown";
  return useDocValue(
    session,
    (s) => (markdown ? readMarkdownOutline(s, activeId) : readLatexOutline(s)),
    EMPTY,
    markdown ? activeId : null,
  );
}
