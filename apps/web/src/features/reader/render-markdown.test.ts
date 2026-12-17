import { toHtml } from "hast-util-to-html";
import { describe, expect, test } from "vite-plus/test";
import { renderMarkdown, resolveProjectPath, type RenderMarkdownOptions } from "./render-markdown";

const html = (source: string, options?: RenderMarkdownOptions) =>
  toHtml(renderMarkdown(source, options).tree);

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
    expect(out).toContain(
      '<a href="https://example.com" data-reader-link="external" rel="noopener noreferrer" target="_blank">https://example.com</a>',
    );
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
    expect(out).toContain(
      '<img src="img/diagram.png" width="320" alt="diagram" data-reader-image="project" data-reader-path="img/diagram.png">',
    );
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

  test("resolves relative, root-relative, encoded and query/hash project paths and rejects escapes", () => {
    expect(resolveProjectPath("img/a.png", "README.md")).toBe("img/a.png");
    expect(resolveProjectPath("./img/a.png", "README.md")).toBe("img/a.png");
    expect(resolveProjectPath("./a.png", "notes/x.md")).toBe("notes/a.png");
    expect(resolveProjectPath("../img/a.png", "notes/x.md")).toBe("img/a.png");
    expect(resolveProjectPath("../../img/a.png", "a/b/c.md")).toBe("img/a.png");
    expect(resolveProjectPath("/img/a.png", "notes/x.md")).toBe("img/a.png");
    expect(resolveProjectPath("img/my%20image.png", "README.md")).toBe("img/my image.png");
    expect(resolveProjectPath("img/a.png?v=2#top", "README.md")).toBe("img/a.png");
    expect(resolveProjectPath("notes/x.md#intro", "README.md")).toBe("notes/x.md");

    expect(resolveProjectPath("../../outside.png", "notes/x.md")).toBeNull();
    expect(resolveProjectPath("../outside.png", "README.md")).toBeNull();
    expect(resolveProjectPath("/../outside.png", "notes/x.md")).toBeNull();
    expect(resolveProjectPath("img/%2e%2e/%2e%2e/outside.png", "README.md")).toBeNull();
    expect(resolveProjectPath("img/%2fbad.png", "README.md")).toBeNull();
    expect(resolveProjectPath("notes/", "README.md")).toBeNull();
    expect(resolveProjectPath(".", "notes/x.md")).toBeNull();
    expect(resolveProjectPath("..", "notes/sub/x.md")).toBeNull();
    expect(resolveProjectPath("#section", "README.md")).toBeNull();
    expect(resolveProjectPath("https://example.com/a.png", "README.md")).toBeNull();
    expect(resolveProjectPath("//cdn.example.com/a.png", "README.md")).toBeNull();
    expect(resolveProjectPath("mailto:user@example.com", "README.md")).toBeNull();
  });

  test("classifies project, missing and external images in HAST and collects project image paths", () => {
    const projectPaths = ["README.md", "notes/x.md", "img/a.png", "img/my image.png"];
    const result = renderMarkdown(
      [
        "![rel](../img/a.png)",
        "![root](/img/a.png)",
        "![encoded](../img/my%20image.png?raw=1#pic)",
        '<img src="../img/a.png" width="240" alt="sized">',
        "![missing](../img/missing.png)",
        "![escape](../../outside.png)",
        "![ext](https://example.com/logo.png)",
        "![proto](//cdn.example.com/banner.png)",
        '<img src="javascript:alert(1)" data-reader-image="project" data-reader-path="img/a.png" alt="spoof">',
      ].join("\n\n"),
      { filePath: "notes/x.md", projectPaths },
    );
    const out = toHtml(result.tree);

    expect(result.imagePaths).toEqual(["img/a.png", "img/my image.png"]);
    expect(out).toContain(
      '<img src="img/a.png" alt="rel" data-reader-image="project" data-reader-path="img/a.png">',
    );
    expect(out).toContain(
      '<img src="img/a.png" alt="root" data-reader-image="project" data-reader-path="img/a.png">',
    );
    expect(out).toContain(
      '<img src="img/my image.png" alt="encoded" data-reader-image="project" data-reader-path="img/my image.png">',
    );
    expect(out).toContain(
      '<img src="img/a.png" width="240" alt="sized" data-reader-image="project" data-reader-path="img/a.png">',
    );
    expect(out).toContain(
      '<img alt="missing" data-reader-image="missing" data-reader-path="img/missing.png">',
    );
    expect(out).toContain(
      '<img alt="escape" data-reader-image="missing" data-reader-path="../../outside.png">',
    );
    expect(out).toContain(
      '<img src="https://example.com/logo.png" alt="ext" data-reader-image="external">',
    );
    expect(out).toContain(
      '<img src="//cdn.example.com/banner.png" alt="proto" data-reader-image="external">',
    );
    expect(out).toContain('<img alt="spoof" data-reader-image="missing">');
    expect(out).not.toContain("javascript:");
  });

  test("classifies internal markdown links, missing links, anchors, footnotes and external links", () => {
    const projectPaths = ["README.md", "notes/x.md", "notes/my note.md", "img/a.png"];
    const out = html(
      [
        "[home](../README.md)",
        "[sibling](./my%20note.md#top)",
        "[root](/README.md)",
        "[missing](./missing.md)",
        "[escape](../../outside.md)",
        "[image](../img/a.png)",
        "[anchor](#details)",
        "[web](https://example.com/docs)",
        "[plain](http://example.com)",
        "[mail](mailto:hi@example.com)",
        '<a href="../README.md" data-reader-link="external" target="_blank">spoof</a>',
        "Claim[^1].",
        "",
        "[^1]: Footnote.",
      ].join("\n\n"),
      { filePath: "notes/x.md", projectPaths },
    );

    expect(out).toContain(
      '<a href="README.md" data-reader-path="README.md" data-reader-link="markdown">home</a>',
    );
    expect(out).toContain(
      '<a href="notes/my note.md" data-reader-path="notes/my note.md" data-reader-link="markdown">sibling</a>',
    );
    expect(out).toContain(
      '<a href="README.md" data-reader-path="README.md" data-reader-link="markdown">root</a>',
    );
    expect(out).toContain(
      '<a data-reader-path="notes/missing.md" data-reader-link="missing">missing</a>',
    );
    expect(out).toContain('<a data-reader-link="unresolved">escape</a>');
    expect(out).toContain(
      '<a data-reader-link="unresolved" data-reader-path="img/a.png">image</a>',
    );
    expect(out).toContain('<a href="#details" data-reader-link="anchor">anchor</a>');
    expect(out).toContain(
      '<a href="https://example.com/docs" data-reader-link="external" rel="noopener noreferrer" target="_blank">web</a>',
    );
    expect(out).toContain(
      '<a href="http://example.com" data-reader-link="external" rel="noopener noreferrer" target="_blank">plain</a>',
    );
    expect(out).toContain(
      '<a href="mailto:hi@example.com" data-reader-link="external" rel="noopener noreferrer">mail</a>',
    );
    expect(out).toContain(
      '<a href="README.md" data-reader-path="README.md" data-reader-link="markdown">spoof</a>',
    );
    expect(out).toContain('href="#user-content-fn-1"');
    expect(out).toContain('href="#user-content-fnref-1"');
    expect(out).not.toContain('href="#user-content-fn-1" target="_blank"');
  });
});
