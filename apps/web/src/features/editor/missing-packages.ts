export type LatexPackage = "graphicx" | "subcaption" | "hyperref" | "ulem";

export interface PackageInsertEdit {
  at: number;
  text: string;
}

const PACKAGE_COMMANDS = new Set(["usepackage", "RequirePackage"]);
const INCLUDEGRAPHICS_WITH_OPTIONS = /\\includegraphics\s*\*?\s*\[/;
const INCLUDEGRAPHICS = /\\includegraphics(?![a-zA-Z@])/;
const SUBFIGURE_ENV = /\\begin\s*\{\s*subfigure\*?\s*\}/;
const HREF_COMMAND = /\\href(?![a-zA-Z@])/;
const URL_COMMAND = /\\url(?![a-zA-Z@])/;
const SOUT_COMMAND = /\\sout(?![a-zA-Z@])/;
const BEGIN_DOCUMENT_ARGS = /^\s*\{\s*document\s*\}/;
const COMMAND_NAME_CHAR = /[a-zA-Z@]/;

function stripComments(text: string): string {
  let out = "";
  let inComment = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\n" || ch === "\r") {
      inComment = false;
      out += ch;
      continue;
    }
    if (
      !inComment &&
      ch === "\\" &&
      i + 1 < text.length &&
      text[i + 1] !== "\n" &&
      text[i + 1] !== "\r"
    ) {
      out += ch + text[i + 1]!;
      i++;
      continue;
    }
    if (ch === "%") inComment = true;
    out += inComment ? " " : ch;
  }
  return out;
}

function skipSpaces(text: string, pos: number): number {
  while (pos < text.length && /\s/.test(text[pos]!)) pos++;
  return pos;
}

function skipBracketGroup(text: string, pos: number): number {
  if (text[pos] !== "[") return pos;
  let depth = 0;
  for (let i = pos + 1; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}" && depth > 0) depth--;
    else if (ch === "]" && depth === 0) return i + 1;
  }
  return text.length;
}

function findDocumentBegin(masked: string): number {
  for (let i = 0; i < masked.length; i++) {
    if (masked[i] !== "\\") continue;
    if (masked[i + 1] === "\\") {
      i++;
      continue;
    }
    if (!masked.startsWith("\\begin", i)) continue;
    const afterBegin = i + "\\begin".length;
    if (afterBegin < masked.length && COMMAND_NAME_CHAR.test(masked[afterBegin]!)) continue;
    if (BEGIN_DOCUMENT_ARGS.test(masked.slice(afterBegin))) return i;
  }
  return -1;
}

export function loadedPackages(mainSource: string): Set<string> {
  const masked = stripComments(mainSource);
  const docStart = findDocumentBegin(masked);
  const preamble = docStart === -1 ? masked : masked.slice(0, docStart);
  const loaded = new Set<string>();

  for (let i = 0; i < preamble.length; i++) {
    if (preamble[i] !== "\\") continue;
    if (preamble[i + 1] === "\\") {
      i++;
      continue;
    }
    let nameEnd = i + 1;
    while (nameEnd < preamble.length && COMMAND_NAME_CHAR.test(preamble[nameEnd]!)) nameEnd++;
    const name = preamble.slice(i + 1, nameEnd);
    if (!PACKAGE_COMMANDS.has(name)) continue;

    let pos = skipSpaces(preamble, nameEnd);
    if (preamble[pos] === "[") {
      pos = skipSpaces(preamble, skipBracketGroup(preamble, pos));
    }
    if (preamble[pos] !== "{") continue;

    const close = preamble.indexOf("}", pos + 1);
    if (close === -1) break;
    for (const part of preamble.slice(pos + 1, close).split(",")) {
      const pkg = part.trim();
      if (pkg) loaded.add(pkg);
    }
    i = close;
  }

  return loaded;
}

export function missingPackages(insertedText: string, mainSource: string): LatexPackage[] {
  const inserted = stripComments(insertedText).replace(/\\\\/g, "  ");
  const loaded = loadedPackages(mainSource);
  const missing: LatexPackage[] = [];

  if (INCLUDEGRAPHICS_WITH_OPTIONS.test(inserted)) {
    if (!loaded.has("graphicx")) missing.push("graphicx");
  } else if (INCLUDEGRAPHICS.test(inserted)) {
    if (!loaded.has("graphicx") && !loaded.has("graphics")) missing.push("graphicx");
  }

  if (SUBFIGURE_ENV.test(inserted) && !loaded.has("subcaption")) {
    missing.push("subcaption");
  }

  if (
    (HREF_COMMAND.test(inserted) && !loaded.has("hyperref")) ||
    (URL_COMMAND.test(inserted) && !loaded.has("hyperref") && !loaded.has("url"))
  ) {
    missing.push("hyperref");
  }

  if (SOUT_COMMAND.test(inserted) && !loaded.has("ulem")) {
    missing.push("ulem");
  }

  return missing;
}

function lastNonWhitespace(text: string): number {
  for (let i = text.length - 1; i >= 0; i--) {
    if (!/\s/.test(text[i]!)) return i;
  }
  return -1;
}

function insertAfterContent(region: string, lines: string, eol: string): PackageInsertEdit {
  const last = lastNonWhitespace(region);
  if (last === -1) return { at: 0, text: `${lines}${eol}` };
  const nextNewline = region.indexOf("\n", last);
  if (nextNewline !== -1) return { at: nextNewline + 1, text: `${lines}${eol}` };
  return { at: region.length, text: `${eol}${lines}${eol}` };
}

export function planPackageInsert(
  packages: readonly LatexPackage[],
  mainSource: string,
): PackageInsertEdit | null {
  if (packages.length === 0) return null;
  const eol = mainSource.includes("\r\n") ? "\r\n" : "\n";
  const lines = packages.map((pkg) => `\\usepackage{${pkg}}`).join(eol);
  const docStart = findDocumentBegin(stripComments(mainSource));

  if (docStart === -1) return insertAfterContent(mainSource, lines, eol);

  const lineStart = docStart === 0 ? 0 : mainSource.lastIndexOf("\n", docStart - 1) + 1;
  if (mainSource.slice(lineStart, docStart).trim() !== "") {
    return { at: docStart, text: `${eol}${lines}${eol}` };
  }
  return insertAfterContent(mainSource.slice(0, lineStart), lines, eol);
}

export function formatMissingPackagesMessage(packages: readonly LatexPackage[]): string {
  const formatted = packages.map((pkg) => `\\usepackage{${pkg}}`);
  if (formatted.length <= 2) return `This needs ${formatted.join(" and ")}`;
  return `This needs ${formatted.slice(0, -1).join(", ")} and ${formatted.at(-1)}`;
}

export function formatAddToMainLabel(mainFilePath: string): string {
  const name = mainFilePath.slice(mainFilePath.lastIndexOf("/") + 1);
  return `Add to ${name}`;
}
