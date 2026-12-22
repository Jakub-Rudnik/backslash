import { EditorSelection, EditorState } from "@codemirror/state";
import { describe, expect, test } from "vite-plus/test";
import {
  convertHtmlToLatex,
  convertHtmlToMarkdown,
  convertHtmlToTarget,
  pasteTargetType,
  shouldAutoFormatPaste,
} from "./paste-format";
import {
  buildFormattedPasteSpec,
  lastFormattedPaste,
  revertFormattedPasteSpec,
  setFormattedPaste,
} from "./paste-format-extension";

describe("pasteTargetType", () => {
  test("recognizes .tex and .md files and ignores others", () => {
    expect(pasteTargetType("main.tex")).toBe("tex");
    expect(pasteTargetType("chapters/intro.tex")).toBe("tex");
    expect(pasteTargetType("README.md")).toBe("md");
    expect(pasteTargetType("notes/spec.md")).toBe("md");
    expect(pasteTargetType("refs.bib")).toBeNull();
    expect(pasteTargetType("style.css")).toBeNull();
  });
});

describe("convertHtmlToLatex", () => {
  test("converts inline formatting, inline CSS styles, and moves boundary spaces outside wrappers", () => {
    const html = [
      "<p>",
      "<b>Bold </b>",
      "<i> italic</i> ",
      "<u>under</u> ",
      "<s>gone</s> ",
      "<code>x_1</code> ",
      "x<sup>2</sup> + H<sub>2</sub>O ",
      '<span style="font-weight: 700; font-style: italic">both</span> ',
      '<span style="text-decoration: underline">css-u</span> ',
      '<span style="text-decoration: line-through">css-s</span> ',
      '<span style="vertical-align: super">hi</span>',
      '<span style="vertical-align: sub">lo</span> ',
      '<span style="font-family: Courier New, monospace">fn()</span>',
      "</p>",
    ].join("");

    expect(convertHtmlToLatex(html)).toBe(
      "\\textbf{Bold} \\textit{italic} \\underline{under} \\sout{gone} \\texttt{x\\_1} " +
        "x\\textsuperscript{2} + H\\textsubscript{2}O \\textbf{\\textit{both}} " +
        "\\underline{css-u} \\sout{css-s} \\textsuperscript{hi}\\textsubscript{lo} \\texttt{fn()}",
    );
  });

  test("handles Google Docs wrapper, Word metadata, and negated inline styles", () => {
    const googleDocs = [
      '<html><head><meta charset="utf-8"><title>Doc</title><style>p { color: red; }</style><script>alert(1)</script></head>',
      '<body><!--StartFragment--><b id="docs-internal-guid-a1b2c3" style="font-weight:normal;">',
      '<p>Normal text with <span style="font-weight:700">bold</span> and ',
      '<a href="https://example.com"><span style="text-decoration:underline;color:#1155cc">a link</span></a>.</p>',
      '<p><b style="font-weight:normal">Not bold</b> and <i style="font-style:normal">not italic</i>.</p>',
      "</b><!--EndFragment--></body></html>",
    ].join("");

    expect(convertHtmlToLatex(googleDocs)).toBe(
      [
        "Normal text with \\textbf{bold} and \\href{https://example.com}{a link}.",
        "",
        "Not bold and not italic.",
      ].join("\n"),
    );
  });

  test("escapes LaTeX special characters in prose and inline code", () => {
    const html = "<p>100% of $a &amp; b #1_2 ^ ~ {c} \\ <code>a_b%c</code></p>";
    expect(convertHtmlToLatex(html)).toBe(
      "100\\% of \\$a \\& b \\#1\\_2 \\textasciicircum{} \\textasciitilde{} \\{c\\} \\textbackslash{} \\texttt{a\\_b\\%c}",
    );
  });

  test("converts links cleanly, avoids redundant href when label equals URL, and drops unsafe protocols", () => {
    const html = [
      '<p><a href="https://example.com/a%20b#top">Example</a>, ',
      '<a href="https://example.com/same">https://example.com/same</a>, ',
      '<a href="mailto:hi@example.com">Email us</a>, ',
      '<a href="javascript:alert(1)">Unsafe</a></p>',
    ].join("");

    expect(convertHtmlToLatex(html)).toBe(
      "\\href{https://example.com/a\\%20b\\#top}{Example}, \\url{https://example.com/same}, " +
        "\\href{mailto:hi@example.com}{Email us}, Unsafe",
    );
  });

  test("converts headings, blockquotes, paragraphs, and line breaks without trailing slashes", () => {
    const html = [
      '<h1 style="font-weight:700">Title</h1>',
      "<h2>Section</h2>",
      "<h3>Sub</h3>",
      "<h4>Para</h4>",
      "<blockquote><p>Quoted <em>line</em>.</p></blockquote>",
      "<p>First line<br>Second line<br></p>",
      "<p>Next paragraph</p>",
    ].join("");

    expect(convertHtmlToLatex(html)).toBe(
      [
        "\\section{Title}",
        "",
        "\\subsection{Section}",
        "",
        "\\subsubsection{Sub}",
        "",
        "\\paragraph{Para}",
        "",
        "\\begin{quote}",
        "Quoted \\textit{line}.",
        "\\end{quote}",
        "",
        "First line \\\\",
        "Second line",
        "",
        "Next paragraph",
      ].join("\n"),
    );
  });

  test("converts nested ul/ol lists including Google Docs sibling nested lists", () => {
    const standard = [
      "<ul>",
      "<li><p>First</p></li>",
      "<li>Second<ol><li>Sub A</li><li>Sub B</li></ol></li>",
      "</ul>",
    ].join("");

    expect(convertHtmlToLatex(standard)).toBe(
      [
        "\\begin{itemize}",
        "  \\item First",
        "  \\item Second",
        "  \\begin{enumerate}",
        "    \\item Sub A",
        "    \\item Sub B",
        "  \\end{enumerate}",
        "\\end{itemize}",
      ].join("\n"),
    );

    const googleDocsSibling = "<ul><li>Parent</li><ul><li>Child</li></ul></ul>";
    expect(convertHtmlToLatex(googleDocsSibling)).toBe(
      [
        "\\begin{itemize}",
        "  \\item Parent",
        "  \\begin{itemize}",
        "    \\item Child",
        "  \\end{itemize}",
        "\\end{itemize}",
      ].join("\n"),
    );
  });

  test("converts HTML tables into tabular environments with alignment and hlines", () => {
    const html = [
      "<table>",
      '<thead><tr><th>Name</th><th style="text-align:center">Score</th><th align="right">Pct</th></tr></thead>',
      "<tbody>",
      "<tr><td><p>A &amp; B</p></td><td>10</td><td>50%</td></tr>",
      "<tr><td><p>Line 1</p><p>Line 2</p></td><td>20</td></tr>",
      "</tbody>",
      "</table>",
    ].join("");

    expect(convertHtmlToLatex(html)).toBe(
      [
        "\\begin{tabular}{lcr}",
        "\\hline",
        "\\textbf{Name} & \\textbf{Score} & \\textbf{Pct} \\\\",
        "\\hline",
        "A \\& B & 10 & 50\\% \\\\",
        "Line 1 Line 2 & 20 &  \\\\",
        "\\hline",
        "\\end{tabular}",
      ].join("\n"),
    );
  });
});

