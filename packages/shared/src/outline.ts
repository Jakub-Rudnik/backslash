import type { Root as MdastRoot } from "mdast";
import { toString } from "mdast-util-to-string";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";

export interface OutlineHeading {
  level: number;
  title: string;
  path: string;
  line: number;
}

export interface MarkdownHeading {
  level: number;
  title: string;
  line: number;
}

const LEVELS: Record<string, number> = {
  part: 0,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
};

const COMMAND = /\\(part|chapter|section|subsection|subsubsection|input|include)\b\*?\s*/g;

const markdownProcessor = unified().use(remarkParse).use(remarkGfm);

function groupEnd(text: string, start: number, open: string, close: string): number {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === open) depth++;
    else if (text[i] === close && --depth === 0) return i + 1;
  }
  return -1;
}

function withoutComments(text: string): string {
  let out = "";
  let comment = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\n") comment = false;
    else if (!comment && c === "\\") {
      out += c + (text[i + 1] ?? "");
      i++;
      continue;
    } else if (c === "%") comment = true;
    out += comment ? " " : c;
  }
  return out;
}

function includedPath(name: string, readFile: (path: string) => string | null): string {
  const path = name.trim().replace(/^\.\//, "");
  return readFile(path) === null ? `${path}.tex` : path;
}

export function buildOutline(
  mainPath: string,
  readFile: (path: string) => string | null,
): OutlineHeading[] {
  const headings: OutlineHeading[] = [];
  const visited = new Set<string>();
  const visitFile = (path: string) => {
    const raw = visited.has(path) ? null : readFile(path);
    if (raw === null) return;
    visited.add(path);
    const text = withoutComments(raw);
    for (const match of text.matchAll(COMMAND)) {
      const cmd = match[1];
      if (!cmd) continue;
      let at = match.index + match[0].length;
      if (text[at] === "[") at = groupEnd(text, at, "[", "]");
      if (at < 0 || text[at] !== "{") continue;
      const end = groupEnd(text, at, "{", "}");
      if (end < 0) continue;
      const arg = text.slice(at + 1, end - 1);
      if (cmd === "input" || cmd === "include") {
        visitFile(includedPath(arg, readFile));
        continue;
      }
      const level = LEVELS[cmd];
      if (level === undefined) continue;
      headings.push({
        level,
        title: arg.replace(/\s+/g, " ").trim(),
        path,
        line: text.slice(0, match.index).split("\n").length,
      });
    }
  };
  visitFile(mainPath);
  return headings;
}

function headingsOf(mdast: MdastRoot): MarkdownHeading[] {
  const headings: MarkdownHeading[] = [];
  visit(mdast, "heading", (node) => {
    const title = toString(node, { includeHtml: false }).replace(/\s+/g, " ").trim();
    if (!title) return;
    headings.push({
      level: node.depth,
      title,
      line: node.position?.start.line ?? 1,
    });
  });
  return headings;
}

export function markdownHeadings(source: string): MarkdownHeading[] {
  return headingsOf(markdownProcessor.parse(source));
}

export function buildMarkdownOutline(path: string, text: string): OutlineHeading[] {
  return markdownHeadings(text).map((h) => ({ ...h, path }));
}
