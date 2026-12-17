import { extension } from "@backslash/shared";
import { isExternalUrl, resolveProjectPath } from "@/features/reader/render-markdown";

export type StyleSheetTarget =
  | { kind: "external"; url: string }
  | { kind: "project"; path: string };

interface UrlToken {
  start: number;
  end: number;
  value: string;
  form: "url" | "string";
}

const FONT_TYPES = new Map([
  ["woff2", "font/woff2"],
  ["woff", "font/woff"],
  ["ttf", "font/ttf"],
  ["otf", "font/otf"],
]);

const STRING_URL_FUNCTIONS = new Set(["url", "image-set", "-webkit-image-set", "image", "src"]);
const BLOCKED = "none";

export function fontMimeType(path: string): string | null {
  return FONT_TYPES.get(extension(path)) ?? null;
}

function isIdentChar(char: string | undefined): boolean {
  return char !== undefined && /[\w-]/.test(char);
}

function isEscape(css: string, i: number): boolean {
  return css[i] === "\\" && i + 1 < css.length && css[i + 1] !== "\n";
}

function readEscape(css: string, start: number): { value: string; end: number } {
  const hex = /^[0-9a-f]{1,6}/i.exec(css.slice(start + 1, start + 7));
  if (!hex) return { value: css[start + 1] ?? "", end: start + 2 };
  let end = start + 1 + hex[0].length;
  if (/\s/.test(css[end] ?? "")) end++;
  const code = Number.parseInt(hex[0], 16);
  const valid = code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
  return { value: valid ? String.fromCodePoint(code) : "\ufffd", end };
}

function readIdent(css: string, start: number): { value: string; end: number } {
  let value = "";
  let i = start;
  while (i < css.length) {
    if (isIdentChar(css[i])) {
      value += css[i];
      i++;
    } else if (isEscape(css, i)) {
      const escape = readEscape(css, i);
      value += escape.value;
      i = escape.end;
    } else {
      break;
    }
  }
  return { value, end: i };
}

function skipSpace(css: string, i: number): number {
  while (i < css.length && /\s/.test(css[i] ?? "")) i++;
  return i;
}

function readString(css: string, start: number): { value: string; end: number } {
  const quote = css[start];
  let value = "";
  let i = start + 1;
  while (i < css.length && css[i] !== quote && css[i] !== "\n") {
    if (css[i] === "\\" && css[i + 1] === "\n") {
      i += 2;
    } else if (isEscape(css, i)) {
      const escape = readEscape(css, i);
      value += escape.value;
      i = escape.end;
    } else {
      value += css[i];
      i++;
    }
  }
  return { value, end: Math.min(i + 1, css.length) };
}

function readUrl(css: string, open: number): { value: string; end: number } | null {
  let i = skipSpace(css, open + 1);
  if (css[i] === '"' || css[i] === "'") {
    const string = readString(css, i);
    i = skipSpace(css, string.end);
    return css[i] === ")" ? { value: string.value, end: i + 1 } : null;
  }
  let value = "";
  while (i < css.length && css[i] !== ")") {
    if (isEscape(css, i)) {
      const escape = readEscape(css, i);
      value += escape.value;
      i = escape.end;
    } else {
      value += css[i];
      i++;
    }
  }
  if (i >= css.length) return null;
  return { value: value.trim(), end: i + 1 };
}

function findUrls(css: string): UrlToken[] {
  const tokens: UrlToken[] = [];
  const functions: string[] = [];
  let afterImport = false;
  let i = 0;
  while (i < css.length) {
    const char = css[i] ?? "";
    if (css.startsWith("/*", i)) {
      const close = css.indexOf("*/", i + 2);
      i = close === -1 ? css.length : close + 2;
      continue;
    }
    if (char === '"' || char === "'") {
      const string = readString(css, i);
      if (afterImport || STRING_URL_FUNCTIONS.has(functions.at(-1) ?? "")) {
        tokens.push({ start: i, end: string.end, value: string.value, form: "string" });
      }
      afterImport = false;
      i = string.end;
      continue;
    }
    if (char === "@") {
      const atRule = readIdent(css, i + 1);
      afterImport = atRule.value.toLowerCase() === "import";
      i = Math.max(atRule.end, i + 1);
      continue;
    }
    if (isIdentChar(char) || isEscape(css, i)) {
      const ident = readIdent(css, i);
      const end = ident.end;
      const name = ident.value.toLowerCase();
      if (css[end] === "(") {
        if (name === "url") {
          const url = readUrl(css, end);
          if (url) {
            tokens.push({ start: i, end: url.end, value: url.value, form: "url" });
            afterImport = false;
            i = url.end;
            continue;
          }
        }
        functions.push(name);
        afterImport = false;
        i = end + 1;
        continue;
      }
      afterImport = false;
      i = end;
      continue;
    }
    if (char === "(") functions.push("");
    else if (char === ")") functions.pop();
    else if (!/\s/.test(char)) afterImport = false;
    i++;
  }
  return tokens;
}

function quote(value: string): string {
  return `"${value.replace(/[\\"]/g, "\\$&").replace(/\n/g, "\\a ")}"`;
}

export function rewriteStyleSheetUrls(
  css: string,
  replace: (url: string) => string | null,
): string {
  let out = "";
  let last = 0;
  for (const token of findUrls(css)) {
    const url = replace(token.value);
    const next = url === null ? BLOCKED : token.form === "url" ? `url(${quote(url)})` : quote(url);
    out += css.slice(last, token.start) + next;
    last = token.end;
  }
  return out + css.slice(last);
}

export function styleSheetUrls(css: string): string[] {
  return findUrls(css).map((token) => token.value);
}

export function styleSheetTarget(
  raw: string,
  sheetPath: string,
  appOrigin: string,
): StyleSheetTarget | null {
  const value = raw.trim();
  if (!value) return null;
  if (isExternalUrl(value)) {
    let url: URL;
    try {
      url = new URL(value, appOrigin);
    } catch {
      return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.origin === appOrigin) return null;
    return { kind: "external", url: url.href };
  }
  const path = resolveProjectPath(value, sheetPath);
  return path === null ? null : { kind: "project", path };
}
