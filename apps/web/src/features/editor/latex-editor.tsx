import { useEffect, useRef, useState } from "react";
import {
  acceptCompletion,
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import { defaultKeymap, indentWithTab, selectAll } from "@codemirror/commands";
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
import { Compartment, EditorState, Prec } from "@codemirror/state";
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
import {
  ClipboardIcon,
  Copy01Icon,
  Pdf01Icon,
  RedoIcon,
  ScissorIcon,
  TextSelectionIcon,
  UndoIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { latex, latexLanguage } from "codemirror-lang-latex";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import * as Y from "yjs";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
} from "@/components/ui/dropdown-menu";
import { useMediaQuery } from "@/hooks/use-media-query";
import { fileCompletionSource, openInInsertedPathArgument } from "./file-completion";
import { insertNewline } from "./newline";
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
  onJumpToPdf?: (line: number) => void;
  jumpToPdfDisabled?: boolean;
  onError?: (message: string) => void;
};

type MenuState = { line: number; selected: boolean; canUndo: boolean; canRedo: boolean };

const COARSE_POINTER = "(pointer: coarse)";

const CLOSED_MENU: MenuState = { line: 1, selected: false, canUndo: false, canRedo: false };

const fullHeight = EditorView.theme({
  "&": { height: "100%", width: "100%" },
  ".cm-scroller": { overflow: "auto" },
});

const FILE_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>';

const appTheme = EditorView.theme({
  "&": { backgroundColor: "var(--background)", color: "var(--foreground)" },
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

function selectedText(view: EditorView) {
  const { state } = view;
  return state.selection.ranges
    .filter((range) => !range.empty)
    .map((range) => state.sliceDoc(range.from, range.to))
    .join(state.lineBreak);
}

function cursorLine(view: EditorView) {
  return view.state.doc.lineAt(view.state.selection.main.head).number;
}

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
  onJumpToPdf,
  jumpToPdfDisabled = false,
  onError,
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
  const undoManagerRef = useRef<Y.UndoManager | null>(null);
  const jumpRef = useRef(onJumpToPdf);
  const [menu, setMenu] = useState<MenuState>(CLOSED_MENU);
  const coarsePointer = useMediaQuery(COARSE_POINTER);

  useEffect(() => {
    jumpRef.current = onJumpToPdf;
  }, [onJumpToPdf]);

  useEffect(() => {
    const undoManager = new Y.UndoManager(ytext);
    undoManagerRef.current = undoManager;
    const view = new EditorView({
      parent: containerRef.current!,
      state: EditorState.create({
        doc: ytext.toJSON(),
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
          keymap.of([
            {
              key: "Ctrl-Alt-j",
              run: (v) => {
                if (!jumpRef.current) return false;
                jumpRef.current(cursorLine(v));
                return true;
              },
            },
          ]),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      undoManager.destroy();
      undoManagerRef.current = null;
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
  }, [reveal, ytext]);

  useEffect(() => {
    onLineWrapChangeRef.current = onLineWrapChange;
  }, [onLineWrapChange]);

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

  function openMenu(x: number, y: number) {
    const view = viewRef.current;
    if (!view) return;
    const pos = view.posAtCoords({ x, y });
    const { main } = view.state.selection;
    if (pos !== null && (pos < main.from || pos > main.to)) {
      view.dispatch({ selection: { anchor: pos } });
    }
    setMenu({
      line: view.state.doc.lineAt(pos ?? main.head).number,
      selected: selectedText(view) !== "",
      canUndo: !!undoManagerRef.current?.canUndo(),
      canRedo: !!undoManagerRef.current?.canRedo(),
    });
  }

  function run(action: (view: EditorView) => unknown) {
    const view = viewRef.current;
    if (view) void action(view);
  }

  async function copy(view: EditorView, cut: boolean) {
    try {
      await navigator.clipboard.writeText(selectedText(view));
    } catch {
      onError?.(`Couldn't ${cut ? "cut" : "copy"} to the clipboard`);
      return;
    }
    if (cut) view.dispatch(view.state.replaceSelection(""), { userEvent: "delete.cut" });
  }

  async function paste(view: EditorView) {
    let text;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      onError?.("Couldn't read the clipboard, paste with Ctrl+V");
      return;
    }
    view.dispatch(view.state.replaceSelection(text), {
      userEvent: "input.paste",
      scrollIntoView: true,
    });
  }

  return (
    <ContextMenu disabled={coarsePointer}>
      <ContextMenuTrigger
        ref={containerRef}
        className={className}
        onContextMenu={(e) => openMenu(e.clientX, e.clientY)}
      />
      <ContextMenuContent
        className="min-w-60"
        finalFocus={() => viewRef.current?.contentDOM ?? true}
      >
        {!readOnly && (
          <>
            <DropdownMenuItem
              disabled={!menu.canUndo}
              onClick={() => run(() => undoManagerRef.current?.undo())}
            >
              <HugeiconsIcon icon={UndoIcon} />
              Undo
              <DropdownMenuShortcut>Ctrl+Z</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!menu.canRedo}
              onClick={() => run(() => undoManagerRef.current?.redo())}
            >
              <HugeiconsIcon icon={RedoIcon} />
              Redo
              <DropdownMenuShortcut>Ctrl+Y</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={!menu.selected}
              onClick={() => run((view) => copy(view, true))}
            >
              <HugeiconsIcon icon={ScissorIcon} />
              Cut
              <DropdownMenuShortcut>Ctrl+X</DropdownMenuShortcut>
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuItem
          disabled={!menu.selected}
          onClick={() => run((view) => copy(view, false))}
        >
          <HugeiconsIcon icon={Copy01Icon} />
          Copy
          <DropdownMenuShortcut>Ctrl+C</DropdownMenuShortcut>
        </DropdownMenuItem>
        {!readOnly && (
          <DropdownMenuItem onClick={() => run(paste)}>
            <HugeiconsIcon icon={ClipboardIcon} />
            Paste
            <DropdownMenuShortcut>Ctrl+V</DropdownMenuShortcut>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => run(selectAll)}>
          <HugeiconsIcon icon={TextSelectionIcon} />
          Select all
          <DropdownMenuShortcut>Ctrl+A</DropdownMenuShortcut>
        </DropdownMenuItem>
        {onJumpToPdf && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={jumpToPdfDisabled}
              onClick={() => run(() => onJumpToPdf(menu.line))}
            >
              <HugeiconsIcon icon={Pdf01Icon} />
              Jump to location in PDF
              <DropdownMenuShortcut>Ctrl+Alt+J</DropdownMenuShortcut>
            </DropdownMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
