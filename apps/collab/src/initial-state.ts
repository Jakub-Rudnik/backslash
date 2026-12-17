import type { ProjectType } from "@backslash/shared";
import { seedProject } from "@backslash/shared/doc";
import * as Y from "yjs";

export function ensureProject(state: Uint8Array | null, type: ProjectType): Uint8Array | null {
  const doc = new Y.Doc();
  if (state) Y.applyUpdate(doc, state);
  const changed = seedProject(doc, type);
  const next = changed ? Y.encodeStateAsUpdate(doc) : null;
  doc.destroy();
  return next;
}
