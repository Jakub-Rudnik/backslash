import { getMainFile, listFiles } from "@backslash/shared/doc";
import { expect, test } from "vite-plus/test";
import * as Y from "yjs";
import { ensureProject } from "../src/initial-state.ts";

const load = (state: Uint8Array) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return doc;
};

test("seeds a new LaTeX project with main.tex loading graphicx", () => {
  const doc = load(ensureProject(null, "latex")!);
  expect(listFiles(doc).map((f) => f.path)).toEqual(["main.tex"]);
  const main = getMainFile(doc, "latex");
  expect(main?.path).toBe("main.tex");
  expect(main?.text.toJSON()).toContain("\\usepackage{graphicx}");
});

test("seeds a new Markdown project with only README.md as its main file", () => {
  const doc = load(ensureProject(null, "markdown")!);
  expect(listFiles(doc).map((f) => f.path)).toEqual(["README.md"]);
  expect(getMainFile(doc, "markdown")?.path).toBe("README.md");
});

test("leaves existing projects alone", () => {
  expect(ensureProject(ensureProject(null, "latex"), "latex")).toBeNull();
  expect(ensureProject(ensureProject(null, "markdown"), "markdown")).toBeNull();
});

test("migrates a single-file doc", () => {
  const old = new Y.Doc();
  old.getText("source").insert(0, "old text");
  const [file] = listFiles(load(ensureProject(Y.encodeStateAsUpdate(old), "latex")!));
  expect(file?.kind === "text" && file.text.toJSON()).toBe("old text");
});
