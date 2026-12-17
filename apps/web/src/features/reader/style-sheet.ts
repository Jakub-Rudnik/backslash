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

const IMAGE_SET = new Set(["image-set", "-webkit-image-set"]);
const BLOCKED = "none";

export function fontMimeType(path: string): string | null {
  return FONT_TYPES.get(extension(path)) ?? null;
}

function isIdentChar(char: string | undefined): boolean {
  return char !== undefined && /[\w-]/.test(char);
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
    if (css[i] === "\\" && i + 1 < css.length) {
      value += css[i + 1];
      i += 2;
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
  const close = css.indexOf(")", i);
  if (close === -1) return null;
  return { value: css.slice(i, close).trim(), end: close + 1 };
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
      if (afterImport || IMAGE_SET.has(functions.at(-1) ?? "")) {
        tokens.push({ start: i, end: string.end, value: string.value, form: "string" });
      }
      afterImport = false;
      i = string.end;
      continue;
    }
    if (char === "@" && /^@import\b/i.test(css.slice(i, i + 8))) {
      afterImport = true;
      i += 7;
      continue;
    }
    if (isIdentChar(char) && !isIdentChar(css[i - 1])) {
      let end = i;
      while (isIdentChar(css[end])) end++;
      const name = css.slice(i, end).toLowerCase();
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
