import { nextSnippetField, prevSnippetField, snippet } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { describe, expect, test } from "vite-plus/test";
import {
  buildTexSnippet,
  clipboardPrefersText,
  formatRefusalMessage,
  planImageInsert,
  type ImageInsertInput,
  type IncomingImage,
} from "./insert-image";
import {
  addPendingImageAnchor,
  pendingImageAnchors,
  removePendingImageAnchor,
} from "./insert-image-extension";

const NOW = new Date(2026, 11, 17, 15, 4, 9);

const PASTE_PNG: IncomingImage = { name: "image.png", type: "image/png", source: "paste" };
const DROP_PNG: IncomingImage = { name: "plot.png", type: "image/png", source: "drop" };
const DROP_JPG: IncomingImage = { name: "photo.jpg", type: "image/jpeg", source: "drop" };
const DROP_PDF: IncomingImage = { name: "diagram.pdf", type: "application/pdf", source: "drop" };

interface PlanOptions {
  filePath?: string;
  projectPaths?: readonly string[];
  projectFolders?: readonly string[];
  projectTexts?: readonly string[];
  extraLabels?: readonly string[];
  imageFolder?: string;
  now?: Date;
}

function planAt(marked: string, files: readonly IncomingImage[], options: PlanOptions = {}) {
  const first = marked.indexOf("|");
  const second = marked.indexOf("|", first + 1);
  const hasSelection = second !== -1;
  const text = hasSelection
    ? marked.slice(0, first) + marked.slice(first + 1, second) + marked.slice(second + 1)
    : marked.slice(0, first) + marked.slice(first + 1);
  const input: ImageInsertInput = {
    text,
    from: first,
    to: hasSelection ? second - 1 : first,
    filePath: options.filePath ?? "main.tex",
    projectPaths: options.projectPaths ?? ["main.tex"],
    projectFolders: options.projectFolders,
    projectTexts: options.projectTexts,
    extraLabels: options.extraLabels,
    files,
    imageFolder: options.imageFolder,
    now: options.now ?? NOW,
  };
  return planImageInsert(input);
}

function applySnippet(doc: string, from: number, template: string) {
  let state = EditorState.create({ doc, selection: { anchor: from } });
  const editor = {
    get state() {
      return state;
    },
    dispatch(tr: { state: EditorState }) {
      state = tr.state;
    },
  };
  snippet(template)(editor, null, from, from);
  return {
    get state() {
      return state;
    },
    next: () => nextSnippetField(editor),
    prev: () => prevSnippetField(editor),
  };
}

