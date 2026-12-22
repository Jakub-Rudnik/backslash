import { useEffect, useRef, useState } from "react";
import {
  acceptCompletion,
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import { defaultKeymap, indentWithTab, selectAll } from "@codemirror/commands";
import { markdownLanguage } from "@codemirror/lang-markdown";
import {
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  HighlightStyle,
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
import {
  ClipboardIcon,
  Copy01Icon,
  Pdf01Icon,
  RedoIcon,
  ScissorIcon,
  SparklesIcon,
  TextClearIcon,
  TextSelectionIcon,
  UndoIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { tags } from "@lezer/highlight";
import { yCollab, ySyncAnnotation, yUndoManagerKeymap } from "y-codemirror.next";
import * as Y from "yjs";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
} from "@/components/ui/dropdown-menu";
import { useMediaQuery } from "@/hooks/use-media-query";
import { resolveLanguage, type FileList } from "./code-language";
import { imageTargetType } from "./insert-image";
import {
  imageDropAttribute,
  imageInsertExtension,
  type ImageInsertHost,
} from "./insert-image-extension";
import { insertNewline } from "./newline";
import { convertHtmlToTarget, pasteTargetType, shouldAutoFormatPaste } from "./paste-format";
import {
  applyFormattedPaste,
  pasteFormatExtension,
  readClipboardContent,
} from "./paste-format-extension";
import type { UploadTarget } from "@/features/files/upload";
import type { TabPosition } from "./tabs";
import type { HocuspocusProvider } from "@hocuspocus/provider";

export type Reveal = {
  line: number;
  key: number;
};

export interface EditorImageUpload {
  projectId: string;
  project: UploadTarget;
  getProjectPaths: () => readonly string[];
  getProjectFolders: () => readonly string[];
  getProjectTexSources: () => readonly string[];
  getImageFolder?: () => string;
  onTexInserted?: (insertedText: string) => void;
}

type LatexEditorProps = {
  ytext: Y.Text;
  path: string;
  files: readonly string[];
  imageUpload?: EditorImageUpload;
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
  ".cm-panels": {
    color: "var(--foreground)",
    fontFamily: "var(--font-sans)",
    fontSize: "0.8125rem",
    lineHeight: "1.4",
  },
  ".cm-panels-top": {
    borderBottom: "1px solid var(--border)",
  },
  ".cm-panels-bottom": {
    borderTop: "1px solid var(--border)",
  },
  ".cm-panel.cm-search": {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "0.375rem",
    padding: "0.5rem 2.75rem 0.5rem 0.625rem",
    position: "relative",
    "& input, & button, & label": {
      margin: "0",
    },
    "& .cm-textfield": {
      flex: "0 1 13rem",
      width: "13rem",
      minWidth: "0",
      maxWidth: "100%",
    },
    "& br": {
      flexBasis: "100%",
      height: "0",
      margin: "-0.1875rem 0",
      overflow: "hidden",
      fontSize: "0",
      lineHeight: "0",
    },
    "& label": {
      display: "inline-flex",
      alignItems: "center",
      gap: "0.375rem",
      height: "1.75rem",
      padding: "0 0.25rem",
      fontSize: "0.75rem",
      color: "var(--muted-foreground)",
      whiteSpace: "nowrap",
      cursor: "pointer",
      userSelect: "none",
      transition: "color 150ms",
      "&:hover": {
        color: "var(--foreground)",
      },
      "&:has(input:checked)": {
        color: "var(--foreground)",
      },
    },
    "& input[type=checkbox]": {
      margin: "0",
      width: "0.875rem",
      height: "0.875rem",
      accentColor: "var(--primary)",
      cursor: "pointer",
      borderRadius: "var(--radius-sm)",
      "&:focus-visible": {
        outline: "2px solid color-mix(in oklch, var(--ring) 60%, transparent)",
        outlineOffset: "2px",
      },
    },
  },
  ".cm-dialog": {
    padding: "0.5rem 2.75rem 0.5rem 0.625rem",
    position: "relative",
    "& form": {
      display: "flex",
      flexWrap: "wrap",
      alignItems: "center",
      gap: "0.375rem",
    },
    "& label": {
      display: "inline-flex",
      alignItems: "center",
      gap: "0.5rem",
      fontSize: "0.75rem",
      color: "var(--muted-foreground)",
    },
  },
  ".cm-panel.cm-search button[name=close], .cm-dialog .cm-dialog-close": {
    position: "absolute",
    top: "0.5rem",
    right: "0.5rem",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "1.75rem",
    height: "1.75rem",
    padding: "0",
    margin: "0",
    fontSize: "1.125rem",
    lineHeight: "1",
    color: "var(--muted-foreground)",
    backgroundColor: "transparent",
    border: "1px solid transparent",
    borderRadius: "var(--radius-md)",
    cursor: "pointer",
    outline: "none",
    transition: "color 150ms, background-color 150ms, border-color 150ms, box-shadow 150ms",
    "&:hover": {
      color: "var(--foreground)",
      backgroundColor: "color-mix(in oklch, var(--foreground) 8%, transparent)",
    },
    "&:active": {
      backgroundColor: "color-mix(in oklch, var(--foreground) 12%, transparent)",
    },
    "&:focus-visible": {
      color: "var(--foreground)",
      borderColor: "var(--ring)",
      boxShadow: "0 0 0 3px color-mix(in oklch, var(--ring) 30%, transparent)",
    },
  },
  ".cm-textfield": {
    boxSizing: "border-box",
    height: "1.75rem",
    padding: "0 0.625rem",
    fontSize: "0.8125rem",
    lineHeight: "1.25rem",
    color: "var(--foreground)",
    backgroundColor: "var(--background)",
    border: "1px solid var(--input)",
    borderRadius: "var(--radius-md)",
    outline: "none",
    transition: "color 150ms, border-color 150ms, box-shadow 150ms, background-color 150ms",
    "&::placeholder": {
      color: "var(--muted-foreground)",
    },
    "&:focus": {
      borderColor: "var(--ring)",
      boxShadow: "0 0 0 3px color-mix(in oklch, var(--ring) 30%, transparent)",
    },
  },
  ".cm-button": {
    boxSizing: "border-box",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    height: "1.75rem",
    padding: "0 0.625rem",
    fontSize: "0.75rem",
    fontWeight: "500",
    lineHeight: "1",
    whiteSpace: "nowrap",
    color: "var(--foreground)",
    backgroundImage: "none",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-md)",
    cursor: "pointer",
    userSelect: "none",
    outline: "none",
    transition: "color 150ms, border-color 150ms, box-shadow 150ms, background-color 150ms",
    "&:hover": {
      backgroundImage: "none",
    },
    "&:active": {
      backgroundImage: "none",
      transform: "translateY(1px)",
    },
    "&:focus-visible": {
      borderColor: "var(--ring)",
      boxShadow: "0 0 0 3px color-mix(in oklch, var(--ring) 30%, transparent)",
    },
  },
  ".cm-searchMatch": {
    borderRadius: "2px",
  },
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

const markdownLightHighlightStyle = HighlightStyle.define(
  [
    { tag: tags.processingInstruction, color: "#708" },
    { tag: tags.monospace, color: "#164" },
    { tag: tags.quote, color: "#555" },
  ],
  { scope: markdownLanguage },
);

const markdownDarkHighlightStyle = HighlightStyle.define(
  [
    { tag: tags.monospace, color: "#d19a66" },
    { tag: tags.quote, color: "#abb2bf", fontStyle: "italic" },
  ],
  { scope: markdownLanguage },
);

const lightTheme = EditorView.theme({
  ".cm-panels": {
    backgroundColor: "var(--muted)",
  },
  ".cm-button": {
    backgroundColor: "var(--background)",
    "&:hover": {
      backgroundColor: "color-mix(in oklch, var(--background), var(--foreground) 5%)",
    },
    "&:active": {
      backgroundColor: "color-mix(in oklch, var(--background), var(--foreground) 9%)",
    },
  },
  ".cm-searchMatch": {
    backgroundColor: "oklch(0.88 0.14 90 / 45%)",
  },
  ".cm-searchMatch-selected": {
    backgroundColor: "oklch(0.78 0.17 65 / 55%)",
    outline: "1px solid oklch(0.65 0.18 55 / 70%)",
  },
});

const darkTheme = EditorView.theme(
  {
    ".cm-panels": {
      backgroundColor: "color-mix(in oklch, var(--muted) 40%, var(--background))",
    },
    ".cm-button": {
      backgroundColor: "transparent",
      "&:hover": {
        backgroundColor: "color-mix(in oklch, var(--input) 35%, transparent)",
      },
      "&:active": {
        backgroundColor: "color-mix(in oklch, var(--input) 55%, transparent)",
      },
    },
    ".cm-searchMatch": {
      backgroundColor: "oklch(0.8 0.14 85 / 26%)",
    },
    ".cm-searchMatch-selected": {
      backgroundColor: "oklch(0.76 0.16 60 / 42%)",
      outline: "1px solid oklch(0.8 0.16 65 / 75%)",
    },
  },
  { dark: true },
);

function themeExtensions(dark: boolean) {
  return dark
    ? [
        darkTheme,
        syntaxHighlighting(oneDarkHighlightStyle),
        syntaxHighlighting(markdownDarkHighlightStyle),
      ]
    : [
        lightTheme,
        syntaxHighlighting(markdownLightHighlightStyle),
        syntaxHighlighting(defaultHighlightStyle),
      ];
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

export function LatexEditor({
  ytext,
  path,
  files,
  imageUpload,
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
  onJumpToPdf,
  jumpToPdfDisabled = false,
  onError,
}: LatexEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeCompartment = useRef(new Compartment());
  const darkRef = useRef(dark);
  const languageCompartment = useRef(new Compartment());
  const imageDropCompartment = useRef(new Compartment());
  const fileListRef = useRef<FileList>({ paths: files, current: path });
  const imageUploadRef = useRef(imageUpload);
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
          languageCompartment.current.of([]),
          imageDropCompartment.current.of(
            imageDropAttribute(
              !readOnlyRef.current &&
                !!imageUploadRef.current &&
                imageTargetType(fileListRef.current.current) !== null,
            ),
          ),
          imageInsertExtension((): ImageInsertHost | null =>
            imageUploadRef.current
              ? { ...imageUploadRef.current, getFilePath: () => fileListRef.current.current }
              : null,
          ),
          pasteFormatExtension(() => ({
            getFilePath: () => fileListRef.current.current,
            onTexInserted: imageUploadRef.current?.onTexInserted,
          })),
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
    imageUploadRef.current = imageUpload;
    viewRef.current?.dispatch({
      effects: imageDropCompartment.current.reconfigure(
        imageDropAttribute(!readOnly && !!imageUpload && imageTargetType(path) !== null),
      ),
    });
  }, [readOnly, path, imageUpload]);

  useEffect(() => {
    fileListRef.current.paths = files;
  }, [files]);

  useEffect(() => {
    fileListRef.current.current = path;
    const view = viewRef.current;
    if (!view) return;
    const resolved = resolveLanguage(fileListRef.current);
    view.dispatch({
      effects: languageCompartment.current.reconfigure(resolved.initial),
    });
    if (!resolved.load) return;
    let cancelled = false;
    void resolved
      .load()
      .then((support) => {
        if (cancelled || viewRef.current !== view) return;
        view.dispatch({
          effects: languageCompartment.current.reconfigure(support),
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [path, ytext, awareness]);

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

  async function paste(view: EditorView, mode: "smart" | "formatted" | "plain") {
    const target = pasteTargetType(fileListRef.current.current);
    const wantHtml = mode === "formatted" || (mode === "smart" && target !== null);
    let content;
    try {
      content = await readClipboardContent(wantHtml);
    } catch {
      onError?.(
        mode === "plain"
          ? "Couldn't read the clipboard, paste with Ctrl+Shift+V"
          : mode === "formatted"
            ? "Couldn't read the clipboard — allow clipboard access or paste with Ctrl+V"
            : "Couldn't read the clipboard, paste with Ctrl+V",
      );
      return;
    }

    if (view.state.readOnly || !view.dom.isConnected) return;

    if (mode === "formatted" && target && content.html) {
      const converted = convertHtmlToTarget(content.html, target);
      if (converted) {
        applyFormattedPaste(view, {
          converted,
          plainText: content.plainText,
          target,
          showUndoToast: false,
          onTexInserted: imageUploadRef.current?.onTexInserted,
        });
        return;
      }
    }

    if (
      mode === "smart" &&
      target &&
      content.html &&
      shouldAutoFormatPaste(content.html, content.plainText, target)
    ) {
      const converted = convertHtmlToTarget(content.html, target);
      if (converted && converted !== content.plainText) {
        applyFormattedPaste(view, {
          converted,
          plainText: content.plainText,
          target,
          showUndoToast: true,
          onTexInserted: imageUploadRef.current?.onTexInserted,
        });
        return;
      }
    }

    if (!content.plainText) return;
    view.dispatch(view.state.replaceSelection(content.plainText), {
      userEvent: "input.paste",
      scrollIntoView: true,
    });
  }

  const canFormatPaste = pasteTargetType(path) !== null;

  return (
    <ContextMenu disabled={coarsePointer}>
      <ContextMenuTrigger
        ref={containerRef}
        className={className}
        onContextMenu={(e) => openMenu(e.clientX, e.clientY)}
      />
      <ContextMenuContent
        className="min-w-72"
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
          <>
            <DropdownMenuItem onClick={() => run((view) => paste(view, "smart"))}>
              <HugeiconsIcon icon={ClipboardIcon} />
              Paste
              <DropdownMenuShortcut>Ctrl+V</DropdownMenuShortcut>
            </DropdownMenuItem>
            {canFormatPaste && (
              <DropdownMenuItem onClick={() => run((view) => paste(view, "formatted"))}>
                <HugeiconsIcon icon={SparklesIcon} />
                Paste with formatting
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={() => run((view) => paste(view, "plain"))}>
              <HugeiconsIcon icon={TextClearIcon} />
              Paste without formatting
              <DropdownMenuShortcut>Ctrl+Shift+V</DropdownMenuShortcut>
            </DropdownMenuItem>
          </>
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
