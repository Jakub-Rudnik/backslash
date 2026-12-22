import { expect, test } from "vite-plus/test";
import { buildMarkdownOutline, buildOutline, markdownHeadings } from "../src/outline.ts";

const project = (files: Record<string, string>) => (path: string) => files[path] ?? null;

test("buildOutline lists LaTeX headings with level, line, and nested braces", () => {
  const read = project({
    "main.tex": [
      "\\documentclass{book}",
      "\\begin{document}",
      "\\part{Basics}",
      "\\chapter{Intro}",
      "\\section*{Why}",
      "\\subsection[Short]{A {nested} title}",
      "\\subsubsection{Detail}",
      "\\end{document}",
    ].join("\n"),
  });
  expect(buildOutline("main.tex", read)).toEqual([
    { level: 0, title: "Basics", path: "main.tex", line: 3 },
    { level: 1, title: "Intro", path: "main.tex", line: 4 },
    { level: 2, title: "Why", path: "main.tex", line: 5 },
    { level: 3, title: "A {nested} title", path: "main.tex", line: 6 },
    { level: 4, title: "Detail", path: "main.tex", line: 7 },
  ]);
});

test("buildOutline follows \\input and \\include, skips comments, and survives cycles", () => {
  const read = project({
    "src/main.tex": [
      "% \\section{Hidden}",
      "\\section{Costs 5\\% more} % \\section{Also hidden}",
      "\\input{chapters/two}",
      "\\include{./chapters/three}",
      "\\input{loop}",
    ].join("\n"),
    "chapters/two.tex": "\\subsection{Two\n  wrapped}",
    "chapters/three.tex": "\n\\section{Three}",
    "loop.tex": "\\subsection{Loop}\n\\input{src/main}\n\\input{loop}",
  });
  expect(buildOutline("src/main.tex", read)).toEqual([
    { level: 2, title: "Costs 5\\% more", path: "src/main.tex", line: 2 },
    { level: 3, title: "Two wrapped", path: "chapters/two.tex", line: 1 },
    { level: 2, title: "Three", path: "chapters/three.tex", line: 2 },
    { level: 3, title: "Loop", path: "loop.tex", line: 1 },
  ]);
});

test("markdownHeadings and buildMarkdownOutline extract headings and ignore code blocks", () => {
  const text = [
    "# Notes",
    "```md",
    "# Fenced",
    "```",
    "## Setup with *emphasis* and `code`",
    "~~~",
    "## Tilde fenced",
    "~~~",
    "    ### Indented code",
    "###### Deep",
    "Underlined",
    "----------",
  ].join("\n");

  expect(markdownHeadings(text)).toEqual([
    { level: 1, title: "Notes", line: 1 },
    { level: 2, title: "Setup with emphasis and code", line: 5 },
    { level: 6, title: "Deep", line: 10 },
    { level: 2, title: "Underlined", line: 11 },
  ]);

  expect(buildMarkdownOutline("docs/notes.md", text)).toEqual([
    { level: 1, title: "Notes", path: "docs/notes.md", line: 1 },
    { level: 2, title: "Setup with emphasis and code", path: "docs/notes.md", line: 5 },
    { level: 6, title: "Deep", path: "docs/notes.md", line: 10 },
    { level: 2, title: "Underlined", path: "docs/notes.md", line: 11 },
  ]);
});
