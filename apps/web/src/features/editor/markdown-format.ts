import { EditorSelection, type EditorState, type TransactionSpec } from "@codemirror/state";
import type { Command } from "@codemirror/view";

type Weight = 1 | 2;

const MARKER_CHARS = ["*", "_"];

function trailingRun(text: string, char: string) {
  let count = 0;
  while (count < text.length && text[text.length - 1 - count] === char) count++;
  return count;
}

function leadingRun(text: string, char: string) {
  let count = 0;
  while (count < text.length && text[count] === char) count++;
  return count;
}

function hasWeight(run: number, weight: Weight) {
  return weight === 2 ? run >= 2 : run % 2 === 1;
}

export function toggleEmphasis(state: EditorState, weight: Weight) {
  return state.changeByRange((range) => {
    const { from, to } = range;
    const text = state.sliceDoc(from, to);
    const before = state.sliceDoc(state.doc.lineAt(from).from, from);
    const after = state.sliceDoc(to, state.doc.lineAt(to).to);
    const forward = range.anchor <= range.head;
    for (const char of MARKER_CHARS) {
      const outer = Math.min(trailingRun(before, char), leadingRun(after, char));
      if (hasWeight(outer, weight)) {
        return {
          changes: [
            { from: from - weight, to: from },
            { from: to, to: to + weight },
          ],
          range: EditorSelection.range(range.anchor - weight, range.head - weight),
        };
      }
      const inner = Math.min(leadingRun(text, char), trailingRun(text, char));
      if (text.length > 2 * inner && hasWeight(inner, weight)) {
        const end = to - 2 * weight;
        return {
          changes: [
            { from, to: from + weight },
            { from: to - weight, to },
          ],
          range: forward ? EditorSelection.range(from, end) : EditorSelection.range(end, from),
        };
      }
    }
    const marker = "*".repeat(weight);
    return {
      changes: [
        { from, insert: marker },
        { from: to, insert: marker },
      ],
      range: EditorSelection.range(range.anchor + weight, range.head + weight),
    };
  });
}

export function wrapInLink(state: EditorState) {
  return state.changeByRange((range) => {
    const insert = `[${state.sliceDoc(range.from, range.to)}]()`;
    const cursor = range.empty ? range.from + 1 : range.from + insert.length - 1;
    return {
      changes: { from: range.from, to: range.to, insert },
      range: EditorSelection.cursor(cursor),
    };
  });
}

function formatting(edit: (state: EditorState) => TransactionSpec): Command {
  return (view) => {
    if (view.state.readOnly) return false;
    view.dispatch(
      view.state.update(edit(view.state), { scrollIntoView: true, userEvent: "input" }),
    );
    return true;
  };
}

export const toggleBold = formatting((state) => toggleEmphasis(state, 2));
export const toggleItalic = formatting((state) => toggleEmphasis(state, 1));
export const insertLink = formatting(wrapInLink);
