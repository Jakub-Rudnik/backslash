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
  "[Sharp]C",
  "Go",
  "Haskell",
  "HTML",
  "Java",
  "Lua",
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
  "[LaTeX]TeX",
  "VHDL",
  "XML",
].map((name) => (name.startsWith("[") ? `{${name}}` : name));

const BOOLEANS = ["true", "false"];

const VALUES = new Map<string, readonly string[]>([
  ["language", LANGUAGES],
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

const LOOKBEHIND = 2000;
const GROUP = String.raw`\{(?:\{(?:\{[^{}]*\}|[^{}])*\}|[^{}])*\}`;
const GROUPS = new RegExp(GROUP, "g");
const BRACKET_OPTIONS = new RegExp(
  String.raw`\\(?:begin\s*\{lstlisting\}|lstinputlisting)\s*\[((?:${GROUP}|[^\]{}])*)$`,
);
const LSTSET_OPTIONS = new RegExp(String.raw`\\lstset\s*\{((?:${GROUP}|[^{}])*)$`);
const TEMPLATE_LABEL = "\\begin{lstlisting}";
const COMMAND_START = /\\[a-zA-Z]+(?:\{[a-zA-Z]*)?$/;

export type ListingOptionContext = {
  key: string | null;
  typed: string;
  used: string[];
};

function inListing(before: string) {
  return before.lastIndexOf(TEMPLATE_LABEL) > before.lastIndexOf("\\end{lstlisting}");
}

export function findListingOption(before: string): ListingOptionContext | null {
  if (inComment(before)) return null;
  const match = BRACKET_OPTIONS.exec(before) ?? LSTSET_OPTIONS.exec(before);
  if (!match || match[1]!.trimEnd().endsWith("}")) return null;
  const parts = match[1]!.replace(GROUPS, "").split(",");
  const current = parts.pop()!.trimStart();
  const used = parts.map((part) => part.split("=")[0]!.trim()).filter(Boolean);
  const equals = current.indexOf("=");
  if (equals === -1) return { key: null, typed: current, used };
  return {
    key: current.slice(0, equals).trim(),
    typed: current.slice(equals + 1).trimStart(),
    used,
  };
}

function optionCompletions({ key, used }: ListingOptionContext): Completion[] {
  if (key !== null) {
    return (VALUES.get(key) ?? []).map((label) => ({ label, type: "constant" }));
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
  const end = view.state.sliceDoc(to, to + 1) === "}" ? to + 1 : to;
  snippet(LISTING_TEMPLATE)(view, completion, from, end);
}

export function listingCompletionSource(context: CompletionContext): CompletionResult | null {
  const before = context.state.sliceDoc(Math.max(0, context.pos - LOOKBEHIND), context.pos);
  const option = findListingOption(before);
  if (option) {
    if (option.typed === "" && !context.explicit) return null;
    const options = optionCompletions(option);
    if (options.length === 0) return null;
    return { from: context.pos - option.typed.length, options, validFor: /^[\w+]*$/ };
  }

  const typed = COMMAND_START.exec(before)?.[0];
  if (!typed || !TEMPLATE_LABEL.startsWith(typed)) return null;
  if (inComment(before) || inListing(before)) return null;
  return {
    from: context.pos - typed.length,
    options: [
      {
        label: TEMPLATE_LABEL,
        detail: "with caption and label",
        type: "keyword",
        apply: insertListing,
        boost: 2,
      },
    ],
    validFor: /^\\[a-zA-Z]*(?:\{[a-zA-Z]*)?$/,
  };
}
