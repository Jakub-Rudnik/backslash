import { useEffect, useRef } from "react";
import {
  acceptCompletion,
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { lintKeymap } from "@codemirror/lint";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorSelection, EditorState, Prec } from "@codemirror/state";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import { latex, latexLanguage } from "codemirror-lang-latex";
import { yCollab, ySyncAnnotation, yUndoManagerKeymap } from "y-codemirror.next";
import * as Y from "yjs";
import { fileCompletionSource, openInInsertedPathArgument } from "./file-completion";
import { insertNewline } from "./newline";
import type { TabPosition } from "./tabs";
import type { HocuspocusProvider } from "@hocuspocus/provider";

export type Reveal = {
  line: number;
  key: number;
};

type LatexEditorProps = {
  ytext: Y.Text;
  path: string;
  files: readonly string[];
  reveal?: Reveal | null;
  readOnly?: boolean;
  awareness: HocuspocusProvider["awareness"];
  className?: string;
  dark?: boolean;
  lineWrap: boolean;
  onLineWrapChange: (lineWrap: boolean) => void;
  active: boolean;
  focusKey: number;
  position: TabPosition | null;
  onPositionChange: (position: TabPosition) => void;
  onEdit?: () => void;
  /** Called once `reveal` has been applied, so a later remount doesn't jump to it again. */
  onRevealed?: () => void;
};

const fullHeight = EditorView.theme({
  "&": { height: "100%", width: "100%" },
  ".cm-scroller": { overflow: "auto" },
});

const FILE_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>';

const appTheme = EditorView.theme({
  "&": { backgroundColor: "var(--background)", color: "var(--foreground)" },
  // The caret already shows focus; CodeMirror's dotted outline would draw under the tab strip.
  "&.cm-focused": { outline: "none" },
  ".cm-content": { caretColor: "var(--foreground)" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--foreground)" },
  ".cm-gutters": {
    backgroundColor: "var(--background)",
    color: "var(--muted-foreground)",
    borderRight: "1px solid var(--border)",
  },
  ".cm-activeLine, .cm-activeLineGutter": {
    backgroundColor: "color-mix(in oklch, var(--muted) 60%, transparent)",
  },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
    { backgroundColor: "color-mix(in oklch, var(--ring) 35%, transparent)" },
  ".cm-panels": { backgroundColor: "var(--muted)", color: "var(--foreground)" },
  ".cm-completionIcon-file::after": {
    content: "''",
    display: "inline-block",
    width: "0.9em",
    height: "0.9em",
    backgroundColor: "currentColor",
    mask: `url("data:image/svg+xml,${encodeURIComponent(FILE_ICON)}") center / contain no-repeat`,
  },
  ".cm-tooltip": {
    backgroundColor: "var(--popover)",
    color: "var(--popover-foreground)",
    border: "1px solid var(--border)",
  },
});

function themeExtensions(dark: boolean) {
  return dark
    ? [EditorView.theme({}, { dark: true }), syntaxHighlighting(oneDarkHighlightStyle)]
    : [];
}

function lineWrapExtension(on: boolean) {
  return on ? EditorView.lineWrapping : [];
}

const setup = [
  lineNumbers(),
  highlightActiveLineGutter(),
  highlightSpecialChars(),
  foldGutter(),
  drawSelection(),
  dropCursor(),
  EditorState.allowMultipleSelections.of(true),
  indentOnInput(),
  syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  bracketMatching(),
  closeBrackets(),
  autocompletion(),
  Prec.highest(keymap.of([{ key: "Tab", run: acceptCompletion }])),
  rectangularSelection(),
  crosshairCursor(),
  highlightActiveLine(),
  highlightSelectionMatches(),
  keymap.of([
    ...yUndoManagerKeymap,
    ...closeBracketsKeymap,
    { key: "Enter", run: insertNewline },
    ...defaultKeymap,
    ...searchKeymap,
    ...foldKeymap,
    ...completionKeymap,
    ...lintKeymap,
    indentWithTab,
  ]),
];

function positionOf(view: EditorView): TabPosition | null {
  if (view.scrollDOM.clientHeight === 0) return null;
  const { anchor, head } = view.state.selection.main;
  const fromTop = view.scrollDOM.getBoundingClientRect().top - view.documentTop;
  return { anchor, head, top: view.lineBlockAtHeight(Math.max(fromTop, 0)).from };
}

function initialSelection(position: TabPosition | null, length: number) {
  if (!position) return undefined;
  return EditorSelection.single(Math.min(position.anchor, length), Math.min(position.head, length));
}

function ownsCursor(awareness: LatexEditorProps["awareness"], ytext: Y.Text) {
  const cursor: unknown = awareness?.getLocalState()?.cursor;
  if (!ytext.doc || typeof cursor !== "object" || cursor === null || !("anchor" in cursor)) {
    return false;
  }
  const anchor = Y.createAbsolutePositionFromRelativePosition(
    Y.createRelativePositionFromJSON(cursor.anchor),
    ytext.doc,
  );
  return anchor?.type === ytext;
}

const LATEX_EXTENSIONS = /\.(tex|sty|cls|ltx|dtx|bbx|cbx)$/;

type FileList = { paths: readonly string[]; current: string };