describe("insert image into .tex", () => {
  test("inserts a figure snippet on an empty line and bare includegraphics mid-line", () => {
    const emptyLine = planAt("\\section{Intro}\n\n|\n\\end{document}", [PASTE_PNG]);
    expect(emptyLine.placement).toBe("figure");
    expect(emptyLine.uploads).toEqual([
      {
        index: 0,
        path: "img/paste-2026-12-17-150409.png",
        label: "fig:1",
        source: "paste",
      },
    ]);
    expect(emptyLine.refusals).toEqual([]);
    expect(emptyLine.snippet).toBe(
      [
        "\\begin{figure}[htbp]",
        "\t\\centering",
        "\t\\includegraphics[width=\\linewidth]{img/paste-2026-12-17-150409.png}",
        "\t\\caption{${1}}",
        "\t\\label{${2:fig:1}}",
        "\\end{figure}${0}",
      ].join("\n"),
    );

    const indentedEmptyLine = planAt("\\begin{document}\n  |\n\\end{document}", [DROP_PNG]);
    expect(indentedEmptyLine.placement).toBe("figure");
    expect(indentedEmptyLine.uploads[0]?.path).toBe("img/plot.png");

    const midLine = planAt("See | for details.", [PASTE_PNG]);
    expect(midLine.placement).toBe("inline");
    expect(midLine.snippet).toBe("\\includegraphics{img/paste-2026-12-17-150409.png}");

    const lineStartWithText = planAt("|Hello world", [DROP_PNG]);
    expect(lineStartWithText.placement).toBe("inline");
    expect(lineStartWithText.snippet).toBe("\\includegraphics{img/plot.png}");

    const selectedWholeLine = planAt("before\n|replace me|\nafter", [DROP_PNG]);
    expect(selectedWholeLine.placement).toBe("figure");

    const selectedPartOfLine = planAt("keep |replace| keep", [DROP_PNG]);
    expect(selectedPartOfLine.placement).toBe("inline");
  });

  test("expands the figure snippet with cursor in caption and Tab moving to label", () => {
    const plan = planAt("  |", [PASTE_PNG]);
    const session = applySnippet("  ", 2, plan.snippet!);

    expect(session.state.doc.toString()).toBe(
      [
        "  \\begin{figure}[htbp]",
        "    \\centering",
        "    \\includegraphics[width=\\linewidth]{img/paste-2026-12-17-150409.png}",
        "    \\caption{}",
        "    \\label{fig:1}",
        "  \\end{figure}",
      ].join("\n"),
    );

    const captionPos = session.state.doc.toString().indexOf("\\caption{}") + "\\caption{".length;
    expect(session.state.selection.main.from).toBe(captionPos);
    expect(session.state.selection.main.to).toBe(captionPos);

    expect(session.next()).toBe(true);
    const { from, to } = session.state.selection.main;
    expect(session.state.sliceDoc(from, to)).toBe("fig:1");

    expect(session.prev()).toBe(true);
    expect(session.state.selection.main.from).toBe(captionPos);

    expect(session.next()).toBe(true);
    expect(session.next()).toBe(true);
    expect(session.state.selection.main.from).toBe(session.state.doc.length);
  });

  test("keeps root-relative paths from nested .tex files and respects custom image folder", () => {
    const nested = planAt("|", [DROP_PNG], {
      filePath: "chapters/intro.tex",
      projectPaths: ["main.tex", "chapters/intro.tex"],
    });
    expect(nested.uploads[0]?.path).toBe("img/plot.png");
    expect(nested.snippet).toContain("\\includegraphics[width=\\linewidth]{img/plot.png}");

    const custom = planAt("|", [DROP_PDF], {
      filePath: "chapters/intro.tex",
      imageFolder: "figures/ch1/",
    });
    expect(custom.uploads[0]?.path).toBe("figures/ch1/diagram.pdf");

    const rootFolder = planAt("|", [DROP_JPG], { imageFolder: "" });
    expect(rootFolder.uploads[0]?.path).toBe("photo.jpg");

    const dotFolder = planAt("|", [DROP_JPG], { imageFolder: "." });
    expect(dotFolder.uploads[0]?.path).toBe("photo.jpg");
  });

  test("names pasted and dropped files and appends -1, -2 on collisions", () => {
    const firstCollision = planAt("|", [DROP_PNG], {
      projectPaths: ["main.tex", "img/plot.png"],
    });
    expect(firstCollision.uploads[0]?.path).toBe("img/plot-1.png");
    expect(firstCollision.uploads[0]?.label).toBe("fig:plot-1");

    const secondCollision = planAt("|", [DROP_PNG], {
      projectPaths: ["main.tex", "img/plot.png", "img/plot-1.png"],
    });
    expect(secondCollision.uploads[0]?.path).toBe("img/plot-2.png");
    expect(secondCollision.uploads[0]?.label).toBe("fig:plot-2");

    const pasteCollision = planAt("|", [PASTE_PNG], {
      projectPaths: ["main.tex", "img/paste-2026-12-17-150409.png"],
    });
    expect(pasteCollision.uploads[0]?.path).toBe("img/paste-2026-12-17-150409-1.png");

    const folderCollision = planAt("|", [DROP_PNG], {
      projectPaths: ["main.tex"],
      projectFolders: ["img/plot.png"],
    });
    expect(folderCollision.uploads[0]?.path).toBe("img/plot-1.png");

    const sanitizedDrop = planAt("|", [
      { name: "My Chart (final).png", type: "image/png", source: "drop" },
    ]);
    expect(sanitizedDrop.uploads[0]?.path).toBe("img/My-Chart-final.png");
    expect(sanitizedDrop.uploads[0]?.label).toBe("fig:My-Chart-final");

    const duplicateInBatch = planAt("|", [DROP_PNG, DROP_PNG]);
    expect(duplicateInBatch.uploads.map((u) => u.path)).toEqual(["img/plot.png", "img/plot-1.png"]);
    expect(duplicateInBatch.uploads.map((u) => u.label)).toEqual(["fig:plot", "fig:plot-1"]);

    const blockedFolder = planAt("|", [DROP_PNG], {
      projectPaths: ["main.tex", "img"],
    });
    expect(blockedFolder.uploads).toEqual([]);
    expect(blockedFolder.refusals).toHaveLength(1);
    expect(blockedFolder.refusals[0]?.reason).toContain('Image folder "img"');
  });

  test("generates unique fig:<n> labels across the project and fig:<name> for dropped files", () => {
    const pasted = planAt(
      "% \\label{fig:2}\n\\label{fig:1}\n|",
      [PASTE_PNG, { name: "", type: "image/jpeg", source: "paste" }],
      {
        projectTexts: ["\\begin{figure}\\label{fig:3}\\end{figure}"],
        extraLabels: ["fig:2"],
      },
    );
    expect(pasted.uploads.map((u) => u.label)).toEqual(["fig:4", "fig:5"]);
    expect(pasted.uploads.map((u) => u.path)).toEqual([
      "img/paste-2026-12-17-150409.png",
      "img/paste-2026-12-17-150409.jpg",
    ]);

    const droppedWithExistingLabel = planAt("\\label{fig:plot}\n|", [DROP_PNG], {
      projectTexts: ["\\label{fig:plot-1}"],
    });
    expect(droppedWithExistingLabel.uploads[0]?.path).toBe("img/plot.png");
    expect(droppedWithExistingLabel.uploads[0]?.label).toBe("fig:plot-2");
  });

  test("accepts PNG, JPEG and PDF, refuses SVG with PDF advice and non-image files", () => {
    const mixed = planAt("|", [
      DROP_PNG,
      { name: "photo.JPEG", type: "", source: "drop" },
      { name: "vector.pdf", type: "", source: "drop" },
      { name: "icon.svg", type: "image/svg+xml", source: "drop" },
      { name: "notes.zip", type: "application/zip", source: "drop" },
      { name: "anim.gif", type: "image/gif", source: "paste" },
      { name: "pic.webp", type: "image/webp", source: "paste" },
    ]);

    expect(mixed.uploads.map((u) => u.path)).toEqual([
      "img/plot.png",
      "img/photo.JPEG",
      "img/vector.pdf",
    ]);
    expect(mixed.refusals).toHaveLength(4);
    expect(mixed.refusals[0]?.name).toBe("icon.svg");
    expect(mixed.refusals[0]?.reason).toMatch(/SVG/i);
    expect(mixed.refusals[0]?.reason).toMatch(/PDF/i);
    expect(formatRefusalMessage(mixed.refusals[0]!)).toBe(`icon.svg: ${mixed.refusals[0]!.reason}`);
    expect(mixed.refusals[1]?.name).toBe("notes.zip");
    expect(mixed.refusals[2]?.name).toBe("anim.gif");
    expect(mixed.refusals[3]?.name).toBe("pic.webp");
  });

  test("prefers MIME type over filename extension when they disagree", () => {
    const pastedJpegNamedPng = planAt("|", [
      { name: "image.png", type: "image/jpeg", source: "paste" },
    ]);
    expect(pastedJpegNamedPng.uploads[0]?.path).toBe("img/paste-2026-12-17-150409.jpg");

    const droppedJpegNamedPng = planAt("|", [
      { name: "photo.png", type: "image/jpeg", source: "drop" },
    ]);
    expect(droppedJpegNamedPng.uploads[0]?.path).toBe("img/photo.jpg");

    const webpNamedJpg = planAt("|", [{ name: "photo.jpg", type: "image/webp", source: "drop" }]);
    expect(webpNamedJpg.uploads).toEqual([]);
    expect(webpNamedJpg.refusals).toHaveLength(1);

    const octetStreamPng = planAt("|", [
      { name: "plot.png", type: "application/octet-stream", source: "drop" },
    ]);
    expect(octetStreamPng.uploads[0]?.path).toBe("img/plot.png");
  });

  test("prefers clipboard text over images except for OS file manager copies", () => {
    expect(
      clipboardPrefersText({
        plainText: "Copied paragraph",
        types: ["text/plain", "text/html", "Files"],
        fileNames: ["image.png"],
      }),
    ).toBe(true);

    expect(
      clipboardPrefersText({
        plainText: "",
        types: ["text/html", "Files"],
        fileNames: ["image.png"],
      }),
    ).toBe(false);

    expect(
      clipboardPrefersText({
        plainText: "plot.png",
        types: ["text/plain", "Files"],
        fileNames: ["plot.png"],
      }),
    ).toBe(false);

    expect(
      clipboardPrefersText({
        plainText: "file:///home/user/my%20plot.png",
        types: ["text/plain", "text/uri-list", "Files"],
        fileNames: ["my plot.png"],
        uriList: "file:///home/user/my%20plot.png",
      }),
    ).toBe(false);

    expect(
      clipboardPrefersText({
        plainText: "See plot.png for details",
        types: ["text/plain", "Files"],
        fileNames: ["plot.png"],
      }),
    ).toBe(true);
  });

  test("ignores non-.tex files and handles empty snippet builds", () => {
    const bib = planAt("|", [PASTE_PNG], { filePath: "refs.bib" });
    expect(bib).toEqual({
      targetType: null,
      placement: null,
      uploads: [],
      refusals: [],
      snippet: null,
    });

    const md = planAt("|", [PASTE_PNG], { filePath: "README.md" });
    expect(md.targetType).toBeNull();
    expect(buildTexSnippet([], "figure")).toBeNull();
  });

  test("maps pending insertion anchors through concurrent edits", () => {
    let state = EditorState.create({
      doc: "\\section{One}\n\n\\section{Two}",
      extensions: [pendingImageAnchors],
    });
    const emptyLinePos = "\\section{One}\n".length;
    state = state.update({
      effects: [
        addPendingImageAnchor.of({ id: 1, from: emptyLinePos, to: emptyLinePos }),
        addPendingImageAnchor.of({ id: 2, from: 0, to: 8 }),
      ],
    }).state;

    state = state.update({ changes: { from: 0, insert: "Header\n" } }).state;
    expect(state.field(pendingImageAnchors).get(1)).toEqual({
      from: emptyLinePos + 7,
      to: emptyLinePos + 7,
    });
    expect(state.field(pendingImageAnchors).get(2)).toEqual({ from: 7, to: 15 });

    state = state.update({ changes: { from: emptyLinePos + 7, insert: "Peer\n" } }).state;
    expect(state.field(pendingImageAnchors).get(1)).toEqual({
      from: emptyLinePos + 12,
      to: emptyLinePos + 12,
    });

    state = state.update({ changes: { from: state.doc.length, insert: "\nTail" } }).state;
    expect(state.field(pendingImageAnchors).get(1)).toEqual({
      from: emptyLinePos + 12,
      to: emptyLinePos + 12,
    });

    state = state.update({ effects: removePendingImageAnchor.of(1) }).state;
    expect(state.field(pendingImageAnchors).has(1)).toBe(false);
    expect(state.field(pendingImageAnchors).has(2)).toBe(true);
  });
});
