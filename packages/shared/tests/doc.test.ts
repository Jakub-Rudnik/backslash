import { expect, test } from "vite-plus/test";
import * as Y from "yjs";
import {
  createBlobFile,
  createFile,
  createFolder,
  DEFAULT_IMAGE_FOLDER,
  deleteFile,
  deleteFolder,
  getBuiltInStyle,
  getImageFolder,
  getMainFile,
  getStyleSheet,
  LEGACY_TEXT_FIELD,
  listFiles,
  listFolders,
  projectMap,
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
  validatePath,
  type DocFile,
} from "../src/doc.ts";

const content = (f: DocFile | undefined) => (f?.kind === "text" ? f.text.toJSON() : f?.hash);

test("seeds an empty doc with the main file of its project type", () => {
  const latex = new Y.Doc();
  expect(seedProject(latex, "latex")).toBe(true);
  expect(seedProject(latex, "latex")).toBe(false);
  const [tex] = listFiles(latex);
  expect(tex?.path).toBe("main.tex");
  expect(content(tex)).toContain("\\usepackage{graphicx}");
  expect(getMainFile(latex, "latex")?.id).toBe(tex?.id);

  const customLatex = new Y.Doc();
  expect(seedProject(customLatex, "latex", "hello")).toBe(true);
  expect(content(listFiles(customLatex)[0])).toBe("hello");

  const markdown = new Y.Doc();
  expect(seedProject(markdown, "markdown")).toBe(true);
  const [md, ...rest] = listFiles(markdown);
  expect(rest).toEqual([]);
  expect(md?.path).toBe("README.md");
  expect(content(md)).toMatch(/^# /);
  expect(getMainFile(markdown, "markdown")?.id).toBe(md?.id);
  expect(getMainFile(markdown, "latex")).toBeNull();
});

test("migrates legacy single-file doc", () => {
  const doc = new Y.Doc();
  doc.getText(LEGACY_TEXT_FIELD).insert(0, "old");
  seedProject(doc, "latex", "default");
  expect(content(listFiles(doc)[0])).toBe("old");
  expect(doc.getText(LEGACY_TEXT_FIELD).length).toBe(0);
});

test("create, rename, delete", () => {
  const doc = new Y.Doc();
  const id = createFile(doc, "a.tex", "x");
  expect(() => createFile(doc, "a.tex")).toThrow();
  expect(() => createFile(doc, "a.tex/b.tex")).toThrow();
  expect(validatePath(doc, "../a.tex")).not.toBeNull();

  renameFile(doc, id, "ch/a.tex");
  expect(listFiles(doc).map((f) => f.path)).toEqual(["ch/a.tex"]);
  expect(content(listFiles(doc)[0])).toBe("x");
  expect(validatePath(doc, "ch/a.tex", id)).toBeNull();

  deleteFile(doc, id);
  expect(listFiles(doc)).toEqual([]);
});

test("main file falls back to main.tex, then first .tex", () => {
  const doc = new Y.Doc();
  createFile(doc, "refs.bib");
  createFile(doc, "a.md");
  const b = createFile(doc, "b.tex");
  expect(getMainFile(doc, "latex")?.id).toBe(b);
  const main = createFile(doc, "main.tex");
  expect(getMainFile(doc, "latex")?.id).toBe(main);
  setMainFile(doc, b);
  expect(getMainFile(doc, "latex")?.id).toBe(b);
  deleteFile(doc, b);
  expect(getMainFile(doc, "latex")?.id).toBe(main);
});

test("a Markdown project's main file is an .md file: chosen, then README.md, then first", () => {
  const doc = new Y.Doc();
  const tex = createFile(doc, "main.tex");
  createFile(doc, "notes.txt");
  const b = createFile(doc, "notes/b.md");
  expect(getMainFile(doc, "markdown")?.id).toBe(b);
  const readme = createFile(doc, "README.md");
  expect(getMainFile(doc, "markdown")?.id).toBe(readme);
  setMainFile(doc, b);
  expect(getMainFile(doc, "markdown")?.id).toBe(b);
  setMainFile(doc, tex);
  expect(getMainFile(doc, "markdown")?.id).toBe(readme);
  expect(getMainFile(doc, "latex")?.id).toBe(tex);
});

test("concurrent creates of the same path converge", () => {
  const a = new Y.Doc();
  const b = new Y.Doc();
  createFile(a, "x.tex", "from a");
  createFile(b, "x.tex", "from b");
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  const paths = (doc: Y.Doc) => listFiles(doc).map((f) => [f.path, content(f)]);
  expect(paths(a)).toEqual(paths(b));
  expect(
    paths(a)
      .map(([p]) => String(p))
      .toSorted((x, y) => x.localeCompare(y)),
  ).toEqual(["x-2.tex", "x.tex"]);
});

test("ignores malformed entries", () => {
  const doc = new Y.Doc();
  const files = doc.getMap("files");
  files.set("bad1", "not a map");
  const bad2 = new Y.Map();
  files.set("bad2", bad2);
  bad2.set("path", "../evil.tex");
  bad2.set("content", new Y.Text("x"));
  expect(listFiles(doc)).toEqual([]);
});

test("rename and delete folders", () => {
  const doc = new Y.Doc();
  createFile(doc, "ch/a.tex");
  createFile(doc, "ch/sub/b.tex");
  createFile(doc, "chx.tex");
  createFile(doc, "other/c.tex");
  const paths = () =>
    listFiles(doc)
      .map((f) => f.path)
      .toSorted((a, b) => a.localeCompare(b));

  expect(() => renameFolder(doc, "ch", "other")).not.toThrow();
  expect(paths()).toEqual(["chx.tex", "other/a.tex", "other/c.tex", "other/sub/b.tex"]);
  expect(() => renameFolder(doc, "other", "chx.tex")).toThrow();
  expect(() => renameFolder(doc, "other", "other/deeper")).toThrow();

  deleteFolder(doc, "other/sub");
  expect(paths()).toEqual(["chx.tex", "other/a.tex", "other/c.tex"]);
});

const HASH = "a".repeat(64);

test("blob files and replacing content", () => {
  const doc = new Y.Doc();
  const img = createBlobFile(doc, "fig.png", HASH, 10);
  expect(listFiles(doc)).toEqual([
    { kind: "blob", id: img, path: "fig.png", hash: HASH, size: 10 },
  ]);
  expect(() => createBlobFile(doc, "fig.png", HASH, 10)).toThrow();

  replaceFile(doc, img, { hash: "b".repeat(64), size: 20 });
  expect(listFiles(doc)[0]).toMatchObject({ kind: "blob", hash: "b".repeat(64), size: 20 });

  const tex = createFile(doc, "a.tex", "old");
  replaceFile(doc, tex, { text: "new" });
  expect(content(listFiles(doc).find((f) => f.id === tex))).toBe("new");

  replaceFile(doc, tex, { hash: HASH, size: 1 });
  expect(listFiles(doc).find((f) => f.id === tex)?.kind).toBe("blob");
  replaceFile(doc, tex, { text: "back" });
  expect(content(listFiles(doc).find((f) => f.id === tex))).toBe("back");
});

test("blob is never the main file", () => {
  const doc = new Y.Doc();
  createBlobFile(doc, "main.tex", HASH, 1);
  expect(getMainFile(doc, "latex")).toBeNull();
});

test("ignores blobs with invalid hash", () => {
  const doc = new Y.Doc();
  const entry = new Y.Map();
  doc.getMap("files").set("x", entry);
  entry.set("path", "a.png");
  entry.set("hash", "../../etc/passwd");
  entry.set("size", 1);
  expect(listFiles(doc)).toEqual([]);
});

test("upsert creates or replaces by path", () => {
  const doc = new Y.Doc();
  const id = upsertFile(doc, "fig.png", { hash: HASH, size: 1 });
  expect(upsertFile(doc, "fig.png", { hash: "c".repeat(64), size: 2 })).toBe(id);
  expect(listFiles(doc)).toHaveLength(1);
  expect(listFiles(doc)[0]).toMatchObject({ hash: "c".repeat(64) });
});

test("file count limit", () => {
  const doc = new Y.Doc();
  for (let i = 0; i < 200; i++) createFile(doc, `f${i}.tex`);
  expect(() => createFile(doc, "one-more.tex")).toThrow(/at most/);
  expect(validatePath(doc, "renamed.tex", listFiles(doc)[0]!.id)).toBeNull();
});

test("concurrent text replaces don't merge", () => {
  const a = new Y.Doc();
  const id = createFile(a, "a.tex", "original");
  const b = new Y.Doc();
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  replaceFile(a, id, { text: "from a" });
  replaceFile(b, id, { text: "from b" });
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  const result = content(listFiles(a)[0]);
  expect(result).toBe(content(listFiles(b)[0]));
  expect(["from a", "from b"]).toContain(result);
});

test("explicit folders: created empty, kept when emptied, moved and deleted with their tree", () => {
  const doc = new Y.Doc();
  createFolder(doc, "figures");
  expect(listFolders(doc)).toEqual(["figures"]);
  expect(validateFolderPath(doc, "figures")).not.toBeNull();
  expect(validatePath(doc, "figures")).not.toBeNull();
  expect(validatePath(doc, "figures/a.png")).toBeNull();

  const id = createFile(doc, "ch/intro.tex");
  expect(validateFolderPath(doc, "ch")).not.toBeNull();
  expect(validateFolderPath(doc, "ch/intro.tex")).not.toBeNull();
  renameFile(doc, id, "figures/intro.tex");
  expect(listFolders(doc)).toEqual(["ch", "figures"]);

  createFolder(doc, "ch/empty");
  renameFolder(doc, "ch", "figures/ch");
  expect(listFolders(doc)).toEqual(["figures", "figures/ch", "figures/ch/empty"]);
  expect(() => renameFolder(doc, "figures/ch", "figures/intro.tex")).toThrow();

  deleteFile(doc, id);
  deleteFolder(doc, "figures/ch");
  expect(listFolders(doc)).toEqual(["figures"]);
  expect(listFiles(doc)).toEqual([]);
});

test("concurrent folder and file with the same path: the file wins", () => {
  const a = new Y.Doc();
  const b = new Y.Doc();
  createFolder(a, "notes");
  createFolder(a, "keep");
  createFile(b, "notes", "x");
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  expect(listFolders(a)).toEqual(["keep"]);
  expect(listFiles(a).map((f) => f.path)).toEqual(["notes"]);
});

test("image folder defaults to img, can be set, and ignores malformed values", () => {
  const doc = new Y.Doc();
  expect(DEFAULT_IMAGE_FOLDER).toBe("img");
  expect(getImageFolder(doc)).toBe("img");

  setImageFolder(doc, "figures");
  expect(getImageFolder(doc)).toBe("figures");

  setImageFolder(doc, "assets/diagrams");
  expect(getImageFolder(doc)).toBe("assets/diagrams");

  expect(() => setImageFolder(doc, "../evil")).toThrow();
  expect(() => setImageFolder(doc, "")).toThrow();
  expect(getImageFolder(doc)).toBe("assets/diagrams");

  projectMap(doc).set("imageFolder", "../evil");
  expect(getImageFolder(doc)).toBe("img");
  projectMap(doc).set("imageFolder", 42);
  expect(getImageFolder(doc)).toBe("img");
});

test("image folder follows rename and move of itself or an ancestor", () => {
  const doc = new Y.Doc();
  createFolder(doc, "img");
  renameFolder(doc, "img", "photos");
  expect(getImageFolder(doc)).toBe("photos");

  createFolder(doc, "ch1");
  renameFolder(doc, "photos", "ch1/photos");
  expect(getImageFolder(doc)).toBe("ch1/photos");

  createFolder(doc, "ch10");
  renameFolder(doc, "ch10", "ch20");
  expect(getImageFolder(doc)).toBe("ch1/photos");

  renameFolder(doc, "ch1", "part1");
  expect(getImageFolder(doc)).toBe("part1/photos");

  createFolder(doc, "archive");
  renameFolder(doc, "part1", "archive/part1");
  expect(getImageFolder(doc)).toBe("archive/part1/photos");
});

test("image folder falls back to img when it or an ancestor is deleted", () => {
  const doc = new Y.Doc();
  createFolder(doc, "figures");
  setImageFolder(doc, "figures");
  createFolder(doc, "other");
  deleteFolder(doc, "other");
  expect(getImageFolder(doc)).toBe("figures");

  deleteFolder(doc, "figures");
  expect(getImageFolder(doc)).toBe("img");

  createFolder(doc, "media/sub/pics");
  setImageFolder(doc, "media/sub/pics");
  createFolder(doc, "media2");
  deleteFolder(doc, "media2");
  expect(getImageFolder(doc)).toBe("media/sub/pics");

  deleteFolder(doc, "media");
  expect(getImageFolder(doc)).toBe("img");
});

test("style: built-in style defaults to default, style sheet must be a .css text file", () => {
  const doc = new Y.Doc();
  expect(getBuiltInStyle(doc)).toBe("default");
  setBuiltInStyle(doc, "serif");
  expect(getBuiltInStyle(doc)).toBe("serif");
  projectMap(doc).set("style", "comic-sans");
  expect(getBuiltInStyle(doc)).toBe("default");

  const css = createFile(doc, "styles/paper.css", "p { color: red }");
  const md = createFile(doc, "README.md");
  expect(getStyleSheet(doc)).toBeNull();
  setStyleSheet(doc, md);
  expect(getStyleSheet(doc)).toBeNull();
  setStyleSheet(doc, css);
  expect(getStyleSheet(doc)?.path).toBe("styles/paper.css");
  renameFolder(doc, "styles", "theme");
  expect(getStyleSheet(doc)?.path).toBe("theme/paper.css");
  deleteFile(doc, css);
  expect(getStyleSheet(doc)).toBeNull();
  setStyleSheet(doc, null);
  expect(projectMap(doc).has("styleSheetId")).toBe(false);
});
