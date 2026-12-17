import { toHtml } from "hast-util-to-html";
import { describe, expect, test } from "vite-plus/test";
import { renderMarkdown } from "./render-markdown";

const html = (source: string) => toHtml(renderMarkdown(source).tree);

describe("renderMarkdown", () => {
  test("renders GFM tables, task lists, strikethrough and autolinks", () => {
    const out = html(
      [
        "| Left | Center | Right |",
        "| :--- | :----: | ----: |",
        "| a | b | c |",
        "",
        "- [ ] todo",
        "- [x] done",
        "",
        "~~old~~ and https://example.com",
      ].join("\n"),
    );

    expect(out).toContain("<table>");
    expect(out).toContain('<th align="left">Left</th>');
    expect(out).toContain('<th align="center">Center</th>');
    expect(out).toContain('<th align="right">Right</th>');
    expect(out).toContain('<ul class="contains-task-list">');
    expect(out).toContain('<input type="checkbox" disabled> todo');
    expect(out).toContain('<input type="checkbox" checked disabled> done');
    expect(out).toContain("<del>old</del>");
    expect(out).toContain('<a href="https://example.com">https://example.com</a>');
  });

  test("renders inline and display math with KaTeX without mangling angle brackets or ampersands", () => {
    const out = html(
      [
        "Inline $\\alpha < \\beta$ math.",
        "",
        "$$",
        "\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}",
        "$$",
        "",
        "Broken $\\frac{1$ still renders.",
      ].join("\n"),
    );

    expect(out).toContain('class="katex"');
    expect(out).toContain('class="katex-display"');
    expect(out).toContain('<span class="mrel">&#x3C;</span>');
    expect(out).toContain("mtable");
    expect(out).toContain('class="katex-error"');
  });

  test("highlights fenced code blocks and leaves plain blocks unhighlighted", () => {
    const out = html(
      [
        "```ts",
        "const answer: number = 42;",
        "```",
        "",
        "```latex",
        "\\section{Intro}",
        "```",
        "",
        "```",
        "plain text",
        "```",
      ].join("\n"),
    );

    expect(out).toContain("hljs-keyword");
    expect(out).toContain("hljs-number");
    expect(out).toContain("language-latex");
    expect(out).toContain("<pre><code>plain text\n</code></pre>");
  });

  test("renders footnotes with matching reference and backreference anchors", () => {
    const out = html("Claim[^1].\n\n[^1]: Supporting note.");

    expect(out).toContain('class="footnotes"');
    expect(out).toContain('href="#user-content-fn-1"');
    expect(out).toContain('id="user-content-fn-1"');
    expect(out).toContain('id="user-content-fnref-1"');
    expect(out).toContain('href="#user-content-fnref-1"');
    expect(out).toContain('aria-describedby="user-content-footnote-label"');
    expect(out).toContain('id="user-content-footnote-label"');
  });

  test("strips unsafe HTML, event handlers and dangerous URLs while keeping the README subset", () => {
    const out = html(
      [
        '<script>alert("xss")</script>',
        '<iframe src="https://evil.example">frame</iframe>',
        "<style>body { display: none; }</style>",
        '<svg onload="alert(1)"><circle r="10"/></svg>',
        '<div class="evil" style="color:red" onclick="alert(1)">unwrapped</div>',
        '<form action="https://evil.example"><input type="text" value="x"><button>Go</button></form>',
        '<a href="javascript:alert(1)" onclick="alert(2)">bad link</a>',
        '<img src="javascript:alert(1)" onerror="alert(2)">',
        '<img src="data:image/svg+xml,<svg onload=alert(1)>">',
        "",
        '<details open onclick="alert(1)"><summary onmouseover="alert(1)">More</summary>H<sub>2</sub>O and x<sup>2</sup><br><kbd>Ctrl</kbd></details>',
        '<img src="img/diagram.png" width="320" alt="diagram" onerror="alert(1)">',
        '<ul><li><input type="checkbox"> raw</li></ul>',
      ].join("\n"),
    );

    expect(out).not.toContain("<script");
    expect(out).not.toContain('alert("xss")');
    expect(out).not.toContain("<iframe");
    expect(out).not.toContain("frame");
    expect(out).not.toContain("<style");
    expect(out).not.toContain("display: none");
    expect(out).not.toContain("<svg");
    expect(out).not.toContain("<div");
    expect(out).not.toContain("<form");
    expect(out).not.toContain("<button");
    expect(out).not.toContain('type="text"');
    expect(out).not.toContain("onclick");
    expect(out).not.toContain("onerror");
    expect(out).not.toContain("onmouseover");
    expect(out).not.toContain("onload");
    expect(out).not.toContain("javascript:");
    expect(out).not.toContain("data:image");
    expect(out).not.toContain("style=");

    expect(out).toContain("<details open><summary>More</summary>");
    expect(out).toContain("H<sub>2</sub>O");
    expect(out).toContain("x<sup>2</sup>");
    expect(out).toContain("<br>");
    expect(out).toContain("<kbd>Ctrl</kbd>");
    expect(out).toContain('<img src="img/diagram.png" width="320" alt="diagram">');
    expect(out).toContain('<input type="checkbox" disabled> raw');

    const katexLink = html(
      [
        "$\\href{javascript:alert(1)}{click}$",
        '<code class="language-math math-inline">\\href{javascript:alert(1)}{x}</code>',
        '<span class="math-inline">\\href{javascript:alert(1)}{y}</span>',
      ].join("\n"),
    );
    expect(katexLink).not.toContain("<a ");
    expect(katexLink).not.toContain('href="');
    expect(katexLink).not.toContain("<script");
  });

  test("extracts headings in order with level, normalized text and line, ignoring code blocks", () => {
    const { headings } = renderMarkdown(
      [
        "# Title",
        "",
        "Paragraph.",
        "",
        "## **Bold** and `code` heading",
        "",
        "```md",
        "# Not a heading",
        "## Also ignored",
        "```",
        "",
        "    # Indented code heading",
        "",
        "### [Linked](https://example.com)   section",
        "",
        "#### H<sub>2</sub>O chemistry",
        "",
        "###### Deepest",
        "",
        "#   ",
      ].join("\n"),
    );

    expect(headings).toEqual([
      { level: 1, title: "Title", line: 1 },
      { level: 2, title: "Bold and code heading", line: 5 },
      { level: 3, title: "Linked section", line: 14 },
      { level: 4, title: "H2O chemistry", line: 16 },
      { level: 6, title: "Deepest", line: 18 },
    ]);
  });
});
