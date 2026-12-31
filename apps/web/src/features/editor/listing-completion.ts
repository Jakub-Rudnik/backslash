import {
  snippet,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import type { EditorView } from "@codemirror/view";
import { inComment } from "./file-completion";

const LISTING_TEMPLATE = [
  "\\begin{lstlisting}[language=${Python}, caption={${}}, label={lst:${}}]",
  "${}",
  "\\end{lstlisting}",
].join("\n");

const LANGUAGES = [
  "bash",
  "C",
  "C++",
  "Go",
  "Haskell",
  "HTML",
  "Java",
  "Matlab",
  "Octave",
  "Pascal",
  "Perl",
  "PHP",
  "Python",
  "R",
  "Ruby",
  "Scala",
  "SQL",
  "VHDL",
  "XML",
];

const DIALECTS = new Map([
  ["C#", "{[Sharp]C}"],
  ["Lua", "{[5.3]Lua}"],
  ["TeX", "{[LaTeX]TeX}"],
]);

const BOOLEANS = ["true", "false"];

const VALUES = new Map<string, readonly string[]>([
  ["language", [...LANGUAGES, ...DIALECTS.keys()]],
  ["numbers", ["left", "right", "none"]],
  ["frame", ["single", "lines", "tb", "shadowbox", "none"]],
  ["captionpos", ["t", "b"]],
  ["breaklines", BOOLEANS],
  ["showstringspaces", BOOLEANS],
  ["float", ["htbp"]],
]);

const KEYS: Record<string, string> = {
  caption: "caption={${}}",
  label: "label={lst:${}}",
  language: "language=${}",
  numbers: "numbers=${}",
  frame: "frame=${}",
  captionpos: "captionpos=${}",
  breaklines: "breaklines=${}",
  basicstyle: "basicstyle={${}}",
  firstline: "firstline=${}",
  lastline: "lastline=${}",
  float: "float=${}",
  showstringspaces: "showstringspaces=${}",
  tabsize: "tabsize=${}",
};

const TEMPLATE_LABEL = "\\begin{lstlisting}";
const LISTING_END = "\\end{lstlisting}";
const COMMAND_START = /(?:^|[^\\])(?:\\\\)*(\\[a-zA-Z]+(?:\{[a-zA-Z]*)?)$/;
const TOKEN =
  /%[^\n]*|\\(?:(begin)\s*\{lstlisting\}\s*(\[)?|lstinputlisting\s*(\[)|lstset\s*(\{)|[^])/g;
const OPTION_TOKEN = /%[^\n]*|\\[^]|\n[ \t]*\n|[{}\],]/g;
const WORD = /^[\w+#]*$/;

export type ListingOption = { key: string | null; typed: string; used: string[] };

type Options = { end: number } | { end: null; option: ListingOption | null };

function readOptions(text: string, start: number, close: string): Options {
  const used: string[] = [];
  let current = "";
  let depth = 0;
  let last = start;
  OPTION_TOKEN.lastIndex = start;
  for (let match = OPTION_TOKEN.exec(text); match; match = OPTION_TOKEN.exec(text)) {
    const token = match[0];
    if (depth === 0) current += text.slice(last, match.index);
    last = OPTION_TOKEN.lastIndex;
    if (token.startsWith("\n")) return { end: last };
    if (token === "{") {
      if (depth === 0) current += token;
      depth++;
    } else if (depth === 0 && token === close) {
      return { end: last };
    } else if (token === "}") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && token === ",") {
      used.push(current.split("=")[0]!.trim());
      current = "";
    } else if (depth === 0 && !token.startsWith("%")) {
      current += token;
    }
  }
  if (depth > 0) return { end: null, option: null };
  current = (current + text.slice(last)).trimStart();
  const equals = current.indexOf("=");
  const key = equals === -1 ? null : current.slice(0, equals).trim();
  const typed = current.slice(equals + 1).trimStart();
  return { end: null, option: WORD.test(typed) ? { key, typed, used } : null };
}

export function findListingOption(before: string): ListingOption | "text" | null {
  TOKEN.lastIndex = 0;
  for (let match = TOKEN.exec(before); match; match = TOKEN.exec(before)) {
    const [, begin, beginOpen, inputOpen, setOpen] = match;
    let end = TOKEN.lastIndex;
    if (beginOpen ?? inputOpen ?? setOpen) {
      const options = readOptions(before, end, setOpen ? "}" : "]");
      if (options.end === null) return options.option;
      end = options.end;
    }
    if (begin) {
      end = before.indexOf(LISTING_END, end);
      if (end === -1) return null;
    }
    TOKEN.lastIndex = end;
  }
  return "text";
}

function optionCompletions({ key, used }: ListingOption): Completion[] {
  if (key !== null) {
    return (VALUES.get(key) ?? []).map((label) => ({
      label,
      type: "constant",
      apply: DIALECTS.get(label),
    }));
  }
  return Object.entries(KEYS)
    .filter(([label]) => !used.includes(label))
    .map(([label, template], index) => ({
      label,
      type: "property",
      apply: snippet(template),
      boost: -index,
    }));
}

function insertListing(view: EditorView, completion: Completion, from: number, to: number) {
  const inName = view.state.sliceDoc(from, to).includes("{");
  const rest = view.state.sliceDoc(to, view.state.doc.lineAt(to).to);
  const end = inName ? to + /^[a-zA-Z]*\}?/.exec(rest)![0].length : to;
  snippet(LISTING_TEMPLATE)(view, completion, from, end);
}

export function listingCompletionSource(context: CompletionContext): CompletionResult | null {
  const before = context.state.sliceDoc(0, context.pos);
  if (inComment(before)) return null;
  const found = findListingOption(before);
  if (found === null) return null;
  if (found !== "text") {
    if (found.typed === "" && !context.explicit) return null;
    const options = optionCompletions(found);
    if (options.length === 0) return null;
    return { from: context.pos - found.typed.length, options, validFor: WORD };
  }

  const typed = COMMAND_START.exec(before.slice(before.lastIndexOf("\n") + 1))?.[1];
  if (!typed || !TEMPLATE_LABEL.startsWith(typed)) return null;
  return {
    from: context.pos - typed.length,
    options: [
      {
        label: TEMPLATE_LABEL,
        detail: "with caption and label",
        type: "keyword",
        apply: insertListing,
        boost: typed.startsWith("\\begin{ls") ? 2 : 0,
      },
    ],
  };
}
