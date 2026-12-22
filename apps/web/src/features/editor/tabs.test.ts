import { describe, expect, test } from "vite-plus/test";
import {
  closeOtherTabs,
  closeTab,
  fileNameOf,
  keepTab,
  moveTab,
  NO_TABS,
  openTab,
  parseStoredTabs,
  reconcileTabs,
  renameSelectionRange,
  resolveTabRename,
  restoreTabs,
  serializeTabs,
  stepTab,
  tabLabels,
  type Tabs,
} from "./tabs";

const preview = { preview: true };
const regular = { preview: false };

function openAll(ids: string[], how = regular, from: Tabs = NO_TABS) {
  return ids.reduce((state, id) => openTab(state, id, how), from);
}

describe("opening files", () => {
  test("a preview open replaces the one preview tab in place, a regular open adds a tab after the active one", () => {
    let state = openAll(["main", "refs"]);
    state = openTab(state, "intro", preview);
    state = openTab(state, "outro", preview);
    expect(state).toEqual({
      tabs: [
        { id: "main", preview: false },
        { id: "refs", preview: false },
        { id: "outro", preview: true },
      ],
      activeId: "outro",
    });

    state = openTab(state, "main", preview);
    state = openTab(state, "notes", regular);
    expect(state.tabs.map((t) => t.id)).toEqual(["main", "notes", "refs", "outro"]);
    expect(state.activeId).toBe("notes");
  });

  test("opening an open file activates it, and a regular open keeps a preview tab open", () => {
    let state = openTab(openAll(["main"]), "intro", preview);
    state = openTab(state, "main", preview);
    expect(state.activeId).toBe("main");
    expect(state.tabs).toContainEqual({ id: "intro", preview: true });

    state = openTab(state, "intro", regular);
    expect(state).toEqual({
      tabs: [
        { id: "main", preview: false },
        { id: "intro", preview: false },
      ],
      activeId: "intro",
    });
  });
});

const ids = (state: Tabs) => state.tabs.map((t) => t.id);

describe("closing tabs", () => {
  test("closing the active tab activates its right neighbour, or the left one at the end", () => {
    const state = openAll(["a", "b", "c"]);
    expect(closeTab({ ...state, activeId: "b" }, "b")).toEqual({
      tabs: [
        { id: "a", preview: false },
        { id: "c", preview: false },
      ],
      activeId: "c",
    });
    expect(closeTab(state, "c").activeId).toBe("b");
    expect(closeTab(state, "a").activeId).toBe("c");
    expect(closeTab(openAll(["a"]), "a")).toEqual(NO_TABS);
  });

  test("closing other tabs keeps one tab, as it was, and makes it active", () => {
    const state = openTab(openAll(["a", "b"]), "c", preview);
    expect(closeOtherTabs({ ...state, activeId: "a" }, "c")).toEqual({
      tabs: [{ id: "c", preview: true }],
      activeId: "c",
    });
  });

  test("keeping a tab open turns the preview tab into a regular one", () => {
    const state = keepTab(openTab(openAll(["a"]), "b", preview), "b");
    expect(state.tabs).toEqual([
      { id: "a", preview: false },
      { id: "b", preview: false },
    ]);
    expect(ids(openTab(state, "c", preview))).toEqual(["a", "b", "c"]);
  });
});

describe("moving between tabs", () => {
  test("dragging a tab to a new place keeps it open and leaves the active tab alone", () => {
    const state = openTab(openAll(["a", "b", "c"]), "d", preview);
    const moved = moveTab({ ...state, activeId: "b" }, "d", 0);
    expect(moved.tabs).toEqual([
      { id: "d", preview: false },
      { id: "a", preview: false },
      { id: "b", preview: false },
      { id: "c", preview: false },
    ]);
    expect(moved.activeId).toBe("b");
    expect(ids(moveTab(state, "a", 2))).toEqual(["b", "c", "a", "d"]);
    expect(ids(moveTab(state, "b", 99))).toEqual(["a", "c", "d", "b"]);
  });

  test("next and previous wrap around the ends", () => {
    const state = openAll(["a", "b", "c"]);
    expect(stepTab(state, 1).activeId).toBe("a");
    expect(stepTab(state, -1).activeId).toBe("b");
    expect(stepTab({ ...state, activeId: "a" }, -1).activeId).toBe("c");
    expect(stepTab(NO_TABS, 1)).toEqual(NO_TABS);
  });
});

