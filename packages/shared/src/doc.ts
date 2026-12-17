import * as Y from "yjs";
import * as z from "zod";
import type { ProjectType } from "./api.ts";
import { BlobHash, DEFAULT_SOURCE, DOC_BUILD_FIELD, MAX_FILES, SharedBuild } from "./index.ts";
import {
  FilePath,
  findPathConflict,
  isMarkdownFile,
  isStyleSheetFile,
  isTexFile,
  resolvePathConflicts,
} from "./paths.ts";

const DOC_FILES_FIELD = "files";
const DOC_PROJECT_FIELD = "project";
const DOC_FOLDERS_FIELD = "folders";
const LEGACY_TEXT_FIELD = "source";
const DEFAULT_IMAGE_FOLDER = "img";
const BuiltInStyle = z.enum(["default", "serif", "compact"]);
type BuiltInStyle = z.infer<typeof BuiltInStyle>;
const DEFAULT_MAIN_FILE: Record<ProjectType, string> = { latex: "main.tex", markdown: "README.md" };
const IS_MAIN_FILE: Record<ProjectType, (path: string) => boolean> = {
  latex: isTexFile,
  markdown: isMarkdownFile,
};

type DocTextFile = { kind: "text"; id: string; path: string; text: Y.Text };
type DocBlobFile = { kind: "blob"; id: string; path: string; hash: string; size: number };
type DocFile = DocTextFile | DocBlobFile;

function filesMap(doc: Y.Doc) {
  return doc.getMap<Y.Map<unknown>>(DOC_FILES_FIELD);
}

function foldersMap(doc: Y.Doc) {
  return doc.getMap<unknown>(DOC_FOLDERS_FIELD);
}

function projectMap(doc: Y.Doc) {
  return doc.getMap<unknown>(DOC_PROJECT_FIELD);
}

function newFileId() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function listFiles(doc: Y.Doc): DocFile[] {
  const files: DocFile[] = [];
  for (const [id, entry] of filesMap(doc)) {
    if (!(entry instanceof Y.Map)) continue;
    const path = entry.get("path");
    if (typeof path !== "string" || !FilePath.safeParse(path).success) continue;
    const text = entry.get("content");
    const hash = BlobHash.safeParse(entry.get("hash"));
    const size = entry.get("size");
    if (text instanceof Y.Text) {
      files.push({ kind: "text", id, path, text });
    } else if (hash.success && typeof size === "number") {
      files.push({ kind: "blob", id, path, hash: hash.data, size });
    }
  }
  return resolvePathConflicts(files);
}

function listFolders(doc: Y.Doc, files: DocFile[] = listFiles(doc)): string[] {
  const paths = files.map((f) => f.path);
  return [...foldersMap(doc).keys()]
    .filter((p) => FilePath.safeParse(p).success && findPathConflict(paths, [p]) === null)
    .toSorted();
}

function parentDir(path: string) {
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
}

function keepParentFolder(doc: Y.Doc, path: string) {
  const dir = parentDir(path);
  if (dir && !foldersMap(doc).has(dir)) foldersMap(doc).set(dir, true);
}

function canBeMainFile(type: ProjectType, path: string): boolean {
  return IS_MAIN_FILE[type](path);
}

function getMainFile(
  doc: Y.Doc,
  type: ProjectType,
  files: DocFile[] = listFiles(doc),
): DocTextFile | null {
  const candidates = files.filter(
    (f): f is DocTextFile => f.kind === "text" && canBeMainFile(type, f.path),
  );
  const chosen = projectMap(doc).get("mainFileId");
  return (
    candidates.find((f) => f.id === chosen) ??
    candidates.find((f) => f.path === DEFAULT_MAIN_FILE[type]) ??
    candidates.toSorted((a, b) => a.path.localeCompare(b.path))[0] ??
    null
  );
}

const INVALID_PATH = "Use letters, digits, '.', '_', '-' and '/' only";
const PATH_TAKEN = "A file or folder with this name exists";

function validatePath(doc: Y.Doc, path: string, ignoreId?: string): string | null {
  if (!FilePath.safeParse(path).success) return INVALID_PATH;
  const files = listFiles(doc);
  if (ignoreId === undefined && files.length >= MAX_FILES) {
    return `A project can have at most ${MAX_FILES} files`;
  }
  const others = files.filter((f) => f.id !== ignoreId).map((f) => f.path);
  if (findPathConflict([...others, path], listFolders(doc, files)) !== null) return PATH_TAKEN;
  return null;
}

