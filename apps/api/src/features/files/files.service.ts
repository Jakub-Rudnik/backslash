import type { ProjectType } from "@backslash/shared";
import {
  getBuiltInStyle,
  getImageFolder,
  getMainFile,
  getStyleSheet,
  listFiles,
  listFolders,
  readBuilds,
  type BuiltInStyle,
  type DocBuilds,
} from "@backslash/shared/doc";
import { fileVersion } from "@backslash/shared/doc-ops";
import * as Y from "yjs";
import type { SnapshotSource } from "../../lib/collab.client.ts";

export interface LoadedTextFile {
  kind: "text";
  id: string;
  path: string;
  text: string;
  version: string;
  bytes: number;
  lines: number;
}

export interface LoadedBlobFile {
  kind: "blob";
  id: string;
  path: string;
  hash: string;
  size: number;
}

export type LoadedFile = LoadedTextFile | LoadedBlobFile;

export interface ProjectSnapshot {
  files: LoadedFile[];
  folders: string[];
  mainFile: string | null;
  imageFolder: string;
  style: BuiltInStyle;
  styleSheet: string | null;
  builds: DocBuilds;
}

export function splitLines(text: string): string[] {
  return text.length === 0 ? [] : text.split("\n");
}

export function extractLineSnippet(text: string, line: number, radius: number): string {
  const lines = splitLines(text);
  if (lines.length === 0 || line < 1 || line > lines.length) return "";
  const start = Math.max(1, line - radius);
  const end = Math.min(lines.length, line + radius);
  const out: string[] = [];
  for (let n = start; n <= end; n++) {
    out.push(`${n === line ? ">" : " "} ${n}: ${lines[n - 1] ?? ""}`);
  }
  return out.join("\n");
}

export async function loadProjectSnapshot(
  snapshots: SnapshotSource,
  projectId: string,
  type: ProjectType,
): Promise<ProjectSnapshot | null> {
  const state = await snapshots(projectId);
  if (!state) return null;

  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    const docFiles = listFiles(doc);
    const folders = listFolders(doc, docFiles);
    const main = getMainFile(doc, type, docFiles);
    const imageFolder = getImageFolder(doc);
    const style = getBuiltInStyle(doc);
    const styleSheet = getStyleSheet(doc, docFiles);
    const builds = readBuilds(doc);

    const files = docFiles
      .toSorted((a, b) => a.path.localeCompare(b.path))
      .map((file): LoadedFile => {
        if (file.kind === "text") {
          const text = file.text.toJSON();
          return {
            kind: "text",
            id: file.id,
            path: file.path,
            text,
            version: fileVersion(text),
            bytes: Buffer.byteLength(text, "utf8"),
            lines: splitLines(text).length,
          };
        }
        return {
          kind: "blob",
          id: file.id,
          path: file.path,
          hash: file.hash,
          size: file.size,
        };
      });

    return {
      files,
      folders,
      mainFile: main?.path ?? null,
      imageFolder,
      style,
      styleSheet: styleSheet?.path ?? null,
      builds,
    };
  } finally {
    doc.destroy();
  }
}

export function mimeTypeForPath(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".tex") || lower.endsWith(".sty") || lower.endsWith(".cls")) {
    return "application/x-tex";
  }
  if (lower.endsWith(".bib")) return "application/x-bibtex";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "text/markdown";
  if (lower.endsWith(".css")) return "text/css";
  if (lower.endsWith(".json")) return "application/json";
  return "text/plain";
}
