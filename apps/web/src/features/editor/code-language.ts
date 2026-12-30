import { extension } from "@backslash/shared";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { LanguageDescription, type LanguageSupport } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { Prec, type Extension } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { latex, latexLanguage } from "codemirror-lang-latex";
import { fileCompletionSource, openInInsertedPathArgument } from "./file-completion";
import { listingCompletionSource } from "./listing-completion";
import { insertLink, toggleBold, toggleItalic } from "./markdown-format";

export interface FileList {
  paths: readonly string[];
  current: string;
}

export interface ResolvedLanguage {
  initial: Extension;
  load: (() => Promise<LanguageSupport>) | null;
}

const LATEX_EXTENSIONS = /\.(tex|sty|cls|ltx|dtx|bbx|cbx)$/i;
const MARKDOWN_EXTENSION = /\.md$/i;

const FILENAME_ALIASES = new Map<string, string>([
  ["dockerfile", "dockerfile"],
  ["containerfile", "dockerfile"],
  ["cmakelists.txt", "cmake"],
  ["gemfile", "ruby"],
  ["rakefile", "ruby"],
  ["jenkinsfile", "groovy"],
  ["pkgbuild", "shell"],
]);

const EXTENSION_ALIASES = new Map<string, string>([
  ["zsh", "shell"],
  ["fish", "shell"],
  ["jsonc", "json"],
  ["json5", "json"],
  ["jsonl", "json"],
  ["ndjson", "json"],
  ["conf", "ini"],
  ["dockerfile", "dockerfile"],
  ["svelte", "html"],
  ["asm", "gas"],
]);

const markdownFormatting = Prec.high(
  keymap.of([
    { key: "Mod-b", run: toggleBold },
    { key: "Mod-i", run: toggleItalic },
    { key: "Mod-k", run: insertLink },
  ]),
);

function basename(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function matchLanguageDescription(path: string): LanguageDescription | null {
  if (MARKDOWN_EXTENSION.test(path) || LATEX_EXTENSIONS.test(path)) return null;
  const name = basename(path);
  const direct = LanguageDescription.matchFilename(languages, name);
  if (direct) return direct;
  const lower = name.toLowerCase();
  if (lower !== name) {
    const folded = LanguageDescription.matchFilename(languages, lower);
    if (folded) return folded;
  }
  const alias = FILENAME_ALIASES.get(lower) ?? EXTENSION_ALIASES.get(extension(lower));
  return alias ? LanguageDescription.matchLanguageName(languages, alias, false) : null;
}

export function resolveLanguage(files: FileList): ResolvedLanguage {
  if (MARKDOWN_EXTENSION.test(files.current)) {
    return {
      initial: [markdown({ base: markdownLanguage, addKeymap: false }), markdownFormatting],
      load: null,
    };
  }
  if (LATEX_EXTENSIONS.test(files.current)) {
    const source = fileCompletionSource(
      () => files.paths,
      () => files.current,
    );
    return {
      initial: [
        latex({ enableAutocomplete: false }),
        latexLanguage.data.of({ autocomplete: source }),
        latexLanguage.data.of({ autocomplete: listingCompletionSource }),
        openInInsertedPathArgument,
      ],
      load: null,
    };
  }
  const desc = matchLanguageDescription(files.current);
  if (!desc) return { initial: [], load: null };
  if (desc.support) return { initial: desc.support, load: null };
  return { initial: [], load: () => desc.load() };
}
