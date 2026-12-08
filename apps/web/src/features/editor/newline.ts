import { indentUnit } from "@codemirror/language";
import { EditorSelection, type EditorState } from "@codemirror/state";
import type { Command } from "@codemirror/view";

const BEGIN_AT_END = /\\begin\{([^}]+)\}(?:\[[^\]]*\]|\{[^}]*\})*[ \t]*$/;
const END_AT_START = /^\\end\{/;

/**
 * Enter keeps the indentation of the current line instead of the one the LaTeX grammar
 * suggests. It adds one level only right after `\begin{…}` (not `document`), and moves
 * an `\end{…}` that directly follows the cursor to its own line.
 */
export function newline(state: EditorState) {
  const unit = state.facet(indentUnit);
  return state.changeByRange((range) => {
    const line = state.doc.lineAt(range.from);
    const before = line.text.slice(0, range.from - line.from);
    const after = state.sliceDoc(range.to, state.doc.lineAt(range.to).to);
    const indent = before.slice(0, before.length - before.trimStart().length);
    const begin = BEGIN_AT_END.exec(before);
    const inner = begin && begin[1] !== "document" ? `\n${indent}${unit}` : `\n${indent}`;
    const insert = begin && END_AT_START.test(after) ? `${inner}\n${indent}` : inner;
    return {
      changes: { from: range.from, to: range.to, insert },
      range: EditorSelection.cursor(range.from + inner.length),
    };
  });
}

export const insertNewline: Command = (view) => {
  if (view.state.readOnly) return false;
  view.dispatch(
    view.state.update(newline(view.state), { scrollIntoView: true, userEvent: "input" }),
  );
  return true;
};
