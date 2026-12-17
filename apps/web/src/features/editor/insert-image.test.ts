import { nextSnippetField, prevSnippetField, snippet } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { describe, expect, test } from "vite-plus/test";
import {
  buildMarkdownSnippet,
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

function parseMarked(marked: string) {
  const first = marked.indexOf("|");
  const second = marked.indexOf("|", first + 1);
  const hasSelection = second !== -1;
  const text = hasSelection
    ? marked.slice(0, first) + marked.slice(first + 1, second) + marked.slice(second + 1)
    : marked.slice(0, first) + marked.slice(first + 1);
  return { text, from: first, to: hasSelection ? second - 1 : first };
}

function planAt(marked: string, files: readonly IncomingImage[], options: PlanOptions = {}) {
  const { text, from, to } = parseMarked(marked);
  const input: ImageInsertInput = {
    text,
    from,
    to,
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

function applySnippet(doc: string, from: number, template: string, to = from) {
  let state = EditorState.create({
    doc,
    selection: { anchor: from, head: to },
    extensions: EditorState.allowMultipleSelections.of(true),
  });
  const editor = {
    get state() {
      return state;
    },
    dispatch(tr: { state: EditorState }) {
      state = tr.state;
    },
  };
  snippet(template)(editor, null, from, to);
  return {
    get state() {
      return state;
    },
    selected: () => state.sliceDoc(state.selection.main.from, state.selection.main.to),
    selections: () => state.selection.ranges.map((range) => state.sliceDoc(range.from, range.to)),
    next: () => nextSnippetField(editor),
    prev: () => prevSnippetField(editor),
  };
}

function insertAt(marked: string, files: readonly IncomingImage[], options: PlanOptions = {}) {
  const plan = planAt(marked, files, options);
  const { text } = parseMarked(marked);
  return { plan, session: applySnippet(text, plan.from, plan.snippet!, plan.to) };
}

describe("insert image into .tex", () => {
  test("inserts a figure snippet on an empty line and bare includegraphics mid-line", () => {
    const emptyLine = planAt("\\section{Intro}\n\n|\n\\end{document}", [PASTE_PNG]);
    expect(emptyLine.tex?.placement).toBe("figure");
    expect(emptyLine.uploads).toEqual([
      {
        index: 0,
        path: "img/paste-2026-12-17-150409.png",
        label: "fig:1",
        alt: "",
        source: "paste",
        convertToPng: false,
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
    expect(indentedEmptyLine.tex?.placement).toBe("figure");
    expect(indentedEmptyLine.uploads[0]?.path).toBe("img/plot.png");

    const midLine = planAt("See | for details.", [PASTE_PNG]);
    expect(midLine.tex?.placement).toBe("inline");
    expect(midLine.snippet).toBe("\\includegraphics{img/paste-2026-12-17-150409.png}");

    const lineStartWithText = planAt("|Hello world", [DROP_PNG]);
    expect(lineStartWithText.tex?.placement).toBe("inline");
    expect(lineStartWithText.snippet).toBe("\\includegraphics{img/plot.png}");

    const selectedWholeLine = planAt("before\n|replace me|\nafter", [DROP_PNG]);
    expect(selectedWholeLine.tex?.placement).toBe("figure");

    const selectedPartOfLine = planAt("keep |replace| keep", [DROP_PNG]);
    expect(selectedPartOfLine.tex?.placement).toBe("inline");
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

  test("accepts PNG, JPEG and PDF as-is, converts WebP and GIF to PNG, refuses SVG and non-images", () => {
    const mixed = planAt("|", [
      DROP_PNG,
      { name: "photo.JPEG", type: "", source: "drop" },
      { name: "vector.pdf", type: "", source: "drop" },
      { name: "anim.gif", type: "image/gif", source: "drop" },
      { name: "pic.webp", type: "image/webp", source: "paste" },
      { name: "clip.webp", type: "", source: "drop" },
      { name: "icon.svg", type: "image/svg+xml", source: "drop" },
      { name: "notes.zip", type: "application/zip", source: "drop" },
      { name: "raw.bmp", type: "image/bmp", source: "drop" },
      { name: "next.avif", type: "image/avif", source: "drop" },
    ]);

    expect(mixed.uploads).toEqual([
      {
        index: 0,
        path: "img/plot.png",
        label: "fig:plot",
        alt: "",
        source: "drop",
        convertToPng: false,
      },
      {
        index: 1,
        path: "img/photo.JPEG",
        label: "fig:photo",
        alt: "",
        source: "drop",
        convertToPng: false,
      },
      {
        index: 2,
        path: "img/vector.pdf",
        label: "fig:vector",
        alt: "",
        source: "drop",
        convertToPng: false,
      },
      {
        index: 3,
        path: "img/anim.png",
        label: "fig:anim",
        alt: "",
        source: "drop",
        convertToPng: true,
      },
      {
        index: 4,
        path: "img/paste-2026-12-17-150409.png",
        label: "fig:1",
        alt: "",
        source: "paste",
        convertToPng: true,
      },
      {
        index: 5,
        path: "img/clip.png",
        label: "fig:clip",
        alt: "",
        source: "drop",
        convertToPng: true,
      },
    ]);
    expect(mixed.refusals).toHaveLength(4);
    expect(mixed.refusals[0]?.name).toBe("icon.svg");
    expect(mixed.refusals[0]?.reason).toMatch(/SVG/i);
    expect(mixed.refusals[0]?.reason).toMatch(/PDF/i);
    expect(formatRefusalMessage(mixed.refusals[0]!)).toBe(`icon.svg: ${mixed.refusals[0]!.reason}`);
    expect(mixed.refusals[1]?.name).toBe("notes.zip");
    expect(mixed.refusals[2]?.name).toBe("raw.bmp");
    expect(mixed.refusals[3]?.name).toBe("next.avif");

    const webpCollision = planAt("|", [{ name: "anim.webp", type: "image/webp", source: "drop" }], {
      projectPaths: ["main.tex", "img/anim.png"],
    });
    expect(webpCollision.uploads[0]).toEqual({
      index: 0,
      path: "img/anim-1.png",
      label: "fig:anim-1",
      alt: "",
      source: "drop",
      convertToPng: true,
    });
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
    expect(webpNamedJpg.uploads).toEqual([
      {
        index: 0,
        path: "img/photo.png",
        label: "fig:photo",
        alt: "",
        source: "drop",
        convertToPng: true,
      },
    ]);
    expect(webpNamedJpg.refusals).toEqual([]);

    const bmpNamedJpg = planAt("|", [{ name: "photo.jpg", type: "image/bmp", source: "drop" }]);
    expect(bmpNamedJpg.uploads).toEqual([]);
    expect(bmpNamedJpg.refusals).toHaveLength(1);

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

  test("ignores non-.tex and non-.md files and handles empty snippet builds", () => {
    const bib = planAt("|", [PASTE_PNG], { filePath: "refs.bib" });
    expect(bib).toEqual({
      targetType: null,
      from: 0,
      to: 0,
      tex: null,
      uploads: [],
      refusals: [],
      snippet: null,
    });

    expect(
      buildTexSnippet([], {
        placement: "figure",
        figureLabel: "",
        lineBreakBefore: false,
        lineBreakAfter: false,
        indent: false,
      }),
    ).toBeNull();
    expect(buildMarkdownSnippet([], "README.md")).toBeNull();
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

const PASTED = "img/paste-2026-12-17-150409.png";

function dropped(...stems: string[]): IncomingImage[] {
  return stems.map((stem) => ({ name: `${stem}.png`, type: "image/png", source: "drop" }));
}

function subfigureLayout(doc: string): string[] {
  return doc
    .split("\n")
    .map((line) => line.trim())
    .flatMap((line) => {
      const width = /^\\begin\{subfigure\}\[b\]\{(.*)\}$/.exec(line);
      if (width) return [width[1]!];
      return line === "\\hfill" || line === "\\par\\medskip" ? [line] : [];
    });
}

describe("insert image into a figure in .tex", () => {
  test("pastes a subfigure inside a figure with the cursor in its caption, then label and width", () => {
    const before = [
      "\\begin{figure}[htbp]",
      "  \\centering",
      "  \\includegraphics[width=0.48\\linewidth]{img/a.png}",
      "  ",
    ].join("\n");
    const after = ["", "  \\caption{Both}", "  \\label{fig:1}", "\\end{figure}"].join("\n");
    const { plan, session } = insertAt(`${before}|${after}`, [PASTE_PNG]);

    expect(plan.tex).toEqual({
      placement: "subfigure",
      figureLabel: "",
      lineBreakBefore: false,
      lineBreakAfter: false,
      indent: false,
    });
    expect(plan.uploads.map((u) => u.label)).toEqual(["fig:2"]);
    expect(session.state.doc.toString()).toBe(
      [
        before + "\\begin{subfigure}[b]{0.48\\linewidth}",
        "    \\centering",
        `    \\includegraphics[width=\\linewidth]{${PASTED}}`,
        "    \\caption{}",
        "    \\label{fig:2}",
        "  \\end{subfigure}",
      ].join("\n") + after,
    );

    const captionPos = session.state.doc.toString().indexOf("\\caption{}") + "\\caption{".length;
    expect(session.state.selection.main.from).toBe(captionPos);
    expect(session.state.selection.main.empty).toBe(true);
    expect(session.next()).toBe(true);
    expect(session.selected()).toBe("fig:2");
    expect(session.next()).toBe(true);
    expect(session.selected()).toBe("0.48\\linewidth");
    expect(session.next()).toBe(true);
    expect(session.state.selection.main.from).toBe(
      session.state.doc.toString().indexOf("\\end{subfigure}") + "\\end{subfigure}".length,
    );
  });

  test("lays several images on an empty line out as one figure of subfigures, three to a row", () => {
    const doc = "\\begin{document}\n|\n\\end{document}";

    const one = planAt(doc, dropped("a"));
    expect(one.tex?.placement).toBe("figure");
    expect(one.tex?.figureLabel).toBe("");
    expect(one.snippet).not.toContain("subfigure");

    const { plan: two, session } = insertAt(doc, dropped("a", "b"));
    expect(two.tex?.placement).toBe("figure");
    expect(two.tex?.figureLabel).toBe("fig:1");
    expect(session.state.doc.toString()).toBe(
      [
        "\\begin{document}",
        "\\begin{figure}[htbp]",
        "  \\centering",
        "  \\begin{subfigure}[b]{0.45\\linewidth}",
        "    \\centering",
        "    \\includegraphics[width=\\linewidth]{img/a.png}",
        "    \\caption{}",
        "    \\label{fig:a}",
        "  \\end{subfigure}",
        "  \\hfill",
        "  \\begin{subfigure}[b]{0.45\\linewidth}",
        "    \\centering",
        "    \\includegraphics[width=\\linewidth]{img/b.png}",
        "    \\caption{}",
        "    \\label{fig:b}",
        "  \\end{subfigure}",
        "  \\caption{}",
        "  \\label{fig:1}",
        "\\end{figure}",
        "\\end{document}",
      ].join("\n"),
    );
    const visited = [session.selected()];
    while (session.next()) visited.push(session.selections().join(" | "));
    expect(visited).toEqual([
      "",
      "fig:a",
      "",
      "fig:b",
      "",
      "fig:1",
      "0.45\\linewidth | 0.45\\linewidth",
      "",
    ]);

    const layouts = [3, 4, 5].map((n) => {
      const { session: expanded } = insertAt(doc, dropped("a", "b", "c", "d", "e").slice(0, n));
      return subfigureLayout(expanded.state.doc.toString());
    });
    const third = "0.3\\linewidth";
    expect(layouts).toEqual([
      [third, "\\hfill", third, "\\hfill", third],
      [third, "\\hfill", third, "\\hfill", third, "\\par\\medskip", third],
      [third, "\\hfill", third, "\\hfill", third, "\\par\\medskip", third, "\\hfill", third],
    ]);

    const pasted = planAt(doc, [PASTE_PNG, PASTE_PNG], { projectTexts: ["\\label{fig:2}"] });
    expect(pasted.uploads.map((u) => u.label)).toEqual(["fig:1", "fig:3"]);
    expect(pasted.tex?.figureLabel).toBe("fig:4");
  });

  test("adds several subfigures inside a figure without touching its content", () => {
    const before = [
      "\\begin{figure*}[t]",
      "  \\centering",
      "  \\begin{subfigure}[b]{0.48\\linewidth}",
      "    \\includegraphics[width=\\linewidth]{img/old.png}",
      "  \\end{subfigure}",
      "  ",
    ].join("\n");
    const after = "\n\\end{figure*}";
    const { plan, session } = insertAt(`${before}|${after}`, dropped("a", "b"));

    expect(plan.tex?.placement).toBe("subfigure");
    expect(plan.tex?.figureLabel).toBe("");
    const doc = session.state.doc.toString();
    expect(doc.startsWith(before)).toBe(true);
    expect(doc.endsWith(after)).toBe(true);
    expect(doc.slice(before.length, doc.length - after.length).split("\n")).toEqual([
      "\\begin{subfigure}[b]{0.45\\linewidth}",
      "    \\centering",
      "    \\includegraphics[width=\\linewidth]{img/a.png}",
      "    \\caption{}",
      "    \\label{fig:a}",
      "  \\end{subfigure}",
      "  \\hfill",
      "  \\begin{subfigure}[b]{0.45\\linewidth}",
      "    \\centering",
      "    \\includegraphics[width=\\linewidth]{img/b.png}",
      "    \\caption{}",
      "    \\label{fig:b}",
      "  \\end{subfigure}",
    ]);

    const five = insertAt(`${before}|${after}`, dropped("a", "b", "c", "d", "e"));
    expect(subfigureLayout(five.session.state.doc.toString()).slice(1)).toEqual([
      "0.3\\linewidth",
      "\\hfill",
      "0.3\\linewidth",
      "\\hfill",
      "0.3\\linewidth",
      "\\par\\medskip",
      "0.3\\linewidth",
      "\\hfill",
      "0.3\\linewidth",
    ]);
  });

  test("finds the figure around the cursor through nested environments and comments", () => {
    const placement = (marked: string) => planAt(marked, [DROP_PNG]).tex?.placement;

    expect(placement("\\begin{figure}\n\\begin{center}\n|\n\\end{center}\n\\end{figure}")).toBe(
      "subfigure",
    );
    expect(
      placement(
        "\\begin{figure}\n\\begin{subfigure}{0.48\\linewidth}\n\\end{subfigure}\n|\n\\end{figure}",
      ),
    ).toBe("subfigure");
    expect(placement("\\begin{figure}\n|")).toBe("subfigure");
    expect(placement("\\begin{figure}\n|old line|\n\\end{figure}")).toBe("subfigure");
    expect(placement("\\begin{figure}\n\\end{center}\n|\n\\end{figure}")).toBe("subfigure");

    const inSubfigure = planAt(
      "\\begin{figure}\n\\begin{subfigure}{0.48\\linewidth}\n|\n\\end{subfigure}\n\\end{figure}",
      [DROP_PNG],
    );
    expect(inSubfigure.tex?.placement).toBe("inline");
    expect(inSubfigure.snippet).toBe("\\includegraphics{img/plot.png}");
    expect(
      placement("\\begin{figure}\n\\begin{minipage}{0.5\\linewidth}\n|\n\\end{minipage}"),
    ).toBe("inline");
    expect(placement("\\begin{figure}\n\\includegraphics{a.png}|\n\\end{figure}")).toBe("inline");

    expect(placement("\\begin{figure}\n\\end{figure}\n|")).toBe("figure");
    expect(placement("% \\begin{figure}\n|\n")).toBe("figure");
    expect(placement("\\begin{figure}\n% \\end{figure}\n\\end{figure}\n|")).toBe("figure");
    expect(placement("\\begin{table}\n\\end{table}\n|")).toBe("figure");

    expect(placement("Use \\verb!\\begin{figure}! to float.\n|")).toBe("figure");
    expect(placement("Use \\verb*+\\begin{figure}+ here.\n|")).toBe("figure");
    expect(placement("\\begin{verbatim}\n\\begin{figure}\n\\end{verbatim}\n|")).toBe("figure");
    expect(
      placement(
        "\\begin{figure}\n\\begin{lstlisting}\n\\end{figure}\n\\end{lstlisting}\n|\n\\end{figure}",
      ),
    ).toBe("subfigure");
    expect(placement("\\begin{minted}{latex}\n\\begin{figure}\n|")).toBe("figure");
  });

  test("on a \\begin or \\end line of a figure, inserts on a new line before or after it", () => {
    const figure = (first: string, last: string) =>
      [
        "\\begin{document}",
        `  ${first}\\begin{figure}[htbp]${last}`,
        "    \\includegraphics{img/old.png}",
        "  \\end{figure}",
        "\\end{document}",
      ].join("\n");
    const pastedFigure = (indent: string) => [
      `${indent}\\begin{figure}[htbp]`,
      `${indent}  \\centering`,
      `${indent}  \\includegraphics[width=\\linewidth]{${PASTED}}`,
      `${indent}  \\caption{}`,
      `${indent}  \\label{fig:1}`,
      `${indent}\\end{figure}`,
    ];
    const pastedSubfigure = (indent: string) => [
      `${indent}\\begin{subfigure}[b]{0.48\\linewidth}`,
      `${indent}  \\centering`,
      `${indent}  \\includegraphics[width=\\linewidth]{${PASTED}}`,
      `${indent}  \\caption{}`,
      `${indent}  \\label{fig:1}`,
      `${indent}\\end{subfigure}`,
    ];
    const expand = (marked: string) => insertAt(marked, [PASTE_PNG]).session.state.doc.toString();

    const beforeBegin = [
      "\\begin{document}",
      ...pastedFigure("  "),
      "  \\begin{figure}[htbp]",
      "    \\includegraphics{img/old.png}",
      "  \\end{figure}",
      "\\end{document}",
    ].join("\n");
    expect(expand(figure("|", ""))).toBe(beforeBegin);
    expect(expand(figure("", "").replace("  \\begin{figure}", "|  \\begin{figure}"))).toBe(
      beforeBegin,
    );

    const afterBegin = [
      "\\begin{document}",
      "  \\begin{figure}[htbp]",
      ...pastedSubfigure("    "),
      "    \\includegraphics{img/old.png}",
      "  \\end{figure}",
      "\\end{document}",
    ].join("\n");
    expect(expand(figure("", "|"))).toBe(afterBegin);
    expect(expand(figure("", "").replace("{figure}[htbp]", "{fig|ure}[htbp]"))).toBe(afterBegin);

    expect(expand(figure("", "").replace("  \\end{figure}", "  |\\end{figure}"))).toBe(
      [
        "\\begin{document}",
        "  \\begin{figure}[htbp]",
        "    \\includegraphics{img/old.png}",
        ...pastedSubfigure("    "),
        "  \\end{figure}",
        "\\end{document}",
      ].join("\n"),
    );
    expect(
      expand(
        [
          "  \\begin{figure}[htbp]",
          "    \\includegraphics{img/old.png}",
          "",
          "  |\\end{figure}",
        ].join("\n"),
      ),
    ).toBe(
      [
        "  \\begin{figure}[htbp]",
        "    \\includegraphics{img/old.png}",
        ...pastedSubfigure("    "),
        "",
        "  \\end{figure}",
      ].join("\n"),
    );
    expect(expand("\\begin{figure*}\n|\\end{figure*}")).toBe(
      ["\\begin{figure*}", ...pastedSubfigure("  "), "\\end{figure*}"].join("\n"),
    );

    expect(expand(figure("", "").replace("  \\end{figure}", "  \\end{figure} % done|"))).toBe(
      [
        "\\begin{document}",
        "  \\begin{figure}[htbp]",
        "    \\includegraphics{img/old.png}",
        "  \\end{figure} % done",
        ...pastedFigure("  "),
        "\\end{document}",
      ].join("\n"),
    );

    const afterBeginSession = insertAt(figure("", "|"), [PASTE_PNG]).session;
    const captionPos =
      afterBeginSession.state.doc.toString().indexOf("\\caption{}") + "\\caption{".length;
    expect(afterBeginSession.state.selection.main.from).toBe(captionPos);
  });
});

describe("insert image into .md", () => {
  test("computes relative paths across root, sibling, same-folder, nested, and custom image folders", () => {
    const root = planAt("|", [PASTE_PNG], {
      filePath: "README.md",
      projectPaths: ["README.md"],
    });
    expect(root.targetType).toBe("md");
    expect(root.tex).toBeNull();
    expect(root.uploads).toEqual([
      {
        index: 0,
        path: "img/paste-2026-12-17-150409.png",
        label: "",
        alt: "",
        source: "paste",
        convertToPng: false,
      },
    ]);
    expect(root.snippet).toBe("![${1}](img/paste-2026-12-17-150409.png)${0}");

    const sibling = planAt("|", [PASTE_PNG], {
      filePath: "notes/a.md",
      projectPaths: ["notes/a.md"],
    });
    expect(sibling.uploads[0]?.path).toBe("img/paste-2026-12-17-150409.png");
    expect(sibling.snippet).toBe("![${1}](../img/paste-2026-12-17-150409.png)${0}");

    const sameFolder = planAt("|", [DROP_PNG], {
      filePath: "img/notes.md",
      projectPaths: ["img/notes.md"],
    });
    expect(sameFolder.uploads[0]?.path).toBe("img/plot.png");
    expect(sameFolder.snippet).toBe("![${1:plot}](plot.png)${0}");

    const nested = planAt("|", [DROP_PNG], {
      filePath: "a/b/c.md",
      projectPaths: ["a/b/c.md"],
    });
    expect(nested.snippet).toBe("![${1:plot}](../../img/plot.png)${0}");

    const sharedAncestor = planAt("|", [DROP_PNG], {
      filePath: "notes/sub/a.md",
      projectPaths: ["notes/sub/a.md"],
      imageFolder: "notes/img",
    });
    expect(sharedAncestor.uploads[0]?.path).toBe("notes/img/plot.png");
    expect(sharedAncestor.snippet).toBe("![${1:plot}](../img/plot.png)${0}");

    const childImageFolder = planAt("|", [DROP_PNG], {
      filePath: "notes/a.md",
      projectPaths: ["notes/a.md"],
      imageFolder: "notes/assets",
    });
    expect(childImageFolder.snippet).toBe("![${1:plot}](assets/plot.png)${0}");

    const rootImageFolderFromNested = planAt("|", [DROP_PNG], {
      filePath: "notes/a.md",
      projectPaths: ["notes/a.md"],
      imageFolder: "",
    });
    expect(rootImageFolderFromNested.uploads[0]?.path).toBe("plot.png");
    expect(rootImageFolderFromNested.snippet).toBe("![${1:plot}](../plot.png)${0}");

    expect(
      buildMarkdownSnippet([{ path: "img/my chart (1).png", alt: "chart" }], "notes/a.md"),
    ).toBe("![${1:chart}](../img/my%20chart%20%281%29.png)${0}");
  });

  test("expands alt snippet fields for pasted, dropped, and multiple images one per line", () => {
    const pasted = planAt("# Title\n\n|", [PASTE_PNG], {
      filePath: "notes/a.md",
      projectPaths: ["notes/a.md"],
    });
    const pastedSession = applySnippet("# Title\n\n", 9, pasted.snippet!);
    expect(pastedSession.state.doc.toString()).toBe(
      "# Title\n\n![](../img/paste-2026-12-17-150409.png)",
    );
    const altPos = pastedSession.state.doc.toString().indexOf("![") + 2;
    expect(pastedSession.state.selection.main.from).toBe(altPos);
    expect(pastedSession.state.selection.main.to).toBe(altPos);
    expect(pastedSession.next()).toBe(true);
    expect(pastedSession.state.selection.main.from).toBe(pastedSession.state.doc.length);

    const droppedThree = planAt(
      "|",
      [
        DROP_PNG,
        { name: "My Chart (final).jpg", type: "image/jpeg", source: "drop" },
        { name: "diagram [v2] {ok}.svg", type: "image/svg+xml", source: "drop" },
      ],
      {
        filePath: "notes/a.md",
        projectPaths: ["notes/a.md", "img/plot.png"],
      },
    );
    expect(droppedThree.uploads.map((u) => u.path)).toEqual([
      "img/plot-1.png",
      "img/My-Chart-final.jpg",
      "img/diagram-v2-ok.svg",
    ]);
    expect(droppedThree.uploads.map((u) => u.alt)).toEqual([
      "plot",
      "My Chart (final)",
      "diagram v2 ok",
    ]);

    const multiSession = applySnippet("", 0, droppedThree.snippet!);
    expect(multiSession.state.doc.toString()).toBe(
      [
        "![plot](../img/plot-1.png)",
        "![My Chart (final)](../img/My-Chart-final.jpg)",
        "![diagram v2 ok](../img/diagram-v2-ok.svg)",
      ].join("\n"),
    );

    const sel = () => {
      const { from, to } = multiSession.state.selection.main;
      return multiSession.state.sliceDoc(from, to);
    };
    expect(sel()).toBe("plot");
    expect(multiSession.next()).toBe(true);
    expect(sel()).toBe("My Chart (final)");
    expect(multiSession.next()).toBe(true);
    expect(sel()).toBe("diagram v2 ok");
    expect(multiSession.prev()).toBe(true);
    expect(sel()).toBe("My Chart (final)");
    expect(multiSession.next()).toBe(true);
    expect(multiSession.next()).toBe(true);
    expect(multiSession.state.selection.main.from).toBe(multiSession.state.doc.length);
  });

  test("accepts browser-displayable image formats including SVG and refuses non-images and PDFs", () => {
    const mixed = planAt(
      "|",
      [
        DROP_PNG,
        DROP_JPG,
        { name: "anim.gif", type: "image/gif", source: "drop" },
        { name: "pic.webp", type: "image/webp", source: "drop" },
        { name: "logo.svg", type: "image/svg+xml", source: "drop" },
        { name: "photo.avif", type: "image/avif", source: "drop" },
        { name: "bitmap.bmp", type: "image/bmp", source: "drop" },
        { name: "favicon.ico", type: "image/x-icon", source: "drop" },
        { name: "fallback.svg", type: "", source: "drop" },
        DROP_PDF,
        { name: "archive.zip", type: "application/zip", source: "drop" },
        { name: "notes.txt", type: "text/plain", source: "drop" },
        { name: "scan.tiff", type: "image/tiff", source: "drop" },
      ],
      {
        filePath: "README.md",
        projectPaths: ["README.md"],
      },
    );

    expect(mixed.uploads.map((u) => u.path)).toEqual([
      "img/plot.png",
      "img/photo.jpg",
      "img/anim.gif",
      "img/pic.webp",
      "img/logo.svg",
      "img/photo.avif",
      "img/bitmap.bmp",
      "img/favicon.ico",
      "img/fallback.svg",
    ]);
    expect(mixed.uploads.every((u) => !u.convertToPng)).toBe(true);
    expect(mixed.refusals.map((r) => r.name)).toEqual([
      "diagram.pdf",
      "archive.zip",
      "notes.txt",
      "scan.tiff",
    ]);
    expect(mixed.refusals[0]?.reason).toMatch(/\.md/i);
  });
});

function fromTree(...paths: string[]): IncomingImage[] {
  return paths.map((name) => ({ name, type: "", source: "tree" }));
}

describe("drag uploaded file from the file tree", () => {
  test("references the existing path in .tex across figure, inline, subfigure, and multi-file drops", () => {
    const existing = ["main.tex", "img/plot.png", "figures/sub/chart.pdf", "img"];

    const emptyLine = planAt("\\section{Intro}\n\n|\n\\end{document}", fromTree("img/plot.png"), {
      projectPaths: ["main.tex", "img/plot.png"],
    });
    expect(emptyLine.tex?.placement).toBe("figure");
    expect(emptyLine.uploads).toEqual([
      {
        index: 0,
        path: "img/plot.png",
        label: "fig:plot",
        alt: "",
        source: "tree",
        convertToPng: false,
      },
    ]);
    expect(emptyLine.refusals).toEqual([]);
    expect(emptyLine.snippet).toBe(
      [
        "\\begin{figure}[htbp]",
        "\t\\centering",
        "\t\\includegraphics[width=\\linewidth]{img/plot.png}",
        "\t\\caption{${1}}",
        "\t\\label{${2:fig:plot}}",
        "\\end{figure}${0}",
      ].join("\n"),
    );

    const outsideImageFolder = planAt("|", fromTree("figures/sub/chart.pdf"), {
      filePath: "chapters/intro.tex",
      projectPaths: existing,
      imageFolder: "img",
      projectTexts: ["\\label{fig:chart}"],
    });
    expect(outsideImageFolder.uploads[0]).toEqual({
      index: 0,
      path: "figures/sub/chart.pdf",
      label: "fig:chart-1",
      alt: "",
      source: "tree",
      convertToPng: false,
    });
    expect(outsideImageFolder.refusals).toEqual([]);

    const midLine = planAt("See | here.", fromTree("img/plot.png"), {
      projectPaths: ["main.tex", "img/plot.png"],
    });
    expect(midLine.tex?.placement).toBe("inline");
    expect(midLine.snippet).toBe("\\includegraphics{img/plot.png}");

    const inFigure = planAt("\\begin{figure}[htbp]\n  |\n\\end{figure}", fromTree("img/plot.png"), {
      projectPaths: ["main.tex", "img/plot.png"],
    });
    expect(inFigure.tex?.placement).toBe("subfigure");
    expect(inFigure.snippet).toContain("\\includegraphics[width=\\linewidth]{img/plot.png}");

    const multi = planAt("|", fromTree("img/a.png", "figs/b.jpg"), {
      projectPaths: ["main.tex", "img/a.png", "figs/b.jpg"],
    });
    expect(multi.tex?.placement).toBe("figure");
    expect(multi.uploads.map((u) => u.path)).toEqual(["img/a.png", "figs/b.jpg"]);
    expect(multi.uploads.map((u) => u.label)).toEqual(["fig:a", "fig:b"]);
    expect(multi.snippet).toContain("\\includegraphics[width=\\linewidth]{img/a.png}");
    expect(multi.snippet).toContain("\\includegraphics[width=\\linewidth]{figs/b.jpg}");
  });

  test("inserts relative Markdown links with filename alt text without renaming or uploading", () => {
    const nested = planAt("|", fromTree("img/plot.png"), {
      filePath: "notes/a.md",
      projectPaths: ["notes/a.md", "img/plot.png"],
    });
    expect(nested.uploads).toEqual([
      {
        index: 0,
        path: "img/plot.png",
        label: "",
        alt: "plot",
        source: "tree",
        convertToPng: false,
      },
    ]);
    expect(nested.snippet).toBe("![${1:plot}](../img/plot.png)${0}");

    const sameDir = planAt("|", fromTree("img/plot.png"), {
      filePath: "img/notes.md",
      projectPaths: ["img/notes.md", "img/plot.png"],
    });
    expect(sameDir.snippet).toBe("![${1:plot}](plot.png)${0}");

    const multi = planAt("|", fromTree("figures/logo.svg", "img/anim.webp", "img/anim.gif"), {
      filePath: "notes/sub/doc.md",
      projectPaths: ["notes/sub/doc.md", "figures/logo.svg", "img/anim.webp", "img/anim.gif"],
    });
    expect(multi.refusals).toEqual([]);
    expect(multi.snippet).toBe(
      [
        "![${1:logo}](../../figures/logo.svg)",
        "![${2:anim}](../../img/anim.webp)",
        "![${3:anim}](../../img/anim.gif)${0}",
      ].join("\n"),
    );
  });

  test("refuses unsupported formats dragged from the tree, including SVG/WebP/GIF in .tex and text files", () => {
    const texRefused = planAt(
      "|",
      [
        ...fromTree("img/plot.png", "img/icon.svg", "img/anim.webp", "img/anim.gif", "data.zip"),
        { name: "chapters/fake.png", type: "text/plain", source: "tree" },
      ],
      {
        filePath: "main.tex",
        projectPaths: ["main.tex", "img/plot.png"],
      },
    );
    expect(texRefused.uploads.map((u) => u.path)).toEqual(["img/plot.png"]);
    expect(texRefused.refusals.map((r) => r.name)).toEqual([
      "img/icon.svg",
      "img/anim.webp",
      "img/anim.gif",
      "data.zip",
      "chapters/fake.png",
    ]);
    expect(texRefused.refusals[0]?.reason).toMatch(/SVG/i);
    expect(texRefused.refusals[1]?.reason).toMatch(/WebP|GIF/i);
    expect(texRefused.refusals[2]?.reason).toMatch(/WebP|GIF/i);
    expect(formatRefusalMessage(texRefused.refusals[0]!)).toBe(
      `icon.svg: ${texRefused.refusals[0]!.reason}`,
    );

    const mdRefused = planAt(
      "|",
      [
        ...fromTree("img/diagram.pdf", "archive.zip"),
        { name: "notes/logo.svg", type: "text/plain", source: "tree" },
      ],
      {
        filePath: "README.md",
        projectPaths: ["README.md"],
      },
    );
    expect(mdRefused.uploads).toEqual([]);
    expect(mdRefused.snippet).toBeNull();
    expect(mdRefused.refusals.map((r) => r.name)).toEqual([
      "img/diagram.pdf",
      "archive.zip",
      "notes/logo.svg",
    ]);
  });
});
