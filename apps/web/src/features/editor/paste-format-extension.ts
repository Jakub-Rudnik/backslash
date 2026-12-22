import {
  EditorSelection,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type SelectionRange,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { toast } from "sonner";
import {
  convertHtmlToTarget,
  pasteTargetType,
  shouldAutoFormatPaste,
  type PasteTargetType,
} from "./paste-format";

const PASTE_FORMATTED_TOAST_ID = "paste-formatted";
const PLAIN_PASTE_WINDOW_MS = 300;
const PLAIN_PASTE_FALLBACK_MS = 80;

export interface PasteFormatHost {
  getFilePath: () => string;
  onTexInserted?: (insertedText: string) => void;
}

export interface TrackedPasteRange {
  from: number;
  to: number;
}

export interface TrackedFormattedPaste {
  id: number;
  ranges: TrackedPasteRange[];
  inserted: string;
  plainText: string;
}

export interface ClipboardContent {
  html: string;
  plainText: string;
}

export interface FormattedPasteOptions {
  converted: string;
  plainText: string;
  target: PasteTargetType;
  showUndoToast: boolean;
  onTexInserted?: (insertedText: string) => void;
}

export const setFormattedPaste = StateEffect.define<TrackedFormattedPaste | null>();

export const lastFormattedPaste = StateField.define<TrackedFormattedPaste | null>({
  create: () => null,
  update(value, tr) {
    let next = value;
    if (next && tr.docChanged) {
      const mapped: TrackedPasteRange[] = [];
      let valid = next.ranges.length > 0;
      for (const range of next.ranges) {
        const from = tr.changes.mapPos(range.from, 1);
        const to = tr.changes.mapPos(range.to, -1);
        if (to > from && tr.newDoc.sliceString(from, to) === next.inserted) {
          mapped.push({ from, to });
        } else {
          valid = false;
          break;
        }
      }
      next = valid ? { ...next, ranges: mapped } : null;
    }
    for (const effect of tr.effects) {
      if (effect.is(setFormattedPaste)) next = effect.value;
    }
    return next;
  },
});

let nextPasteId = 0;

export function revertFormattedPasteSpec(
  state: EditorState,
  pasteId: number,
): TransactionSpec | null {
  if (state.readOnly) return null;
  const tracked = state.field(lastFormattedPaste, false);
  if (!tracked || tracked.id !== pasteId || tracked.ranges.length === 0) return null;
  for (const range of tracked.ranges) {
    if (state.sliceDoc(range.from, range.to) !== tracked.inserted) return null;
  }
  const plainDocLen = state.toText(tracked.plainText).length;
  const changes: Array<{ from: number; to: number; insert: string }> = [];
  const cursors: SelectionRange[] = [];
  let delta = 0;
  for (const range of tracked.ranges) {
    changes.push({ from: range.from, to: range.to, insert: tracked.plainText });
    const start = range.from + delta;
    cursors.push(EditorSelection.cursor(start + plainDocLen));
    delta += plainDocLen - (range.to - range.from);
  }
  const mainIndex = Math.min(state.selection.mainIndex, cursors.length - 1);
  return {
    changes,
    selection: EditorSelection.create(cursors, mainIndex),
    effects: setFormattedPaste.of(null),
    scrollIntoView: true,
    userEvent: "input.paste",
  };
}

export function buildFormattedPasteSpec(
  state: EditorState,
  converted: string,
  plainText: string,
  pasteId: number,
  track: boolean,
): TransactionSpec {
  const insertedText = state.toText(converted);
  const insertedDocLen = insertedText.length;
  const normalizedInserted = insertedText.toString();
  const changes: Array<{ from: number; to: number; insert: string }> = [];
  const cursors: SelectionRange[] = [];
  const trackedRanges: TrackedPasteRange[] = [];
  let delta = 0;

  for (const range of state.selection.ranges) {
    changes.push({ from: range.from, to: range.to, insert: converted });
    const start = range.from + delta;
    const end = start + insertedDocLen;
    trackedRanges.push({ from: start, to: end });
    cursors.push(EditorSelection.cursor(end));
    delta += insertedDocLen - (range.to - range.from);
  }

  return {
    changes,
    selection: EditorSelection.create(cursors, state.selection.mainIndex),
    effects: setFormattedPaste.of(
      track
        ? {
            id: pasteId,
            ranges: trackedRanges,
            inserted: normalizedInserted,
            plainText,
          }
        : null,
    ),
    scrollIntoView: true,
    userEvent: "input.paste",
  };
}

export function applyFormattedPaste(view: EditorView, options: FormattedPasteOptions) {
  const pasteId = ++nextPasteId;
  const track = options.showUndoToast && options.plainText !== "";

  view.dispatch(
    buildFormattedPasteSpec(view.state, options.converted, options.plainText, pasteId, track),
  );

  if (options.target === "tex") options.onTexInserted?.(options.converted);

  if (track) {
    toast("Pasted with formatting", {
      id: PASTE_FORMATTED_TOAST_ID,
      duration: 6000,
      action: {
        label: "Paste as plain text",
        onClick: () => {
          if (!view.dom.isConnected) return;
          const spec = revertFormattedPasteSpec(view.state, pasteId);
          if (!spec) return;
          view.dispatch(spec);
          view.focus();
        },
      },
    });
  }
}

export async function readClipboardContent(wantHtml: boolean): Promise<ClipboardContent> {
  if (!wantHtml) {
    const plainText = await navigator.clipboard.readText();
    return { html: "", plainText };
  }

  if (typeof navigator.clipboard?.read === "function") {
    try {
      const items = await navigator.clipboard.read();
      let html = "";
      let plainText = "";
      for (const item of items) {
        if (!html && item.types.includes("text/html")) {
          html = await (await item.getType("text/html")).text();
        }
        if (!plainText && item.types.includes("text/plain")) {
          plainText = await (await item.getType("text/plain")).text();
        }
      }
      if (html || plainText) return { html, plainText };
    } catch {
      const plainText = await navigator.clipboard.readText();
      return { html: "", plainText };
    }
  }

  const plainText = await navigator.clipboard.readText();
  return { html: "", plainText };
}

function isPlainPasteShortcut(event: KeyboardEvent): boolean {
  const mod = event.ctrlKey || event.metaKey;
  if (!mod || !event.shiftKey) return false;
  if (event.altKey && !event.metaKey) return false;
  return event.code === "KeyV" || event.key.toLowerCase() === "v";
}

function isModifierKey(key: string): boolean {
  return key === "Control" || key === "Meta" || key === "Shift" || key === "Alt";
}

export function pasteFormatExtension(getHost: () => PasteFormatHost | null): Extension {
  let plainPasteUntil = 0;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let fallbackRequestId = 0;
  let destroyed = false;

  function clearFallback() {
    fallbackRequestId++;
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
  }

  function resetPlainPaste() {
    clearFallback();
    plainPasteUntil = 0;
  }

  const lifecycle = ViewPlugin.fromClass(
    class {
      update(update: { docChanged: boolean; selectionSet: boolean }) {
        if (update.docChanged || update.selectionSet) resetPlainPaste();
      }

      destroy() {
        destroyed = true;
        resetPlainPaste();
      }
    },
  );

  return [
    lastFormattedPaste,
    lifecycle,
    EditorView.domEventHandlers({
      keydown(event, view) {
        if (isPlainPasteShortcut(event)) {
          if (view.state.readOnly) return false;
          plainPasteUntil = Date.now() + PLAIN_PASTE_WINDOW_MS;
          clearFallback();
          if (!event.repeat && !(event.metaKey && event.altKey)) {
            const requestId = fallbackRequestId;
            fallbackTimer = setTimeout(() => {
              fallbackTimer = null;
              plainPasteUntil = 0;
              if (
                destroyed ||
                requestId !== fallbackRequestId ||
                !view.hasFocus ||
                view.state.readOnly
              ) {
                return;
              }
              if (typeof navigator.clipboard?.readText !== "function") return;
              void navigator.clipboard
                .readText()
                .then((text) => {
                  if (
                    destroyed ||
                    requestId !== fallbackRequestId ||
                    !view.hasFocus ||
                    view.state.readOnly ||
                    !text
                  ) {
                    return;
                  }
                  view.dispatch(view.state.replaceSelection(text), {
                    userEvent: "input.paste",
                    scrollIntoView: true,
                  });
                })
                .catch(() => {});
            }, PLAIN_PASTE_FALLBACK_MS);
          }
          return false;
        }
        if (!isModifierKey(event.key)) clearFallback();
        return false;
      },
      blur() {
        resetPlainPaste();
        return false;
      },
      paste(event, view) {
        clearFallback();
        if (Date.now() <= plainPasteUntil) {
          plainPasteUntil = 0;
          return false;
        }
        if (event.defaultPrevented || view.state.readOnly) return false;
        const data = event.clipboardData;
        if (!data) return false;
        const host = getHost();
        if (!host) return false;
        const target = pasteTargetType(host.getFilePath());
        if (!target) return false;
        const html = data.getData("text/html");
        if (!html) return false;
        const plainText = data.getData("text/plain");
        if (!shouldAutoFormatPaste(html, plainText, target)) return false;
        const converted = convertHtmlToTarget(html, target);
        if (!converted || converted === plainText) return false;
        event.preventDefault();
        applyFormattedPaste(view, {
          converted,
          plainText,
          target,
          showUndoToast: true,
          onTexInserted: host.onTexInserted,
        });
        return true;
      },
    }),
  ];
}
