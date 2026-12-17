import type { Root } from "hast";
import type { Schema } from "hast-util-sanitize";
import latex from "highlight.js/lib/languages/latex";
import { common } from "lowlight";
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

export interface RenderedMarkdown {
  tree: Root;
  headings: MarkdownHeading[];
}

const CLOBBER_PREFIX = "user-content-";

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

export function renderMarkdown(source: string): RenderedMarkdown {
  const mdast = processor.parse(source);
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
  return {
    tree: processor.runSync(mdast),
    headings,
  };
}
