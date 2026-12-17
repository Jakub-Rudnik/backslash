import { createBlobFile, createFile, listFiles } from "@backslash/shared/doc";
import { describe, expect, test } from "vite-plus/test";
import * as Y from "yjs";
import {
  carriesFiles,
  isOwnFileDrag,
  readFileDrag,
  readOwnFileDrag,
  startFileDrag,
} from "./file-drag";
import { prepare } from "./upload-sources";

const HASH = "a".repeat(64);

class Transfer {
  data = new Map<string, string>();
  get types() {
    return [...this.data.keys()];
  }
  setData(format: string, value: string) {
    this.data.set(format, value);
  }
  getData(format: string) {
    return this.data.get(format) ?? "";
  }
}

function inOtherWindow(dt: Transfer) {
  const other = new Transfer();
  for (const [format, value] of dt.data) {
    if (!format.startsWith("application/x-backslash-window-")) other.setData(format, value);
  }
  return other;
}

function sourceFiles() {
  const doc = new Y.Doc();
  createFile(doc, "figs/notes.tex", "\\section{Notes}");
  createFile(doc, "figs/latexmkrc", "$pdf_mode = 1;");
  createBlobFile(doc, "figs/plot.png", HASH, 10);
  createBlobFile(doc, "figs/data.zip", HASH, 10);
  return listFiles(doc).map((file) => ({ file, path: file.path }));
}

describe("dragging files between windows", () => {
  test("copies files into another project with their kind kept", async () => {
    const dt = new Transfer();
    startFileDrag(dt, "source-project", sourceFiles());
    expect(carriesFiles(dt)).toBe(false);

    const target = inOtherWindow(dt);
    expect(carriesFiles(target)).toBe(true);
    const failed: string[] = [];
    const items = await prepare(readFileDrag(target) ?? [], "imported", new Set(), [], failed);

    expect(failed).toEqual([]);
    expect(items).toEqual(
      expect.arrayContaining([
        { path: "imported/figs/notes.tex", copy: { text: "\\section{Notes}" } },
        { path: "imported/figs/latexmkrc", copy: { text: "$pdf_mode = 1;" } },
        {
          path: "imported/figs/plot.png",
          copy: { projectId: "source-project", hash: HASH, size: 10 },
        },
        {
          path: "imported/figs/data.zip",
          copy: { projectId: "source-project", hash: HASH, size: 10 },
        },
      ]),
    );
    expect(items).toHaveLength(4);
  });

  test("keeps the first of two files with the same name and reports the other", async () => {
    const doc = new Y.Doc();
    createFile(doc, "ch1/notes.tex", "one");
    createFile(doc, "ch2/notes.tex", "two");
    const dt = new Transfer();
    startFileDrag(
      dt,
      "source-project",
      listFiles(doc).map((file) => ({ file, path: "notes.tex" })),
    );
    const failed: string[] = [];
    const items = await prepare(readFileDrag(inOtherWindow(dt)) ?? [], "", new Set(), [], failed);

    expect(items).toHaveLength(1);
    expect(failed).toEqual(["notes.tex: more than one dropped file has this name"]);
  });

  test("offers nothing to drop for an empty folder and rejects unknown data", () => {
    const empty = new Transfer();
    startFileDrag(empty, "source-project", []);
    expect(carriesFiles(inOtherWindow(empty))).toBe(false);
    expect(readFileDrag(inOtherWindow(empty))).toBeNull();

    const forged = new Transfer();
    forged.setData("application/x-backslash-files", '{"projectId":"../etc","files":[]}');
    expect(() => readFileDrag(forged)).toThrow("unrecognized drag data");
  });

  test("reads full project paths for same-window tree drags and ignores other windows or projects", () => {
    const doc = new Y.Doc();
    createFile(doc, "chapters/intro.tex", "\\section{Intro}");
    createBlobFile(doc, "img/plot.png", HASH, 10);
    const [intro, plot] = listFiles(doc).toSorted((a, b) => a.path.localeCompare(b.path));

    const dt = new Transfer();
    startFileDrag(dt, "source-project", [
      { file: intro!, path: "intro.tex" },
      { file: plot!, path: "plot.png" },
    ]);

    expect(isOwnFileDrag(dt)).toBe(true);
    expect(readOwnFileDrag(dt, "source-project")).toEqual([
      { kind: "text", path: "chapters/intro.tex" },
      { kind: "blob", path: "img/plot.png" },
    ]);
    expect(readOwnFileDrag(dt, "other-project")).toBeNull();
    expect(isOwnFileDrag(inOtherWindow(dt))).toBe(false);
    expect(readOwnFileDrag(inOtherWindow(dt), "source-project")).toBeNull();

    const empty = new Transfer();
    startFileDrag(empty, "source-project", []);
    expect(isOwnFileDrag(empty)).toBe(false);
    expect(readOwnFileDrag(empty, "source-project")).toBeNull();
  });
});
