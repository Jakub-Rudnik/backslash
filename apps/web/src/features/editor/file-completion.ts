import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete";

type PathArgument = {
  extensions: readonly string[] | null;
  stripExtension: boolean;
  list: boolean;
};

const IMAGES = ["pdf", "png", "jpg", "jpeg", "eps"] as const;

const ARGUMENTS: Record<string, PathArgument> = {
  includegraphics: { extensions: IMAGES, stripExtension: false, list: false },
  input: { extensions: ["tex"], stripExtension: true, list: false },
  include: { extensions: ["tex"], stripExtension: true, list: false },
  subfile: { extensions: ["tex"], stripExtension: true, list: false },
  includeonly: { extensions: ["tex"], stripExtension: true, list: true },
  bibliography: { extensions: ["bib"], stripExtension: true, list: true },
  addbibresource: { extensions: ["bib"], stripExtension: false, list: false },
  usepackage: { extensions: ["sty"], stripExtension: true, list: true },
  RequirePackage: { extensions: ["sty"], stripExtension: true, list: true },
  documentclass: { extensions: ["cls"], stripExtension: true, list: false },
  includepdf: { extensions: ["pdf"], stripExtension: false, list: false },
  lstinputlisting: { extensions: null, stripExtension: false, list: false },
  verbatiminput: { extensions: null, stripExtension: false, list: false },
  inputminted: { extensions: null, stripExtension: false, list: false },
};

const COMMANDS = Object.keys(ARGUMENTS).join("|");
const OPTIONAL_ARGS = String.raw`(?:\s*\[[^\]]*\]|\s*<[^<>]*>)*`;
const LEADING_ARG = String.raw`(?:\s*\{[^{}]*\})?`;
const ARGUMENT_BEFORE = new RegExp(
  String.raw`\\(${COMMANDS})\*?${OPTIONAL_ARGS}(${LEADING_ARG})\s*\{([^{}\n]*)$`,
);
const LOOKBEHIND = 300;
const COMMENT = /(?:^|[^\\])(?:\\\\)*%/;

export type PathContext = {
  argument: PathArgument;
  from: number;
  to: number;
};

export function findPathContext(before: string, after: string, pos: number): PathContext | null {
  if (COMMENT.test(before.slice(before.lastIndexOf("\n") + 1))) return null;
  const match = ARGUMENT_BEFORE.exec(before);
  if (!match) return null;
  const [, command, leading, typed] = match;
  if (command === undefined || typed === undefined) return null;
  if (leading && command !== "inputminted") return null;
  if (!leading && command === "inputminted") return null;
  const argument = ARGUMENTS[command]!;
  const start = argument.list ? typed.lastIndexOf(",") + 1 : 0;
  const token = typed.slice(start);
  const leadingSpace = token.length - token.trimStart().length;
  const rest = /^[^{}\s,]*/.exec(after)![0];
  return { argument, from: pos - token.length + leadingSpace, to: pos + rest.length };
}

function extensionOf(path: string) {
  const dot = path.lastIndexOf(".");
  return dot > path.lastIndexOf("/") ? path.slice(dot + 1).toLowerCase() : "";
}

export function pathOptions(argument: PathArgument, paths: readonly string[], current: string) {
  const options: Completion[] = [];
  for (const path of paths) {
    if (path === current) continue;
    const ext = extensionOf(path);
    if (argument.extensions && !argument.extensions.includes(ext)) continue;
    options.push({
      label: path,
      apply: argument.stripExtension ? path.slice(0, -ext.length - 1) : path,
      type: "file",
      boost: 1,
    });
  }
  return options;
}

export function fileCompletionSource(getPaths: () => readonly string[], getCurrent: () => string) {
  return (context: CompletionContext): CompletionResult | null => {
    const line = context.state.doc.lineAt(context.pos);
    const start = Math.min(line.from, Math.max(0, context.pos - LOOKBEHIND));
    const before = context.state.sliceDoc(start, context.pos);
    const after = context.state.sliceDoc(context.pos, line.to);
    const found = findPathContext(before, after, context.pos);
    if (!found) return null;
    const options = pathOptions(found.argument, getPaths(), getCurrent());
    if (options.length === 0) return null;
    return { from: found.from, to: found.to, options, validFor: /^[^{}\s,]*$/ };
  };
}
