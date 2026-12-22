import { isMarkdownFile, isTexFile } from "@backslash/shared";
import type { Element, ElementContent, Root, RootContent } from "hast";
import type {} from "remark-rehype";
import rehypeRaw from "rehype-raw";
import { unified } from "unified";

export type PasteTargetType = "tex" | "md";

interface InlineState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  code: boolean;
  sup: boolean;
  sub: boolean;
  inLink: boolean;
  inHeading: boolean;
}

interface TableCellData {
  text: string;
  isHeader: boolean;
  align: ColumnAlign;
}

interface TableRowData {
  cells: TableCellData[];
  isHeader: boolean;
}

interface HtmlInspection {
  hasTextOutsideCode: boolean;
  hasSemanticProseBlock: boolean;
  hasRichInlineOutsideCode: boolean;
  hasInlineCodeInProse: boolean;
}

type ColumnAlign = "left" | "center" | "right";
type NodeContent = RootContent | ElementContent;

const BR_SENTINEL = "\u0000BR\u0000";
const CODE_SPACE_SENTINEL = "\u0000SP\u0000";

const IGNORED_TAGS = new Set([
  "head",
  "meta",
  "title",
  "style",
  "script",
  "noscript",
  "link",
  "xml",
  "template",
  "iframe",
  "object",
  "embed",
  "svg",
  "canvas",
  "audio",
  "video",
  "button",
  "input",
  "select",
  "textarea",
  "colgroup",
  "col",
]);

const HEADING_LEVELS: Record<string, number> = {
  h1: 1,
  h2: 2,
  h3: 3,
  h4: 4,
  h5: 5,
  h6: 6,
};

const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "dd",
  "details",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "ul",
]);

const INLINE_CODE_TAGS = new Set(["code", "kbd", "samp", "tt"]);

const INLINE_STYLE_CONTAINER_TAGS = new Set([
  "span",
  "font",
  "b",
  "strong",
  "i",
  "em",
  "u",
  "ins",
  "s",
  "strike",
  "del",
  "sub",
  "sup",
  "a",
  "small",
  "mark",
  "cite",
  "var",
]);

const MONOSPACE_FONT_PATTERN =
  /\b(?:monospace|ui-monospace|courier(?:\s+new)?|consolas|menlo|monaco|fira\s*code|jetbrains\s*mono|source\s*code\s*pro|roboto\s*mono|dejavu\s*sans\s*mono|liberation\s*mono|sf\s*mono|sfmono|lucida\s*console|ubuntu\s*mono|inconsolata|hack|cascadia(?:\s+(?:code|mono))?|droid\s*sans\s*mono|andale\s*mono|pt\s*mono)\b/i;

const VALID_LINK_PROTOCOL = /^(?:https?:\/\/|mailto:)/i;

const RAW_LATEX_PATTERN =
  /\\(?:documentclass|usepackage|RequirePackage|begin|end|section|subsection|subsubsection|paragraph|chapter|part|textbf|textit|emph|underline|sout|texttt|href|url|includegraphics|caption|label|ref|cite|newcommand|renewcommand|item)\b/;

const EMPTY_INLINE: InlineState = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  code: false,
  sup: false,
  sub: false,
  inLink: false,
  inHeading: false,
};

const htmlParser = unified().use(rehypeRaw);

export function pasteTargetType(filePath: string): PasteTargetType | null {
  if (isTexFile(filePath)) return "tex";
  if (isMarkdownFile(filePath)) return "md";
  return null;
}

function parseHtml(html: string): Root {
  return htmlParser.runSync({
    type: "root",
    children: [{ type: "raw", value: html }],
  });
}

function parseStyle(node: Element): Map<string, string> {
  const result = new Map<string, string>();
  const raw = node.properties.style;
  if (typeof raw !== "string" || !raw.trim()) return result;
  for (const part of raw.split(";")) {
    const colon = part.indexOf(":");
    if (colon === -1) continue;
    const key = part.slice(0, colon).trim().toLowerCase();
    const value = part
      .slice(colon + 1)
      .replace(/!important\s*$/i, "")
      .trim()
      .toLowerCase();
    if (key && value) result.set(key, value);
  }
  return result;
}

function stringProperty(node: Element, name: string): string {
  const value = node.properties[name];
  return typeof value === "string" ? value : "";
}

function classNamesOf(node: Element): string[] {
  const value = node.properties.className;
  if (Array.isArray(value)) return value.map(String);
  return [];
}

function isGoogleDocsWrapper(node: Element): boolean {
  return node.tagName === "b" && stringProperty(node, "id").startsWith("docs-internal-guid-");
}

function parseFontWeight(value: string | undefined): "bold" | "normal" | null {
  if (!value) return null;
  if (value === "bold" || value === "bolder") return "bold";
  if (value === "normal" || value === "lighter") return "normal";
  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric > 0) return numeric >= 600 ? "bold" : "normal";
  return null;
}

function parseFontStyle(value: string | undefined): "italic" | "normal" | null {
  if (!value) return null;
  if (value === "italic" || value === "oblique" || value.startsWith("oblique ")) return "italic";
  if (value === "normal") return "normal";
  return null;
}