describe("convertHtmlToMarkdown", () => {
  test("converts inline formatting, code with backticks, links, headings, blockquotes, and fenced code", () => {
    const html = [
      "<h1>Heading 1</h1>",
      "<h6>Heading 6</h6>",
      "<p><b>Bold</b>, <i>italic</i>, <del>strike</del>, <code>a`b</code>, ",
      '<a href="https://example.com">Site</a>, <a href="https://example.com/u">https://example.com/u</a></p>',
      "<blockquote><p>Quote line 1</p><p>Quote line 2</p></blockquote>",
      '<pre><code class="language-ts">const x = 1;\nconsole.log(x);</code></pre>',
    ].join("");

    expect(convertHtmlToMarkdown(html)).toBe(
      [
        "# Heading 1",
        "",
        "###### Heading 6",
        "",
        "**Bold**, *italic*, ~~strike~~, ``a`b``, [Site](https://example.com), <https://example.com/u>",
        "",
        "> Quote line 1",
        ">",
        "> Quote line 2",
        "",
        "```ts",
        "const x = 1;",
        "console.log(x);",
        "```",
      ].join("\n"),
    );
  });

  test("converts nested lists and GFM tables", () => {
    const html = [
      '<ol start="2">',
      "<li>First<ul><li>Nested bullet</li></ul></li>",
      "<li>Second</li>",
      "</ol>",
      "<table>",
      '<tr><th>Col | 1</th><th style="text-align:right">Col 2</th></tr>',
      "<tr><td>Val 1</td><td>Val 2</td></tr>",
      "</table>",
    ].join("");

    expect(convertHtmlToMarkdown(html)).toBe(
      [
        "2. First",
        "   - Nested bullet",
        "3. Second",
        "",
        "| Col \\| 1 | Col 2 |",
        "| --- | ---: |",
        "| Val 1 | Val 2 |",
      ].join("\n"),
    );
  });

  test("dispatches cleanly through convertHtmlToTarget", () => {
    expect(convertHtmlToTarget("<p><strong>Hi</strong></p>", "tex")).toBe("\\textbf{Hi}");
    expect(convertHtmlToTarget("<p><strong>Hi</strong></p>", "md")).toBe("**Hi**");
    expect(convertHtmlToTarget("   ", "tex")).toBeNull();
  });
});