function validateFolderPath(doc: Y.Doc, path: string): string | null {
  if (!FilePath.safeParse(path).success) return INVALID_PATH;
  const files = listFiles(doc);
  const folders = listFolders(doc, files);
  if (folders.length >= MAX_FILES) return `A project can have at most ${MAX_FILES} folders`;
  const paths = files.map((f) => f.path);
  const exists = folders.includes(path) || paths.some((p) => isInFolder(p, path));
  if (exists || findPathConflict(paths, [...folders, path]) !== null) return PATH_TAKEN;
  return null;
}

function createFolder(doc: Y.Doc, path: string) {
  const error = validateFolderPath(doc, path);
  if (error) throw new Error(error);
  foldersMap(doc).set(path, true);
}

function assertPath(doc: Y.Doc, path: string, ignoreId?: string) {
  const error = validatePath(doc, path, ignoreId);
  if (error) throw new Error(error);
}

function createFile(doc: Y.Doc, path: string, content = ""): string {
  assertPath(doc, path);
  const id = newFileId();
  doc.transact(() => {
    const entry = new Y.Map<unknown>();
    filesMap(doc).set(id, entry);
    entry.set("path", path);
    entry.set("content", new Y.Text(content));
  });
  return id;
}

function createBlobFile(doc: Y.Doc, path: string, hash: string, size: number): string {
  assertPath(doc, path);
  const id = newFileId();
  doc.transact(() => {
    const entry = new Y.Map<unknown>();
    filesMap(doc).set(id, entry);
    entry.set("path", path);
    entry.set("hash", hash);
    entry.set("size", size);
  });
  return id;
}

function replaceFile(doc: Y.Doc, id: string, content: FileContent) {
  const entry = filesMap(doc).get(id);
  if (!entry) return;
  doc.transact(() => {
    if ("text" in content) {
      entry.delete("hash");
      entry.delete("size");
      entry.set("content", new Y.Text(content.text));
    } else {
      entry.delete("content");
      entry.set("hash", content.hash);
      entry.set("size", content.size);
    }
  });
}

type FileContent = { text: string } | { hash: string; size: number };

function upsertFile(doc: Y.Doc, path: string, content: FileContent): string {
  const existing = listFiles(doc).find((f) => f.path === path);
  if (existing) {
    replaceFile(doc, existing.id, content);
    return existing.id;
  }
  return "text" in content
    ? createFile(doc, path, content.text)
    : createBlobFile(doc, path, content.hash, content.size);
}

function renameFile(doc: Y.Doc, id: string, path: string) {
  assertPath(doc, path, id);
  const entry = filesMap(doc).get(id);
  const old = entry?.get("path");
  doc.transact(() => {
    if (typeof old === "string" && parentDir(old) !== parentDir(path)) keepParentFolder(doc, old);
    entry?.set("path", path);
  });
}

function deleteFile(doc: Y.Doc, id: string) {
  const path = filesMap(doc).get(id)?.get("path");
  doc.transact(() => {
    if (typeof path === "string") keepParentFolder(doc, path);
    filesMap(doc).delete(id);
  });
}

function isInFolder(path: string, dir: string) {
  return path.startsWith(`${dir}/`);
}

const isFolderOrInside = (path: string, dir: string) => path === dir || isInFolder(path, dir);

function validateFolderRename(doc: Y.Doc, from: string, to: string): string | null {
  if (!FilePath.safeParse(to).success) return INVALID_PATH;
  if (isInFolder(to, from)) return "Can't move a folder into itself";
  const move = (p: string) => to + p.slice(from.length);
  const files = listFiles(doc).map((f) => f.path);
  const folders = listFolders(doc);
  const nextFiles = files.map((p) => (isInFolder(p, from) ? move(p) : p));
  const nextFolders = folders.map((p) => (isFolderOrInside(p, from) ? move(p) : p));
  if (findPathConflict(nextFiles, [...nextFolders, to]) !== null) return PATH_TAKEN;
  return null;
}

function renameFolder(doc: Y.Doc, from: string, to: string) {
  const error = validateFolderRename(doc, from, to);
  if (error) throw new Error(error);
  const move = (p: string) => to + p.slice(from.length);
  const files = filesMap(doc);
  const folders = foldersMap(doc);
  const imageFolder = getImageFolder(doc);
  doc.transact(() => {
    if (parentDir(from) !== parentDir(to)) keepParentFolder(doc, from);
    for (const f of listFiles(doc)) {
      if (isInFolder(f.path, from)) files.get(f.id)?.set("path", move(f.path));
    }
    for (const p of [...folders.keys()]) {
      if (!isFolderOrInside(p, from)) continue;
      folders.delete(p);
      folders.set(move(p), true);
    }
    if (isFolderOrInside(imageFolder, from)) projectMap(doc).set("imageFolder", move(imageFolder));
  });
}

