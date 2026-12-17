import { isMarkdownFile } from "@backslash/shared";
import { getMainFile, listFiles, type DocTextFile } from "@backslash/shared/doc";
import type * as Y from "yjs";

export function readerFile(doc: Y.Doc, activeId: string | null): DocTextFile | null {
  const files = listFiles(doc);
  const active = files.find((f) => f.id === activeId);
  if (active?.kind === "text" && isMarkdownFile(active.path)) return active;
  return getMainFile(doc, "markdown", files);
}