describe("shouldAutoFormatPaste", () => {
  test("accepts semantic rich-text HTML from documents and web pages", () => {
    expect(shouldAutoFormatPaste("<p>Hello <b>world</b></p>", "Hello world", "tex")).toBe(true);
    expect(shouldAutoFormatPaste("<p>Hello <b>world</b></p>", "Hello world", "md")).toBe(true);
    expect(
      shouldAutoFormatPaste(
        '<b id="docs-internal-guid-1" style="font-weight:normal"><p>See <span style="font-weight:700">this</span></p></b>',
        "See this",
        "tex",
      ),
    ).toBe(true);
    expect(
      shouldAutoFormatPaste(
        "<h2>Overview</h2><p>Example:</p><pre><code>const x = 1;</code></pre>",
        "Overview\nExample:\nconst x = 1;",
        "tex",
      ),
    ).toBe(true);
    expect(
      shouldAutoFormatPaste("<p>Call <code>run()</code> now.</p>", "Call run() now.", "md"),
    ).toBe(true);
    expect(shouldAutoFormatPaste("<p><u>Underlined</u></p>", "Underlined", "tex")).toBe(true);
  });

  test("rejects plain text, Google Docs unformatted wrapper, and underline-only HTML for Markdown", () => {
    expect(shouldAutoFormatPaste("", "Hello", "tex")).toBe(false);
    expect(shouldAutoFormatPaste("<p>Just plain text</p>", "Just plain text", "tex")).toBe(false);
    expect(
      shouldAutoFormatPaste(
        '<b id="docs-internal-guid-1" style="font-weight:normal"><p>Plain Google Docs text</p></b>',
        "Plain Google Docs text",
        "tex",
      ),
    ).toBe(false);
    expect(shouldAutoFormatPaste("<p><u>Underlined</u></p>", "Underlined", "md")).toBe(false);
  });

  test("rejects VS Code and IDE syntax-highlighted snippets and standalone code blocks", () => {
    const vsCodeHtml = [
      "<meta charset='utf-8'>",
      "<div style=\"color: #d4d4d4;background-color: #1e1e1e;font-family: 'Droid Sans Mono', 'monospace', monospace;font-weight: normal;font-size: 14px;line-height: 19px;white-space: pre;\">",
      '<div><span style="color: #569cd6;font-weight: bold;">const</span> <span style="color: #9cdcfe;">x</span> = 1;</div>',
      "</div>",
    ].join("");
    expect(shouldAutoFormatPaste(vsCodeHtml, "const x = 1;", "tex")).toBe(false);
    expect(shouldAutoFormatPaste(vsCodeHtml, "const x = 1;", "md")).toBe(false);

    const preCode = "<pre><code>function greet() { return 42; }</code></pre>";
    expect(shouldAutoFormatPaste(preCode, "function greet() { return 42; }", "tex")).toBe(false);
    expect(shouldAutoFormatPaste(preCode, "function greet() { return 42; }", "md")).toBe(false);

    expect(shouldAutoFormatPaste("<code>myVar</code>", "myVar", "tex")).toBe(false);
  });

  test("rejects clipboard text that already looks like raw LaTeX source", () => {
    expect(
      shouldAutoFormatPaste(
        "<p><b>\\begin{itemize}</b><br>\\item One<br>\\end{itemize}</p>",
        "\\begin{itemize}\n\\item One\n\\end{itemize}",
        "tex",
      ),
    ).toBe(false);
    expect(
      shouldAutoFormatPaste("<p><strong>\\section{Intro}</strong></p>", "\\section{Intro}", "tex"),
    ).toBe(false);
    expect(
      shouldAutoFormatPaste(
        "<p><strong>\\documentclass{article}</strong></p>",
        "\\documentclass{article}",
        "tex",
      ),
    ).toBe(false);
    expect(
      shouldAutoFormatPaste(
        "<p><strong>\\usepackage{amsmath}</strong></p>",
        "\\usepackage{amsmath}",
        "tex",
      ),
    ).toBe(false);
    expect(
      shouldAutoFormatPaste(
        "<p><em>\\textbf{already latex}</em></p>",
        "\\textbf{already latex}",
        "tex",
      ),
    ).toBe(false);
  });
});