describe("keeping tabs in step with the project", () => {
  test("a deleted file's tab closes and its neighbour becomes active", () => {
    const state = { ...openAll(["a", "b", "c"]), activeId: "b" };
    expect(reconcileTabs(state, { fileIds: ["a", "c"], mainId: "a", preview: true })).toEqual({
      tabs: [
        { id: "a", preview: false },
        { id: "c", preview: false },
      ],
      activeId: "c",
    });
  });

  test("with no tabs left, the main file shows as a preview tab, or a regular one with previews off", () => {
    const files = { fileIds: ["main"], mainId: "main" };
    expect(reconcileTabs(openAll(["a"]), { ...files, preview: true })).toEqual({
      tabs: [{ id: "main", preview: true }],
      activeId: "main",
    });
    expect(reconcileTabs(openAll(["a"]), { ...files, preview: false })).toEqual({
      tabs: [{ id: "main", preview: false }],
      activeId: "main",
    });
    expect(reconcileTabs(NO_TABS, { fileIds: [], mainId: null, preview: true })).toEqual(NO_TABS);
  });
});

describe("restoring tabs on load", () => {
  const files = { fileIds: ["main", "a", "b", "c"], mainId: "main" };

  test("stored tabs come back, minus files that are gone, with the hash file active", () => {
    const stored = { ...openAll(["a", "gone", "b"]), activeId: "b" };
    expect(restoreTabs(stored, { ...files, hashId: "a", preview: true })).toEqual({
      tabs: [
        { id: "a", preview: false },
        { id: "b", preview: false },
      ],
      activeId: "a",
    });
    expect(restoreTabs(stored, { ...files, hashId: null, preview: true }).activeId).toBe("b");
    expect(restoreTabs(stored, { ...files, hashId: "gone", preview: true }).activeId).toBe("b");
  });

  test("a hash file not among the stored tabs opens as a preview tab, or a regular one with previews off", () => {
    const stored = openTab(openAll(["a"]), "b", preview);
    expect(restoreTabs(stored, { ...files, hashId: "c", preview: true }).tabs).toEqual([
      { id: "a", preview: false },
      { id: "c", preview: true },
    ]);
    expect(restoreTabs(stored, { ...files, hashId: "c", preview: false }).tabs).toEqual([
      { id: "a", preview: false },
      { id: "b", preview: true },
      { id: "c", preview: false },
    ]);
  });

  test("with nothing stored, the hash file or else the main file opens, as a preview tab when previews are on", () => {
    expect(restoreTabs(NO_TABS, { ...files, hashId: null, preview: true })).toEqual({
      tabs: [{ id: "main", preview: true }],
      activeId: "main",
    });
    expect(restoreTabs(NO_TABS, { ...files, hashId: "c", preview: true })).toEqual({
      tabs: [{ id: "c", preview: true }],
      activeId: "c",
    });
    expect(restoreTabs(NO_TABS, { ...files, hashId: null, preview: false })).toEqual({
      tabs: [{ id: "main", preview: false }],
      activeId: "main",
    });
  });
});

