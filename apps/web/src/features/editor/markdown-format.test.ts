import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import { describe, expect, test } from "vite-plus/test";
import { toggleEmphasis, wrapInLink } from "./markdown-format";

function stateOf(doc: string) {
  const cursor = doc.indexOf("|");
  if (cursor >= 0) {
    return EditorState.create({
      doc: doc.replace("|", ""),
      selection: EditorSelection.cursor(cursor),
    });
  }
  const from = doc.indexOf("«");
  const to = doc.indexOf("»") - 1;
  return EditorState.create({
    doc: doc.replace("«", "").replace("»", ""),
    selection: EditorSelection.range(from, to),
  });
}

function apply(doc: string, edit: (state: EditorState) => TransactionSpec) {
  const next = stateOf(doc).update(edit(stateOf(doc))).state;
  const { from, to, empty } = next.selection.main;
  if (empty) return next.sliceDoc(0, from) + "|" + next.sliceDoc(from);
  return next.sliceDoc(0, from) + "«" + next.sliceDoc(from, to) + "»" + next.sliceDoc(to);
}

const bold = (doc: string) => apply(doc, (state) => toggleEmphasis(state, 2));
const italic = (doc: string) => apply(doc, (state) => toggleEmphasis(state, 1));
const link = (doc: string) => apply(doc, wrapInLink);

describe("toggleEmphasis", () => {
  test("wraps the selection and unwraps it again", () => {
    expect(bold("a «word» b")).toBe("a **«word»** b");
    expect(bold("a **«word»** b")).toBe("a «word» b");
    expect(italic("a «word» b")).toBe("a *«word»* b");
    expect(italic("a *«word»* b")).toBe("a «word» b");
    expect(italic("a _«word»_ b")).toBe("a «word» b");
  });

  test("unwraps a selection that includes the markers", () => {
    expect(bold("a «**word**» b")).toBe("a «word» b");
    expect(italic("a «_word_» b")).toBe("a «word» b");
  });

  test("tells bold and italic apart", () => {
    expect(italic("**«word»**")).toBe("***«word»***");
    expect(italic("***«word»***")).toBe("**«word»**");
    expect(bold("***«word»***")).toBe("*«word»*");
    expect(bold("*«word»*")).toBe("***«word»***");
  });

  test("inserts markers around the cursor and removes empty ones", () => {
    expect(bold("a |b")).toBe("a **|**b");
    expect(bold("a **|**b")).toBe("a |b");
    expect(italic("a |b")).toBe("a *|*b");
    expect(italic("a *|*b")).toBe("a |b");
  });
});

describe("wrapInLink", () => {
  test("puts the selection in the text and the cursor in the target", () => {
    expect(link("see «the docs» here")).toBe("see [the docs](|) here");
  });

  test("puts the cursor in the text when nothing is selected", () => {
    expect(link("see | here")).toBe("see [|]() here");
  });
});