describe("lastFormattedPaste tracking and safe revert", () => {
  test("tracks shifted positions across surrounding edits and reverts cleanly to plain text", () => {
    const inserted = "\\textbf{world}";
    let state = EditorState.create({
      doc: "Hello ",
      extensions: [lastFormattedPaste],
    });

    state = state.update({
      changes: { from: 6, to: 6, insert: inserted },
      effects: setFormattedPaste.of({
        id: 1,
        ranges: [{ from: 6, to: 6 + inserted.length }],
        inserted,
        plainText: "world",
      }),
    }).state;

    state = state.update({ changes: { from: 0, insert: "Prefix " } }).state;
    state = state.update({ changes: { from: state.doc.length, insert: "!" } }).state;

    const spec = revertFormattedPasteSpec(state, 1);
    expect(spec).not.toBeNull();
    const reverted = state.update(spec!).state;
    expect(reverted.doc.toString()).toBe("Prefix Hello world!");
    expect(reverted.field(lastFormattedPaste)).toBeNull();
  });

  test("invalidates revert if pasted region is edited or pasteId is stale", () => {
    const inserted = "\\textbf{world}";
    let state = EditorState.create({
      doc: inserted,
      extensions: [lastFormattedPaste],
    });
    state = state.update({
      effects: setFormattedPaste.of({
        id: 2,
        ranges: [{ from: 0, to: inserted.length }],
        inserted,
        plainText: "world",
      }),
    }).state;

    expect(revertFormattedPasteSpec(state, 1)).toBeNull();

    state = state.update({ changes: { from: 8, to: 13, insert: "earth" } }).state;
    expect(state.field(lastFormattedPaste)).toBeNull();
    expect(revertFormattedPasteSpec(state, 2)).toBeNull();
  });

  test("handles multi-selection formatted paste and CRLF plain-text revert at document end", () => {
    let state = EditorState.create({
      doc: "foo and foo",
      selection: EditorSelection.create([
        EditorSelection.range(0, 3),
        EditorSelection.range(8, 11),
      ]),
      extensions: [EditorState.allowMultipleSelections.of(true), lastFormattedPaste],
    });

    state = state.update(
      buildFormattedPasteSpec(state, "\\textbf{a}\n\\textbf{b}", "a\r\nb", 3, true),
    ).state;
    expect(state.doc.toString()).toBe("\\textbf{a}\n\\textbf{b} and \\textbf{a}\n\\textbf{b}");
    expect(state.selection.ranges).toHaveLength(2);

    const revertSpec = revertFormattedPasteSpec(state, 3);
    expect(revertSpec).not.toBeNull();
    const reverted = state.update(revertSpec!).state;
    expect(reverted.doc.toString()).toBe("a\nb and a\nb");
    expect(reverted.selection.ranges.map((r) => r.head)).toEqual([3, 11]);
  });
});