function deleteFolder(doc: Y.Doc, dir: string) {
  const files = filesMap(doc);
  const folders = foldersMap(doc);
  const imageFolder = storedImageFolder(doc);
  doc.transact(() => {
    keepParentFolder(doc, dir);
    for (const f of listFiles(doc)) if (isInFolder(f.path, dir)) files.delete(f.id);
    for (const p of [...folders.keys()]) if (isFolderOrInside(p, dir)) folders.delete(p);
    if (imageFolder !== null && isFolderOrInside(imageFolder, dir)) {
      projectMap(doc).delete("imageFolder");
    }
  });
}

function setMainFile(doc: Y.Doc, id: string) {
  projectMap(doc).set("mainFileId", id);
}

function storedImageFolder(doc: Y.Doc): string | null {
  const dir = projectMap(doc).get("imageFolder");
  return typeof dir === "string" && FilePath.safeParse(dir).success ? dir : null;
}

function getImageFolder(doc: Y.Doc): string {
  return storedImageFolder(doc) ?? DEFAULT_IMAGE_FOLDER;
}

function setImageFolder(doc: Y.Doc, dir: string) {
  if (!FilePath.safeParse(dir).success) throw new Error(INVALID_PATH);
  projectMap(doc).set("imageFolder", dir);
}

function getBuiltInStyle(doc: Y.Doc): BuiltInStyle {
  const style = BuiltInStyle.safeParse(projectMap(doc).get("style"));
  return style.success ? style.data : "default";
}

function setBuiltInStyle(doc: Y.Doc, style: BuiltInStyle) {
  projectMap(doc).set("style", style);
}

function getStyleSheet(doc: Y.Doc, files: DocFile[] = listFiles(doc)): DocTextFile | null {
  const id = projectMap(doc).get("styleSheetId");
  const file = files.find((f) => f.id === id);
  return file?.kind === "text" && isStyleSheetFile(file.path) ? file : null;
}

function setStyleSheet(doc: Y.Doc, id: string | null) {
  if (id === null) projectMap(doc).delete("styleSheetId");
  else projectMap(doc).set("styleSheetId", id);
}

function seedProject(doc: Y.Doc, type: ProjectType, defaultSource = DEFAULT_SOURCE[type]): boolean {
  if (filesMap(doc).size > 0) return false;
  const legacy = doc.getText(LEGACY_TEXT_FIELD);
  const source = legacy.length > 0 ? legacy.toJSON() : defaultSource;
  doc.transact(() => {
    const id = createFile(doc, DEFAULT_MAIN_FILE[type], source);
    setMainFile(doc, id);
    legacy.delete(0, legacy.length);
  });
  return true;
}

function isFileTreeChange(events: Y.YEvent<Y.AbstractType<unknown>>[]): boolean {
  return events.some((e) => e.target instanceof Y.Map);
}

type DocBuilds = { latest: SharedBuild | null; pdf: SharedBuild | null };

function readBuilds(doc: Y.Doc): DocBuilds {
  const map = doc.getMap(DOC_BUILD_FIELD);
  const latest = SharedBuild.safeParse(map.get("latest"));
  const pdf = SharedBuild.safeParse(map.get("pdf"));
  return {
    latest: latest.success ? latest.data : null,
    pdf: pdf.success ? pdf.data : null,
  };
}

function writeBuild(doc: Y.Doc, build: SharedBuild) {
  const map = doc.getMap(DOC_BUILD_FIELD);
  doc.transact(() => {
    map.set("latest", build);
    if (build.status === "success") map.set("pdf", build);
  });
}

export {
  BuiltInStyle,
  canBeMainFile,
  createBlobFile,
  createFile,
  createFolder,
  DEFAULT_IMAGE_FOLDER,
  DEFAULT_MAIN_FILE,
  deleteFile,
  deleteFolder,
  DOC_FILES_FIELD,
  DOC_PROJECT_FIELD,
  filesMap,
  foldersMap,
  getBuiltInStyle,
  getImageFolder,
  getMainFile,
  getStyleSheet,
  isFileTreeChange,
  LEGACY_TEXT_FIELD,
  listFiles,
  listFolders,
  parentDir,
  projectMap,
  isInFolder,
  readBuilds,
  renameFile,
  renameFolder,
  replaceFile,
  seedProject,
  setBuiltInStyle,
  setImageFolder,
  setMainFile,
  setStyleSheet,
  upsertFile,
  validateFolderPath,
  validateFolderRename,
  validatePath,
  writeBuild,
};
export type { DocBlobFile, DocBuilds, DocFile, DocTextFile, FileContent };