function languageFor(files: FileList) {
  if (!LATEX_EXTENSIONS.test(files.current)) return [];
  const source = fileCompletionSource(
    () => files.paths,
    () => files.current,
  );
  return [
    latex({ enableAutocomplete: false }),
    latexLanguage.data.of({ autocomplete: source }),
    openInInsertedPathArgument,
  ];
}

export function LatexEditor({
  ytext,
  path,
  files,
  reveal,
  readOnly = false,
  awareness,
  className,
  dark = false,
  lineWrap,
  onLineWrapChange,
  active,
  focusKey,
  position,
  onPositionChange,
  onEdit,
  onRevealed,
}: LatexEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeCompartment = useRef(new Compartment());
  const darkRef = useRef(dark);
  const languageCompartment = useRef(new Compartment());
  const fileListRef = useRef<FileList>({ paths: files, current: path });
  const readOnlyCompartment = useRef(new Compartment());
  const readOnlyRef = useRef(readOnly);
  const lineWrapCompartment = useRef(new Compartment());
  const lineWrapRef = useRef(lineWrap);
  const onLineWrapChangeRef = useRef(onLineWrapChange);
  const positionRef = useRef(position);
  const onPositionChangeRef = useRef(onPositionChange);
  const onEditRef = useRef(onEdit);
  const onRevealedRef = useRef(onRevealed);
  const focusKeyRef = useRef(focusKey);

  useEffect(() => {
    const undoManager = new Y.UndoManager(ytext);
    const doc = ytext.toJSON();
    const report = () => {
      const next = positionOf(view);
      if (next) onPositionChangeRef.current(next);
    };
    const view = new EditorView({
      parent: containerRef.current!,
      state: EditorState.create({
        doc,
        selection: initialSelection(positionRef.current, doc.length),
        extensions: [
          setup,
          languageCompartment.current.of(languageFor(fileListRef.current)),
          readOnlyCompartment.current.of(EditorState.readOnly.of(readOnlyRef.current)),
          lineWrapCompartment.current.of(lineWrapExtension(lineWrapRef.current)),
          keymap.of([
            {
              key: "Alt-z",
              run: () => {
                onLineWrapChangeRef.current(!lineWrapRef.current);
                return true;
              },
            },
          ]),
          fullHeight,
          appTheme,
          themeCompartment.current.of(themeExtensions(darkRef.current)),
          yCollab(ytext, awareness, { undoManager }),
          EditorView.updateListener.of((update) => {
            if (update.selectionSet) report();
            const ownEdit = update.transactions.some(
              (tr) => tr.docChanged && tr.annotation(ySyncAnnotation) === undefined,
            );
            if (ownEdit) onEditRef.current?.();
          }),
        ],
      }),
    });
    const top = positionRef.current?.top;
    if (top !== undefined) {
      view.dispatch({
        effects: EditorView.scrollIntoView(Math.min(top, doc.length), { y: "start" }),
      });
    }
    view.scrollDOM.addEventListener("scroll", report, { passive: true });
    viewRef.current = view;
    return () => {
      view.scrollDOM.removeEventListener("scroll", report);
      if (ownsCursor(awareness, ytext)) awareness?.setLocalStateField("cursor", null);
      view.destroy();
      undoManager.destroy();
      viewRef.current = null;
    };
  }, [ytext, awareness]);

  useEffect(() => {
    readOnlyRef.current = readOnly;
    viewRef.current?.dispatch({
      effects: readOnlyCompartment.current.reconfigure(EditorState.readOnly.of(readOnly)),
    });
  }, [readOnly]);

  useEffect(() => {
    fileListRef.current.paths = files;
  }, [files]);

  useEffect(() => {
    fileListRef.current.current = path;
    viewRef.current?.dispatch({
      effects: languageCompartment.current.reconfigure(languageFor(fileListRef.current)),
    });
  }, [path]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !reveal) return;
    const line = view.state.doc.line(Math.min(Math.max(reveal.line, 1), view.state.doc.lines));
    view.dispatch({
      selection: { anchor: line.from, head: line.to },
      effects: EditorView.scrollIntoView(line.from, { y: "center" }),
    });
    view.focus();
    onRevealedRef.current?.();
  }, [reveal, ytext]);

  useEffect(() => {
    onLineWrapChangeRef.current = onLineWrapChange;
    onPositionChangeRef.current = onPositionChange;
    onEditRef.current = onEdit;
    onRevealedRef.current = onRevealed;
  }, [onLineWrapChange, onPositionChange, onEdit, onRevealed]);

  useEffect(() => {
    if (focusKeyRef.current === focusKey) return;
    focusKeyRef.current = focusKey;
    if (active) viewRef.current?.focus();
  }, [focusKey, active]);

  useEffect(() => {
    if (!active && ownsCursor(awareness, ytext)) awareness?.setLocalStateField("cursor", null);
  }, [active, awareness, ytext]);

  useEffect(() => {
    lineWrapRef.current = lineWrap;
    viewRef.current?.dispatch({
      effects: lineWrapCompartment.current.reconfigure(lineWrapExtension(lineWrap)),
    });
  }, [lineWrap]);

  useEffect(() => {
    darkRef.current = dark;
    viewRef.current?.dispatch({
      effects: themeCompartment.current.reconfigure(themeExtensions(dark)),
    });
  }, [dark]);

  return <div ref={containerRef} className={className} />;
}