describe("edge cases for list ordering, inline code spaces, and nested style resets", () => {
  test("preserves order of prose after nested list items in LaTeX and Markdown", () => {
    const html = "<ul><li>Before<ul><li>Child</li></ul>After</li></ul>";
    expect(convertHtmlToLatex(html)).toBe(
      [
        "\\begin{itemize}",
        "  \\item Before",
        "  \\begin{itemize}",
        "    \\item Child",
        "  \\end{itemize}",
        "    After",
        "\\end{itemize}",
      ].join("\n"),
    );
    expect(convertHtmlToMarkdown(html)).toBe(["- Before", "  - Child", "", "  After"].join("\n"));
  });

  test("preserves repeated spaces inside inline code while collapsing prose spaces", () => {
    const html = '<p>Use   <code>"a  b"</code>   now</p>';
    expect(convertHtmlToMarkdown(html)).toBe('Use `"a  b"` now');
    expect(convertHtmlToLatex(html)).toBe('Use \\texttt{"a  b"} now');
  });

  test("splits formatting runs when nested elements reset ancestor styles", () => {
    const html = '<p><b>Bold <span style="font-weight:normal">Normal</span> Again</b></p>';
    expect(convertHtmlToLatex(html)).toBe("\\textbf{Bold} Normal \\textbf{Again}");
    expect(convertHtmlToMarkdown(html)).toBe("**Bold** Normal **Again**");

    const italicReset =
      '<p><i>Italic <span style="font-style:normal">Plain</span></i> and <u>Under <span style="text-decoration:none">Clean</span></u></p>';
    expect(convertHtmlToLatex(italicReset)).toBe(
      "\\textit{Italic} Plain and \\underline{Under} Clean",
    );
    expect(convertHtmlToMarkdown(italicReset)).toBe("*Italic* Plain and Under Clean");
  });

  test("escapes Markdown-significant <, &, and _ in literal text and merges adjacent inline code", () => {
    expect(
      convertHtmlToMarkdown("<p>Use &lt;br&gt;, A &amp; B, and _var_ <b>literally</b></p>"),
    ).toBe("Use \\<br>, A \\& B, and \\_var\\_ **literally**");
    expect(convertHtmlToMarkdown("<p>Use <code>foo</code><code>bar</code>.</p>")).toBe(
      "Use `foobar`.",
    );
    expect(convertHtmlToLatex("<p>Use <code>foo</code><code>bar</code>.</p>")).toBe(
      "Use \\texttt{foobar}.",
    );
  });

  test("respects rowspan/colspan in tables and start attribute on LaTeX ordered lists", () => {
    const spanTable = [
      "<table>",
      "<tr><th>Name</th><th>Score</th></tr>",
      '<tr><td rowspan="2">Alice</td><td>10</td></tr>',
      "<tr><td>20</td></tr>",
      "</table>",
    ].join("");
    expect(convertHtmlToMarkdown(spanTable)).toBe(
      ["| Name | Score |", "| --- | --- |", "| Alice | 10 |", "|  | 20 |"].join("\n"),
    );
    expect(convertHtmlToLatex(spanTable)).toBe(
      [
        "\\begin{tabular}{ll}",
        "\\hline",
        "\\textbf{Name} & \\textbf{Score} \\\\",
        "\\hline",
        "Alice & 10 \\\\",
        " & 20 \\\\",
        "\\hline",
        "\\end{tabular}",
      ].join("\n"),
    );

    expect(convertHtmlToLatex('<ol start="5"><li>Step five</li><li>Step six</li></ol>')).toBe(
      [
        "\\begin{enumerate}",
        "  \\setcounter{enumi}{4}",
        "  \\item Step five",
        "  \\item Step six",
        "\\end{enumerate}",
      ].join("\n"),
    );
  });
});