function parseTextDecoration(style: Map<string, string>): {
  underline: boolean;
  lineThrough: boolean;
  none: boolean;
} {
  const combined = `${style.get("text-decoration") ?? ""} ${style.get("text-decoration-line") ?? ""}`;
  const tokens = combined.split(/\s+/).filter(Boolean);
  const underline = tokens.includes("underline");
  const lineThrough = tokens.includes("line-through");
  const none = !underline && !lineThrough && tokens.includes("none");
  return { underline, lineThrough, none };
}

function isMonospaceFontFamily(value: string | undefined): boolean {
  return !!value && MONOSPACE_FONT_PATTERN.test(value);
}

function isPreformattedWhitespace(value: string | undefined): boolean {
  return value === "pre" || value === "pre-wrap" || value === "break-spaces";
}

function resolveInlineState(node: Element, parent: InlineState): InlineState {
  const tag = node.tagName;
  const style = parseStyle(node);
  const weight = parseFontWeight(style.get("font-weight"));
  const fontStyle = parseFontStyle(style.get("font-style"));
  const decoration = parseTextDecoration(style);
  const verticalAlign = style.get("vertical-align");

  let bold = parent.bold;
  if (isGoogleDocsWrapper(node)) {
    bold = parent.bold;
  } else if (weight === "normal") {
    bold = false;
  } else if (weight === "bold") {
    bold = true;
  } else if (tag === "b" || tag === "strong") {
    bold = true;
  }

  let italic = parent.italic;
  if (fontStyle === "normal") {
    italic = false;
  } else if (
    fontStyle === "italic" ||
    tag === "i" ||
    tag === "em" ||
    tag === "cite" ||
    tag === "var"
  ) {
    italic = true;
  }

  const inLink = parent.inLink || tag === "a";

  let underline = parent.underline;
  if (tag === "a" || inLink) {
    underline = parent.underline;
  } else if (decoration.none) {
    underline = false;
  } else if (decoration.underline || tag === "u" || tag === "ins") {
    underline = true;
  }

  let strike = parent.strike;
  if (decoration.none) {
    strike = false;
  } else if (decoration.lineThrough || tag === "s" || tag === "strike" || tag === "del") {
    strike = true;
  }

  let code = parent.code;
  if (INLINE_CODE_TAGS.has(tag)) {
    code = true;
  } else if (
    INLINE_STYLE_CONTAINER_TAGS.has(tag) &&
    isMonospaceFontFamily(style.get("font-family"))
  ) {
    code = true;
  }

  const sup = parent.sup || tag === "sup" || verticalAlign === "super";
  const sub = parent.sub || tag === "sub" || verticalAlign === "sub";

  return {
    bold,
    italic,
    underline,
    strike,
    code,
    sup,
    sub,
    inLink,
    inHeading: parent.inHeading,
  };
}

function hasBlockDescendant(nodes: readonly NodeContent[]): boolean {
  for (const node of nodes) {
    if (node.type !== "element") continue;
    if (IGNORED_TAGS.has(node.tagName)) continue;
    if (BLOCK_TAGS.has(node.tagName)) return true;
    if (hasBlockDescendant(node.children)) return true;
  }
  return false;
}

function normalizeInlineText(text: string): string {
  return text.replace(/\u00a0/g, " ").replace(/[ \t\r\n]+/g, " ");
}

function plainTextOf(nodes: readonly NodeContent[]): string {
  let out = "";
  for (const node of nodes) {
    if (node.type === "text") {
      out += normalizeInlineText(node.value);
    } else if (node.type === "element") {
      if (IGNORED_TAGS.has(node.tagName)) continue;
      if (node.tagName === "br") out += "\n";
      else out += plainTextOf(node.children);
    }
  }
  return out;
}

function rawCodeTextOf(nodes: readonly NodeContent[]): string {
  let out = "";
  for (const node of nodes) {
    if (node.type === "text") {
      out += node.value.replace(/\u00a0/g, " ");
    } else if (node.type === "element") {
      if (IGNORED_TAGS.has(node.tagName)) continue;
      if (node.tagName === "br") {
        out += "\n";
      } else if (node.tagName === "div" || node.tagName === "p") {
        const inner = rawCodeTextOf(node.children);
        if (out && !out.endsWith("\n")) out += "\n";
        out += inner;
        if (!out.endsWith("\n")) out += "\n";
      } else {
        out += rawCodeTextOf(node.children);
      }
    }
  }
  return out;
}

