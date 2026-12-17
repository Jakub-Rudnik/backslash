import { isMarkdownFile } from "@backslash/shared";
import type { Element, Root } from "hast";
import type { Schema } from "hast-util-sanitize";
import latex from "highlight.js/lib/languages/latex";
import { common } from "lowlight";
import type { Root as MdastRoot } from "mdast";
import { toString } from "mdast-util-to-string";
import rehypeHighlight from "rehype-highlight";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { visit } from "unist-util-visit";

export interface MarkdownHeading {
  level: number;
  title: string;
  line: number;
}

export interface RenderMarkdownOptions {
  filePath?: string;
  projectPaths?: Iterable<string>;
}

export interface RenderedMarkdown {
  tree: Root;
  headings: MarkdownHeading[];
  imagePaths: string[];
}

const CLOBBER_PREFIX = "user-content-";
const SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

const SANITIZE_SCHEMA: Schema = {
  allowComments: false,
  allowDoctypes: false,
  ancestors: {
    input: ["li"],
    summary: ["details"],
    tbody: ["table"],
    td: ["table"],
    tfoot: ["table"],
    th: ["table"],
    thead: ["table"],
    tr: ["table"],
  },
  attributes: {
    a: [
      "ariaDescribedBy",
      "ariaLabel",
      "ariaLabelledBy",
      "dataFootnoteBackref",
      "dataFootnoteRef",
      ["className", "data-footnote-backref"],
      "href",
      "id",
      "title",
    ],
    code: [["className", "math-inline", "math-display", /^language-[\w+#.-]+$/]],
    details: ["open"],
    h2: [
      ["id", "footnote-label"],
      ["className", "sr-only"],
    ],
    img: ["alt", "height", "src", "title", "width"],
    input: ["checked", ["disabled", true], ["type", "checkbox"]],
    li: [["className", "task-list-item"], "id"],
    ol: [["className", "contains-task-list"], "start"],
    section: ["dataFootnotes", ["className", "footnotes"]],
    td: [["align", "left", "center", "right"], "colSpan", "rowSpan"],
    th: [["align", "left", "center", "right"], "colSpan", "rowSpan"],
    ul: [["className", "contains-task-list"]],
    "*": [],
  },
  clobber: ["ariaDescribedBy", "ariaLabelledBy", "id", "name"],
  clobberPrefix: CLOBBER_PREFIX,
  protocols: {
    href: ["http", "https", "mailto"],
    src: ["http", "https"],
  },
  required: {
    input: { disabled: true, type: "checkbox" },
  },
  strip: [
    "embed",
    "iframe",
    "math",
    "noscript",
    "object",
    "script",
    "style",
    "svg",
    "template",
    "title",
  ],
  tagNames: [
    "a",
    "blockquote",
    "br",
    "code",
    "del",
    "details",
    "em",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "hr",
    "img",
    "input",
    "kbd",
    "li",
    "ol",
    "p",
    "pre",
    "section",
    "strong",
    "sub",
    "summary",
    "sup",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "tr",
    "ul",
  ],
};

function rehypeFootnoteLinks() {
  return (tree: Root) => {
    visit(tree, "element", (node) => {
      if (node.tagName !== "a") return;
      const href = node.properties.href;
      if (typeof href !== "string") return;
      if ("dataFootnoteRef" in node.properties && href.startsWith("#fn-")) {
        node.properties.href = `#${CLOBBER_PREFIX}${href.slice(1)}`;
      } else if ("dataFootnoteBackref" in node.properties && href.startsWith("#fnref-")) {
        node.properties.href = `#${CLOBBER_PREFIX}${href.slice(1)}`;
      }
    });
  };
}

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkRehype, { allowDangerousHtml: true, clobberPrefix: "" })
  .use(rehypeRaw)
  .use(rehypeSanitize, SANITIZE_SCHEMA)
  .use(rehypeFootnoteLinks)
  .use(rehypeKatex, { strict: "ignore", trust: false, maxSize: 10 })
  .use(rehypeHighlight, {
    languages: { ...common, latex },
    aliases: { latex: ["tex"] },
    plainText: ["math", "text", "txt", "plain"],
  });

export function isExternalUrl(value: string): boolean {
  return SCHEME_PATTERN.test(value) || value.startsWith("//");
}

function isMailtoUrl(value: string): boolean {
  return value.toLowerCase().startsWith("mailto:");
}

function decodePathSegment(segment: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    decoded = segment;
  }
  if (decoded.includes("/") || decoded.includes("\\") || decoded.includes("\0")) {
    return null;
  }
  return decoded;
}

export function resolveProjectPath(rawTarget: string, filePath = ""): string | null {
  const trimmed = rawTarget.trim();
  if (!trimmed || trimmed.startsWith("#") || isExternalUrl(trimmed)) return null;

  const pathPart = trimmed.split(/[?#]/, 1)[0] ?? "";
  if (!pathPart || pathPart.endsWith("/")) return null;

  const isRootRelative = pathPart.startsWith("/");
  const stack = isRootRelative ? [] : filePath.split("/").slice(0, -1).filter(Boolean);
  const segments = (isRootRelative ? pathPart.slice(1) : pathPart).split("/");

  const lastRaw = segments.at(-1);
  const lastDecoded = lastRaw ? decodePathSegment(lastRaw) : null;
  if (lastDecoded === null || lastDecoded === "." || lastDecoded === "..") return null;

  for (const rawSegment of segments) {
    if (!rawSegment || rawSegment === ".") continue;
    const segment = decodePathSegment(rawSegment);
    if (segment === null || segment === "") return null;
    if (segment === ".") continue;
    if (segment === "..") {
      if (stack.length === 0) return null;
      stack.pop();
      continue;
    }
    stack.push(segment);
  }

  return stack.length > 0 ? stack.join("/") : null;
}

function annotateImage(
  node: Element,
  filePath: string,
  projectPaths: Set<string> | null,
  imagePaths: Set<string>,
) {
  const rawSrc = typeof node.properties.src === "string" ? node.properties.src.trim() : "";
  if (!rawSrc) {
    delete node.properties.src;
    node.properties.dataReaderImage = "missing";
    return;
  }
  if (isExternalUrl(rawSrc)) {
    node.properties.src = rawSrc;
    node.properties.dataReaderImage = "external";
    return;
  }
  const resolved = resolveProjectPath(rawSrc, filePath);
  if (resolved === null || (projectPaths !== null && !projectPaths.has(resolved))) {
    delete node.properties.src;
    node.properties.dataReaderImage = "missing";
    node.properties.dataReaderPath = resolved ?? rawSrc;
    return;
  }
  node.properties.src = resolved;
  node.properties.dataReaderImage = "project";
  node.properties.dataReaderPath = resolved;
  imagePaths.add(resolved);
}

function annotateLink(node: Element, filePath: string, projectPaths: Set<string> | null) {
  const rawHref = typeof node.properties.href === "string" ? node.properties.href.trim() : "";
  if (!rawHref) {
    delete node.properties.href;
    return;
  }
  if (rawHref.startsWith("#")) {
    node.properties.href = rawHref;
    node.properties.dataReaderLink = "anchor";
    return;
  }
  if (isExternalUrl(rawHref)) {
    node.properties.href = rawHref;
    node.properties.dataReaderLink = "external";
    node.properties.rel = ["noopener", "noreferrer"];
    if (!isMailtoUrl(rawHref)) {
      node.properties.target = "_blank";
    }
    return;
  }
  const resolved = resolveProjectPath(rawHref, filePath);
  if (resolved !== null && isMarkdownFile(resolved)) {
    const exists = projectPaths === null || projectPaths.has(resolved);
    node.properties.dataReaderPath = resolved;
    if (exists) {
      node.properties.href = resolved;
      node.properties.dataReaderLink = "markdown";
    } else {
      delete node.properties.href;
      node.properties.dataReaderLink = "missing";
    }
    return;
  }
  delete node.properties.href;
  node.properties.dataReaderLink = "unresolved";
  if (resolved !== null) {
    node.properties.dataReaderPath = resolved;
  }
}

function annotateTargets(tree: Root, options?: RenderMarkdownOptions): string[] {
  const filePath = options?.filePath ?? "";
  const projectPaths = options?.projectPaths ? new Set(options.projectPaths) : null;
  const imagePaths = new Set<string>();

  visit(tree, "element", (node) => {
    if (node.tagName === "img") {
      annotateImage(node, filePath, projectPaths, imagePaths);
    } else if (node.tagName === "a") {
      annotateLink(node, filePath, projectPaths);
    }
  });

  return [...imagePaths];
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
  return headingsOf(processor.parse(source));
}

export function renderMarkdown(source: string, options?: RenderMarkdownOptions): RenderedMarkdown {
  const mdast = processor.parse(source);
  const headings = headingsOf(mdast);
  const tree = processor.runSync(mdast);
  const imagePaths = annotateTargets(tree, options);
  return {
    tree,
    headings,
    imagePaths,
  };
}
