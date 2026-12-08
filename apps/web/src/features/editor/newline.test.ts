import { EditorSelection, EditorState } from "@codemirror/state";
import { latex } from "codemirror-lang-latex";
import { describe, expect, test } from "vite-plus/test";
import { newline } from "./newline";

/** `|` marks the cursor, in the input and in the result. */
function enter(doc: string) {
  const cursor = doc.indexOf("|");
  const state = EditorState.create({
    doc: doc.replace("|", ""),
    selection: EditorSelection.cursor(cursor),
    extensions: [latex()],
  });
  const next = state.update(newline(state)).state;
  const head = next.selection.main.head;
  return next.sliceDoc(0, head) + "|" + next.sliceDoc(head);
}

describe("newline", () => {
  test("keeps the current line's indentation, ignoring the grammar", () => {
    expect(enter("\\section{Intro}\nSome text|")).toBe("\\section{Intro}\nSome text\n|");
    expect(enter("\\begin{document}\nfoo|\n\\end{document}")).toBe(
      "\\begin{document}\nfoo\n|\n\\end{document}",
    );
    expect(enter("  \\item one|")).toBe("  \\item one\n  |");
  });

  test("indents one level after \\begin, except document", () => {
    expect(enter("  \\begin{itemize}|")).toBe("  \\begin{itemize}\n    |");
    expect(enter("\\begin{figure}[htbp]|")).toBe("\\begin{figure}[htbp]\n  |");
    expect(enter("\\begin{tabular}{cc}|")).toBe("\\begin{tabular}{cc}\n  |");
    expect(enter("\\begin{document}|")).toBe("\\begin{document}\n|");
  });

  test("moves a directly following \\end to its own line", () => {
    expect(enter("\\begin{center}|\\end{center}")).toBe("\\begin{center}\n  |\n\\end{center}");
  });
});