function detectCodeLanguage(preNode: Element): string {
  const candidates: string[] = [...classNamesOf(preNode)];
  for (const child of preNode.children) {
    if (child.type === "element" && child.tagName === "code") {
      candidates.push(...classNamesOf(child));
    }
  }
  for (const cls of candidates) {
    const match = /^(?:language|lang)-([a-zA-Z0-9_+#.-]+)$/.exec(cls);
    if (match?.[1]) return match[1];
  }
  return "";
}

function escapeLatex(text: string): string {
  return text.replace(/[\\{}$&%#_^~]/g, (ch) => {
    switch (ch) {
      case "\\":
        return "\\textbackslash{}";
      case "{":
        return "\\{";
      case "}":
        return "\\}";
      case "$":
        return "\\$";
      case "&":
        return "\\&";
      case "%":
        return "\\%";
      case "#":
        return "\\#";
      case "_":
        return "\\_";
      case "^":
        return "\\textasciicircum{}";
      case "~":
        return "\\textasciitilde{}";
      default:
        return ch;
    }
  });
}

function escapeLatexUrl(url: string): string {
  return url.replace(/[\\{}%#]/g, (ch) => {
    switch (ch) {
      case "\\":
        return "\\textbackslash{}";
      case "{":
        return "\\{";
      case "}":
        return "\\}";
      case "%":
        return "\\%";
      case "#":
        return "\\#";
      default:
        return ch;
    }
  });
}

function escapeMarkdownText(text: string): string {
  return text.replace(/[\\*`[\]~<_&]/g, (ch) => `\\${ch}`);
}

function wrapInline(content: string, wrap: (core: string) => string): string {
  if (!content.trim()) return content;
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(content);
  if (!match) return wrap(content);
  const leading = match[1] ?? "";
  const core = match[2] ?? "";
  const trailing = match[3] ?? "";
  return `${leading}${wrap(core)}${trailing}`;
}

function formatMarkdownInlineCode(raw: string): string {
  if (!raw) return "";
  let longest = 0;
  for (const match of raw.matchAll(/`+/g)) {
    if (match[0].length > longest) longest = match[0].length;
  }
  const fence = "`".repeat(longest + 1);
  const needsPadding =
    raw.startsWith("`") ||
    raw.endsWith("`") ||
    (raw.startsWith(" ") && raw.endsWith(" ") && raw.trim() !== "");
  return needsPadding ? `${fence} ${raw} ${fence}` : `${fence}${raw}${fence}`;
}

function protectSpaces(text: string): string {
  return text.replaceAll(" ", CODE_SPACE_SENTINEL);
}

function restoreSpaces(text: string): string {
  return text.replaceAll(CODE_SPACE_SENTINEL, " ");
}

function marksEqual(a: InlineState, b: InlineState, target: PasteTargetType): boolean {
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.strike === b.strike &&
    a.sup === b.sup &&
    a.sub === b.sub &&
    (target !== "tex" || a.underline === b.underline)
  );
}

function applyLatexMarks(content: string, added: InlineState, parent: InlineState): string {
  let out = content;
  if (added.sup && !parent.sup) out = wrapInline(out, (core) => `\\textsuperscript{${core}}`);
  if (added.sub && !parent.sub) out = wrapInline(out, (core) => `\\textsubscript{${core}}`);
  if (added.strike && !parent.strike) out = wrapInline(out, (core) => `\\sout{${core}}`);
  if (added.underline && !parent.underline) out = wrapInline(out, (core) => `\\underline{${core}}`);
  if (added.italic && !parent.italic) out = wrapInline(out, (core) => `\\textit{${core}}`);
  if (added.bold && !parent.bold) out = wrapInline(out, (core) => `\\textbf{${core}}`);
  return out;
}

function applyMarkdownMarks(content: string, added: InlineState, parent: InlineState): string {
  let out = content;
  if (added.sup && !parent.sup) out = wrapInline(out, (core) => `<sup>${core}</sup>`);
  if (added.sub && !parent.sub) out = wrapInline(out, (core) => `<sub>${core}</sub>`);
  if (added.strike && !parent.strike) out = wrapInline(out, (core) => `~~${core}~~`);
  if (added.italic && !parent.italic) out = wrapInline(out, (core) => `*${core}*`);
  if (added.bold && !parent.bold) out = wrapInline(out, (core) => `**${core}**`);
  return out;
}

function applyMarks(
  content: string,
  added: InlineState,
  parent: InlineState,
  target: PasteTargetType,
): string {
  return target === "tex"
    ? applyLatexMarks(content, added, parent)
    : applyMarkdownMarks(content, added, parent);
}

function finalizeParagraphLines(raw: string, lineBreak: string): string {
  const collapse = (line: string) => restoreSpaces(line.replace(/[ \t]{2,}/g, " ").trim());
  if (!raw.includes(BR_SENTINEL)) return collapse(raw);
  const segments = raw.split(BR_SENTINEL).map(collapse);
  const paragraphs: string[] = [];
  let currentLines: string[] = [];
  let emptyRun = 0;

  for (const segment of segments) {
    if (segment === "") {
      emptyRun++;
      if (emptyRun >= 1 && currentLines.length > 0) {
        paragraphs.push(currentLines.join(lineBreak));
        currentLines = [];
      }
      continue;
    }
    emptyRun = 0;
    currentLines.push(segment);
  }
  if (currentLines.length > 0) paragraphs.push(currentLines.join(lineBreak));
  return paragraphs.join("\n\n");
}

function cellAlign(cell: Element): ColumnAlign {
  const style = parseStyle(cell);
  const raw = style.get("text-align") ?? stringProperty(cell, "align").trim().toLowerCase();
  if (raw === "center") return "center";
  if (raw === "right" || raw === "end") return "right";
  return "left";
}

function parseSpan(cell: Element, attr: "rowSpan" | "colSpan"): number {
  const raw = cell.properties[attr] ?? cell.properties[attr.toLowerCase()];
  const parsed = typeof raw === "number" ? raw : Number(typeof raw === "string" ? raw : "");
  return Number.isInteger(parsed) && parsed > 1 ? Math.min(parsed, 50) : 1;
}

function extractTableRows(tableNode: Element, target: PasteTargetType): TableRowData[] {
  const rows: TableRowData[] = [];
  const occupied: boolean[][] = [];

  function occupy(rowIdx: number, colIdx: number) {
    let row = occupied[rowIdx];
    if (!row) {
      row = [];
      occupied[rowIdx] = row;
    }
    row[colIdx] = true;
  }

  function isOccupied(rowIdx: number, colIdx: number): boolean {
    return occupied[rowIdx]?.[colIdx] === true;
  }

  function collectRow(trNode: Element, inThead: boolean) {
    const rowIdx = rows.length;
    const cells: TableCellData[] = [];
    let colIdx = 0;
    let sawCell = false;

    for (const child of trNode.children) {
      if (child.type !== "element") continue;
      if (child.tagName !== "td" && child.tagName !== "th") continue;
      sawCell = true;

      while (isOccupied(rowIdx, colIdx)) {
        cells.push({ text: "", isHeader: inThead, align: "left" });
        colIdx++;
      }

      const isHeader = child.tagName === "th";
      const align = cellAlign(child);
      const rowSpan = parseSpan(child, "rowSpan");
      const colSpan = parseSpan(child, "colSpan");
      const cellState: InlineState =
        target === "tex" && isHeader ? { ...EMPTY_INLINE, bold: true } : EMPTY_INLINE;
      const inner = restoreSpaces(
        renderInlineChildren(child.children, target, cellState)
          .replaceAll(BR_SENTINEL, " ")
          .replace(/\s+/g, " ")
          .trim(),
      );
      const text = target === "md" ? inner.replace(/\|/g, "\\|") : inner;

      for (let r = 0; r < rowSpan; r++) {
        for (let c = 0; c < colSpan; c++) {
          occupy(rowIdx + r, colIdx + c);
        }
      }

      cells.push({ text, isHeader, align });
      for (let c = 1; c < colSpan; c++) {
        cells.push({ text: "", isHeader, align });
      }
      colIdx += colSpan;
    }

    if (!sawCell) return;
    while (isOccupied(rowIdx, colIdx)) {
      cells.push({ text: "", isHeader: inThead, align: "left" });
      colIdx++;
    }
    rows.push({
      cells,
      isHeader: inThead || cells.every((cell) => cell.isHeader),
    });
  }

  for (const child of tableNode.children) {
    if (child.type !== "element") continue;
    if (child.tagName === "tr") {
      collectRow(child, false);
    } else if (
      child.tagName === "thead" ||
      child.tagName === "tbody" ||
      child.tagName === "tfoot"
    ) {
      const inThead = child.tagName === "thead";
      for (const rowChild of child.children) {
        if (rowChild.type === "element" && rowChild.tagName === "tr") {
          collectRow(rowChild, inThead);
        }
      }
    }
  }

  return rows;
}

function renderLatexTable(tableNode: Element): string {
  const rows = extractTableRows(tableNode, "tex");
  if (rows.length === 0) return "";
  const colCount = Math.max(...rows.map((row) => row.cells.length));
  if (colCount === 0) return "";

  const alignments: ColumnAlign[] = Array.from({ length: colCount }, (_, colIndex) => {
    for (const row of rows) {
      const align = row.cells[colIndex]?.align;
      if (align && align !== "left") return align;
    }
    return "left";
  });
  const colSpec = alignments
    .map((align) => (align === "center" ? "c" : align === "right" ? "r" : "l"))
    .join("");

  const lines: string[] = [`\\begin{tabular}{${colSpec}}`, "\\hline"];
  rows.forEach((row, index) => {
    const padded = Array.from({ length: colCount }, (_, i) => row.cells[i]?.text ?? "");
    lines.push(`${padded.join(" & ")} \\\\`);
    if (row.isHeader && (index === rows.length - 1 || !rows[index + 1]?.isHeader)) {
      lines.push("\\hline");
    }
  });
  if (lines.at(-1) !== "\\hline") lines.push("\\hline");
  lines.push("\\end{tabular}");
  return lines.join("\n");
}

function renderMarkdownTable(tableNode: Element): string {
  const rows = extractTableRows(tableNode, "md");
  if (rows.length === 0) return "";
  const colCount = Math.max(...rows.map((row) => row.cells.length));
  if (colCount === 0) return "";

  const alignments: ColumnAlign[] = Array.from({ length: colCount }, (_, colIndex) => {
    for (const row of rows) {
      const align = row.cells[colIndex]?.align;
      if (align && align !== "left") return align;
    }
    return "left";
  });

  const formatRow = (row: TableRowData) => {
    const padded = Array.from({ length: colCount }, (_, i) => row.cells[i]?.text ?? "");
    return `| ${padded.join(" | ")} |`;
  };

  const separator = `| ${alignments
    .map((align) => (align === "center" ? ":---:" : align === "right" ? "---:" : "---"))
    .join(" | ")} |`;

  const lines = [formatRow(rows[0]!), separator, ...rows.slice(1).map(formatRow)];
  return lines.join("\n");
}

interface InlineSegmentToken {
  kind: "segment";
  text: string;
  state: InlineState;
}

interface InlineCodeToken {
  kind: "code";
  raw: string;
  state: InlineState;
}

interface InlineRawToken {
  kind: "raw";
  text: string;
}

interface InlineBrToken {
  kind: "br";
}

type InlineToken = InlineSegmentToken | InlineCodeToken | InlineRawToken | InlineBrToken;

function hasDescendantMarkReset(
  nodes: readonly NodeContent[],
  parent: InlineState,
  target: PasteTargetType,
): boolean {
  for (const node of nodes) {
    if (node.type !== "element") continue;
    if (IGNORED_TAGS.has(node.tagName)) continue;
    const next = resolveInlineState(node, parent);
    if (
      (parent.bold && !next.bold) ||
      (parent.italic && !next.italic) ||
      (parent.strike && !next.strike) ||
      (parent.sup && !next.sup) ||
      (parent.sub && !next.sub) ||
      (target === "tex" && parent.underline && !next.underline)
    ) {
      return true;
    }
    if (hasDescendantMarkReset(node.children, next, target)) return true;
  }
  return false;
}

function renderLink(node: Element, target: PasteTargetType, state: InlineState): string {
  const href = stringProperty(node, "href").trim();
  const nextState = resolveInlineState(node, state);
  if (!VALID_LINK_PROTOCOL.test(href)) {
    return renderInlineChildren(node.children, target, nextState);
  }

  const plainLabel = plainTextOf(node.children).trim();
  const splitInside = hasDescendantMarkReset(node.children, nextState, target);
  const innerState: InlineState = splitInside
    ? nextState
    : { ...EMPTY_INLINE, inLink: true, inHeading: nextState.inHeading };
  const rendered = renderInlineChildren(node.children, target, innerState);
  const trimmedRendered = rendered.trim();
  const wrapState = splitInside ? EMPTY_INLINE : nextState;

  if (target === "tex") {
    const escapedUrl = escapeLatexUrl(href);
    const wrapLink = (core: string) => {
      if (!core || plainLabel === href) return `\\url{${escapedUrl}}`;
      return `\\href{${escapedUrl}}{${core}}`;
    };
    const linked = trimmedRendered ? wrapInline(rendered, wrapLink) : `\\url{${escapedUrl}}`;
    return applyMarks(linked, wrapState, EMPTY_INLINE, target);
  }

  const dest = /[\s()]/.test(href) ? `<${href}>` : href;
  const wrapLink = (core: string) => {
    if (!core || plainLabel === href) return `<${href}>`;
    return `[${core}](${dest})`;
  };
  const linked = trimmedRendered ? wrapInline(rendered, wrapLink) : `<${href}>`;
  return applyMarks(linked, wrapState, EMPTY_INLINE, target);
}

function collectInlineTokens(
  nodes: readonly NodeContent[],
  target: PasteTargetType,
  state: InlineState,
  tokens: InlineToken[],
): void {
  for (const node of nodes) {
    if (node.type === "text") {
      const normalized = normalizeInlineText(node.value);
      if (!normalized) continue;
      const escaped = target === "tex" ? escapeLatex(normalized) : escapeMarkdownText(normalized);
      tokens.push({ kind: "segment", text: escaped, state });
      continue;
    }
    if (node.type !== "element") continue;
    if (IGNORED_TAGS.has(node.tagName)) continue;
    if (node.tagName === "br") {
      tokens.push({ kind: "br" });
      continue;
    }
    if (node.tagName === "a") {
      const linked = renderLink(node, target, state);
      if (linked) tokens.push({ kind: "raw", text: linked });
      continue;
    }

    const nextState = resolveInlineState(node, state);

    if (nextState.code && !state.code) {
      const raw = rawCodeTextOf(node.children).replace(/[\r\n]+/g, " ");
      if (!raw.trim()) {
        if (raw) tokens.push({ kind: "segment", text: raw, state });
        continue;
      }
      tokens.push({ kind: "code", raw, state: nextState });
      continue;
    }

    if (BLOCK_TAGS.has(node.tagName)) {
      tokens.push({ kind: "raw", text: " " });
      collectInlineTokens(node.children, target, nextState, tokens);
      tokens.push({ kind: "raw", text: " " });
      continue;
    }

    collectInlineTokens(node.children, target, nextState, tokens);
  }
}

function renderCodeToken(token: InlineCodeToken, target: PasteTargetType): string {
  const formatted =
    target === "tex"
      ? wrapInline(token.raw, (core) => `\\texttt{${protectSpaces(escapeLatex(core))}}`)
      : wrapInline(token.raw, (core) => protectSpaces(formatMarkdownInlineCode(core)));
  return applyMarks(formatted, token.state, EMPTY_INLINE, target);
}

function renderInlineChildren(
  nodes: readonly NodeContent[],
  target: PasteTargetType,
  state: InlineState,
): string {
  const tokens: InlineToken[] = [];
  collectInlineTokens(nodes, target, state, tokens);

  const merged: InlineToken[] = [];
  for (const token of tokens) {
    const prev = merged.at(-1);
    if (
      token.kind === "segment" &&
      prev?.kind === "segment" &&
      marksEqual(prev.state, token.state, target)
    ) {
      prev.text += token.text;
    } else if (
      token.kind === "code" &&
      prev?.kind === "code" &&
      marksEqual(prev.state, token.state, target)
    ) {
      prev.raw += token.raw;
    } else {
      merged.push(token);
    }
  }

  let out = "";
  for (const token of merged) {
    if (token.kind === "br") {
      out += BR_SENTINEL;
    } else if (token.kind === "raw") {
      out += token.text;
    } else if (token.kind === "code") {
      out += renderCodeToken(token, target);
    } else {
      out += applyMarks(token.text, token.state, EMPTY_INLINE, target);
    }
  }
  return out;
}

function renderHeading(node: Element, level: number, target: PasteTargetType): string {
  const headingState: InlineState = { ...EMPTY_INLINE, inHeading: true };
  const content = restoreSpaces(
    renderInlineChildren(node.children, target, headingState)
      .replaceAll(BR_SENTINEL, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
  if (!content) return "";
  if (target === "md") return `${"#".repeat(Math.min(Math.max(level, 1), 6))} ${content}`;
  switch (level) {
    case 1:
      return `\\section{${content}}`;
    case 2:
      return `\\subsection{${content}}`;
    case 3:
      return `\\subsubsection{${content}}`;
    case 4:
      return `\\paragraph{${content}}`;
    default:
      return `\\subparagraph{${content}}`;
  }
}

function renderCodeBlock(node: Element, target: PasteTargetType): string {
  const raw = rawCodeTextOf(node.children)
    .replace(/^\r?\n/, "")
    .replace(/\r?\n$/, "");
  if (!raw.trim()) return "";
  if (target === "tex") {
    return `\\begin{verbatim}\n${raw}\n\\end{verbatim}`;
  }
  let longest = 2;
  for (const match of raw.matchAll(/`+/g)) {
    if (match[0].length > longest) longest = match[0].length;
  }
  const fence = "`".repeat(longest + 1);
  const lang = detectCodeLanguage(node);
  return `${fence}${lang}\n${raw}\n${fence}`;
}

function renderBlockquote(node: Element, target: PasteTargetType, state: InlineState): string {
  const inner = renderBlocks(node.children, target, state, 0);
  if (!inner) return "";
  if (target === "tex") {
    return `\\begin{quote}\n${inner}\n\\end{quote}`;
  }
  return inner
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
}

function indentLines(text: string, prefix: string): string {
  return text
    .split("\n")
    .map((line) => (line ? `${prefix}${line}` : ""))
    .join("\n");
}

interface ListItemPart {
  kind: "inline" | "list" | "block";
  text: string;
}

function renderListItemParts(
  liNode: Element,
  target: PasteTargetType,
  state: InlineState,
  listDepth: number,
  orderedDepth: number,
): ListItemPart[] {
  const inlineChunks: NodeContent[] = [];
  const parts: ListItemPart[] = [];

  function flushInline() {
    if (inlineChunks.length === 0) return;
    const raw = renderInlineChildren(inlineChunks, target, state);
    inlineChunks.length = 0;
    const finalized = finalizeParagraphLines(raw, target === "tex" ? " \\\\\n" : "  \n");
    if (finalized) parts.push({ kind: "inline", text: finalized });
  }

  for (const child of liNode.children) {
    if (child.type === "element" && (child.tagName === "ul" || child.tagName === "ol")) {
      flushInline();
      const renderedNested = renderList(child, target, state, listDepth + 1, orderedDepth);
      if (renderedNested) parts.push({ kind: "list", text: renderedNested });
    } else if (child.type === "element" && (child.tagName === "p" || child.tagName === "div")) {
      flushInline();
      const inner = renderBlocks([child], target, state, listDepth + 1);
      if (inner) parts.push({ kind: "inline", text: inner });
    } else if (child.type === "element" && BLOCK_TAGS.has(child.tagName)) {
      flushInline();
      const inner = renderBlocks([child], target, state, listDepth + 1);
      if (inner) parts.push({ kind: "block", text: inner });
    } else {
      inlineChunks.push(child);
    }
  }

  flushInline();
  return parts;
}

const LATEX_ENUM_COUNTERS = ["enumi", "enumii", "enumiii", "enumiv"] as const;

function renderList(
  listNode: Element,
  target: PasteTargetType,
  state: InlineState,
  depth: number,
  orderedDepth = 0,
): string {
  const ordered = listNode.tagName === "ol";
  const nextOrderedDepth = ordered ? orderedDepth + 1 : orderedDepth;
  const rawStart = listNode.properties.start;
  const startAttr =
    typeof rawStart === "number" ? rawStart : Number(typeof rawStart === "string" ? rawStart : "");
  const start = Number.isInteger(startAttr) && startAttr > 0 ? startAttr : 1;

  if (target === "tex") {
    const env = ordered ? "enumerate" : "itemize";
    const outerIndent = "  ".repeat(depth);
    const itemIndent = "  ".repeat(depth + 1);
    const contIndent = `${itemIndent}  `;
    const lines: string[] = [`${outerIndent}\\begin{${env}}`];
    if (ordered && start > 1) {
      const counter = LATEX_ENUM_COUNTERS[Math.min(orderedDepth, LATEX_ENUM_COUNTERS.length - 1)]!;
      lines.push(`${itemIndent}\\setcounter{${counter}}{${start - 1}}`);
    }
    let hasItems = false;

    for (const child of listNode.children) {
      if (child.type !== "element") continue;
      if (child.tagName === "li") {
        const parts = renderListItemParts(child, target, state, depth, nextOrderedDepth);
        if (parts.length === 0) continue;
        hasItems = true;
        const first = parts[0]!;
        if (first.kind === "inline") {
          const itemLines = first.text.split("\n");
          lines.push(`${itemIndent}\\item ${itemLines[0]}`);
          for (const extra of itemLines.slice(1)) {
            lines.push(extra ? `${contIndent}${extra}` : "");
          }
        } else {
          lines.push(`${itemIndent}\\item`);
          lines.push(first.kind === "list" ? first.text : indentLines(first.text, contIndent));
        }
        for (let i = 1; i < parts.length; i++) {
          const prev = parts[i - 1]!;
          const part = parts[i]!;
          if (part.kind === "list") {
            lines.push(part.text);
          } else {
            if (prev.kind === "inline") lines.push("");
            lines.push(indentLines(part.text, contIndent));
          }
        }
      } else if (child.tagName === "ul" || child.tagName === "ol") {
        const sub = renderList(child, target, state, depth + 1, nextOrderedDepth);
        if (sub) {
          hasItems = true;
          lines.push(sub);
        }
      }
    }

    if (!hasItems) return "";
    lines.push(`${outerIndent}\\end{${env}}`);
    return lines.join("\n");
  }

  const lines: string[] = [];
  let itemIndex = start;

  for (const child of listNode.children) {
    if (child.type !== "element") continue;
    if (child.tagName === "li") {
      const parts = renderListItemParts(child, target, state, depth, nextOrderedDepth);
      if (parts.length === 0) continue;
      const marker = ordered ? `${itemIndex}. ` : "- ";
      itemIndex++;
      const contIndent = " ".repeat(marker.length);
      const first = parts[0]!;
      if (first.kind === "inline") {
        const itemLines = first.text.split("\n");
        lines.push(`${marker}${itemLines[0]}`);
        for (const extra of itemLines.slice(1)) {
          lines.push(extra ? `${contIndent}${extra}` : "");
        }
      } else {
        lines.push(marker.trimEnd());
        lines.push(indentLines(first.text, contIndent));
      }
      for (let i = 1; i < parts.length; i++) {
        const part = parts[i]!;
        if (part.kind === "inline") lines.push("");
        lines.push(indentLines(part.text, contIndent));
      }
    } else if (child.tagName === "ul" || child.tagName === "ol") {
      const sub = renderList(child, target, state, depth + 1);
      if (sub) lines.push(indentLines(sub, ordered ? "   " : "  "));
    }
  }

  return lines.join("\n");
}

function renderBlocks(
  nodes: readonly NodeContent[],
  target: PasteTargetType,
  state: InlineState,
  listDepth: number,
): string {
  const blocks: string[] = [];
  const inlineBuffer: NodeContent[] = [];

  function flushInlineBuffer() {
    if (inlineBuffer.length === 0) return;
    const raw = renderInlineChildren(inlineBuffer, target, state);
    inlineBuffer.length = 0;
    const finalized = finalizeParagraphLines(raw, target === "tex" ? " \\\\\n" : "  \n");
    if (finalized) blocks.push(finalized);
  }

  for (const node of nodes) {
    if (node.type === "text") {
      if (inlineBuffer.length === 0 && !node.value.trim()) continue;
      inlineBuffer.push(node);
      continue;
    }
    if (node.type !== "element") continue;
    if (IGNORED_TAGS.has(node.tagName)) continue;

    const tag = node.tagName;
    const headingLevel = HEADING_LEVELS[tag];
    if (headingLevel !== undefined) {
      flushInlineBuffer();
      const heading = renderHeading(node, headingLevel, target);
      if (heading) blocks.push(heading);
      continue;
    }

    if (tag === "ul" || tag === "ol") {
      flushInlineBuffer();
      const list = renderList(node, target, state, listDepth);
      if (list) blocks.push(list);
      continue;
    }

    if (tag === "blockquote") {
      flushInlineBuffer();
      const quote = renderBlockquote(node, target, state);
      if (quote) blocks.push(quote);
      continue;
    }

    if (tag === "pre") {
      flushInlineBuffer();
      const codeBlock = renderCodeBlock(node, target);
      if (codeBlock) blocks.push(codeBlock);
      continue;
    }

    if (tag === "table") {
      flushInlineBuffer();
      const table = target === "tex" ? renderLatexTable(node) : renderMarkdownTable(node);
      if (table) blocks.push(table);
      continue;
    }

    if (tag === "hr") {
      flushInlineBuffer();
      blocks.push(target === "tex" ? "\\noindent\\rule{\\linewidth}{0.4pt}" : "---");
      continue;
    }

    if (BLOCK_TAGS.has(tag)) {
      flushInlineBuffer();
      const nextState = resolveInlineState(node, state);
      if (hasBlockDescendant(node.children)) {
        const inner = renderBlocks(node.children, target, nextState, listDepth);
        if (inner) blocks.push(inner);
      } else {
        const raw = renderInlineChildren(node.children, target, nextState);
        const finalized = finalizeParagraphLines(raw, target === "tex" ? " \\\\\n" : "  \n");
        if (finalized) blocks.push(finalized);
      }
      continue;
    }

    if (hasBlockDescendant(node.children)) {
      flushInlineBuffer();
      const nextState = resolveInlineState(node, state);
      const inner = renderBlocks(node.children, target, nextState, listDepth);
      if (inner) blocks.push(inner);
      continue;
    }

    inlineBuffer.push(node);
  }

  flushInlineBuffer();
  return blocks.join("\n\n");
}

function convertRootToTarget(root: Root, target: PasteTargetType): string | null {
  const result = renderBlocks(root.children, target, EMPTY_INLINE, 0).trim();
  return result || null;
}

export function convertHtmlToLatex(html: string): string | null {
  if (!html.trim()) return null;
  return convertRootToTarget(parseHtml(html), "tex");
}

export function convertHtmlToMarkdown(html: string): string | null {
  if (!html.trim()) return null;
  return convertRootToTarget(parseHtml(html), "md");
}

export function convertHtmlToTarget(html: string, target: PasteTargetType): string | null {
  if (!html.trim()) return null;
  return convertRootToTarget(parseHtml(html), target);
}

function isCodeWrapperElement(node: Element): boolean {
  const tag = node.tagName;
  if (tag === "pre" || INLINE_CODE_TAGS.has(tag)) return true;
  if (HEADING_LEVELS[tag] !== undefined || tag === "ul" || tag === "ol" || tag === "table") {
    return false;
  }
  const style = parseStyle(node);
  if (isPreformattedWhitespace(style.get("white-space"))) return true;
  if (tag === "div" && isMonospaceFontFamily(style.get("font-family"))) return true;
  return false;
}

function inspectHtml(root: Root, target: PasteTargetType): HtmlInspection {
  const info: HtmlInspection = {
    hasTextOutsideCode: false,
    hasSemanticProseBlock: false,
    hasRichInlineOutsideCode: false,
    hasInlineCodeInProse: false,
  };

  function walk(
    nodes: readonly NodeContent[],
    state: InlineState,
    inCodeContainer: boolean,
    inPre: boolean,
  ) {
    for (const node of nodes) {
      if (node.type === "text") {
        if (!node.value.trim()) continue;
        if (!inCodeContainer) {
          info.hasTextOutsideCode = true;
          if (
            state.bold ||
            state.italic ||
            state.strike ||
            state.sup ||
            state.sub ||
            (target === "tex" && state.underline)
          ) {
            info.hasRichInlineOutsideCode = true;
          }
        } else if (!inPre && state.code) {
          info.hasInlineCodeInProse = true;
        }
        continue;
      }

      if (node.type !== "element") continue;
      if (IGNORED_TAGS.has(node.tagName)) continue;

      const tag = node.tagName;
      const nextInPre = inPre || tag === "pre";
      const nextInCode = inCodeContainer || isCodeWrapperElement(node);

      if (HEADING_LEVELS[tag] !== undefined) {
        if (plainTextOf(node.children).trim()) {
          info.hasSemanticProseBlock = true;
          info.hasTextOutsideCode = true;
        }
        continue;
      }

      if (tag === "ul" || tag === "ol" || tag === "table" || tag === "blockquote") {
        if (plainTextOf(node.children).trim()) {
          info.hasSemanticProseBlock = true;
          info.hasTextOutsideCode = true;
        }
        continue;
      }

      if (tag === "a") {
        const href = stringProperty(node, "href").trim();
        if (VALID_LINK_PROTOCOL.test(href) && plainTextOf(node.children).trim()) {
          info.hasSemanticProseBlock = true;
          info.hasTextOutsideCode = true;
        }
      }

      const nextState = resolveInlineState(node, state);
      const inlineCodeHere = !inPre && !inCodeContainer && nextState.code;
      walk(node.children, nextState, nextInCode || inlineCodeHere, nextInPre);
    }
  }

  walk(root.children, EMPTY_INLINE, false, false);
  return info;
}

function normalizeCompare(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\u00a0/g, " ")
    .trim();
}

export function shouldAutoFormatPaste(
  html: string,
  plainText: string,
  target: PasteTargetType,
): boolean {
  if (!html.trim()) return false;
  if (RAW_LATEX_PATTERN.test(plainText)) return false;

  const root = parseHtml(html);
  const info = inspectHtml(root, target);
  if (!info.hasTextOutsideCode) return false;
  if (!info.hasSemanticProseBlock && !info.hasRichInlineOutsideCode && !info.hasInlineCodeInProse) {
    return false;
  }

  const converted = convertRootToTarget(root, target);
  if (!converted) return false;
  if (plainText && normalizeCompare(converted) === normalizeCompare(plainText)) return false;
  return true;
}