describe("tab labels", () => {
  test("same names get the shortest folder that tells them apart", () => {
    expect(
      tabLabels([
        "main.tex",
        "chapters/intro.tex",
        "appendix/intro.tex",
        "a/sec/body.tex",
        "b/sec/body.tex",
        "sec/body.tex",
        "fig.png",
        "img/fig.png",
      ]),
    ).toEqual([
      { name: "main.tex", folder: "" },
      { name: "intro.tex", folder: "chapters" },
      { name: "intro.tex", folder: "appendix" },
      { name: "body.tex", folder: "a/sec" },
      { name: "body.tex", folder: "b/sec" },
      { name: "body.tex", folder: "sec" },
      { name: "fig.png", folder: "" },
      { name: "fig.png", folder: "img" },
    ]);
  });
});

describe("stored tabs", () => {
  test("tabs and the positions of open tabs survive a round trip", () => {
    const state = { ...openTab(openAll(["a"]), "b", preview), activeId: "a" };
    const positions = {
      a: { anchor: 3, head: 7, top: 120 },
      closed: { anchor: 1, head: 1, top: 0 },
    };
    expect(parseStoredTabs(serializeTabs(state, positions))).toEqual({
      ...state,
      positions: { a: positions.a },
    });
  });

  test("junk is dropped piece by piece instead of losing everything", () => {
    const raw = JSON.stringify({
      tabs: [
        { id: "a", preview: true },
        { id: "b", preview: true },
        "junk",
        { id: 4 },
        { id: "a" },
        { id: "c", preview: "yes" },
      ],
      activeId: 12,
      positions: { a: { anchor: 2, head: -1, top: 5 }, b: { anchor: 1, head: 1, top: 0 }, c: 7 },
    });
    expect(parseStoredTabs(raw)).toEqual({
      tabs: [
        { id: "a", preview: true },
        { id: "b", preview: false },
        { id: "c", preview: false },
      ],
      activeId: null,
      positions: { b: { anchor: 1, head: 1, top: 0 } },
    });
    for (const broken of [null, "", "{", "[]", '"tabs"', '{"tabs":7}']) {
      expect(parseStoredTabs(broken)).toEqual({ ...NO_TABS, positions: {} });
    }
  });
});

describe("tab rename helpers", () => {
  test("extracts the file basename and selects the stem before the extension", () => {
    expect(fileNameOf("main.tex")).toBe("main.tex");
    expect(fileNameOf("chapters/intro.tex")).toBe("intro.tex");
    expect(fileNameOf("a/b/archive.tar.gz")).toBe("archive.tar.gz");

    expect(renameSelectionRange("main.tex")).toEqual([0, 4]);
    expect(renameSelectionRange("archive.tar.gz")).toEqual([0, 11]);
    expect(renameSelectionRange("Makefile")).toEqual([0, 8]);
    expect(renameSelectionRange(".env")).toEqual([0, 4]);
  });

  test("resolves renamed paths while preserving the parent folder and rejecting slashes", () => {
    expect(resolveTabRename("main.tex", "paper.tex")).toEqual({
      kind: "rename",
      path: "paper.tex",
    });
    expect(resolveTabRename("chapters/intro.tex", "overview.tex")).toEqual({
      kind: "rename",
      path: "chapters/overview.tex",
    });
    expect(resolveTabRename("a/b/intro.tex", "  overview.tex  ")).toEqual({
      kind: "rename",
      path: "a/b/overview.tex",
    });

    expect(resolveTabRename("chapters/intro.tex", "intro.tex")).toEqual({ kind: "unchanged" });
    expect(resolveTabRename("chapters/intro.tex", "  intro.tex  ")).toEqual({ kind: "unchanged" });
    expect(resolveTabRename("chapters/intro.tex", "")).toEqual({ kind: "unchanged" });
    expect(resolveTabRename("chapters/intro.tex", "   ")).toEqual({ kind: "unchanged" });

    expect(resolveTabRename("chapters/intro.tex", "sub/overview.tex")).toEqual({
      kind: "error",
      message: "File name can't contain '/'",
    });
    expect(resolveTabRename("main.tex", "/main.tex")).toEqual({
      kind: "error",
      message: "File name can't contain '/'",
    });
  });
});
