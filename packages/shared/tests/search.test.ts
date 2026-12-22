import { expect, test } from "vite-plus/test";
import { searchFiles, searchProjectFiles } from "../src/search.ts";

test("searchFiles finds case-insensitive matches grouped by path and respects limit", () => {
  const files = [
    { id: "b", path: "b.tex", text: "nothing here" },
    { id: "m", path: "main.tex", text: "Intro\nthe LaTeX intro, again: INTRO" },
    { id: "a", path: "a.tex", text: "an intro" },
  ];
  expect(searchFiles(files, "intro")).toEqual({
    files: [
      { id: "a", path: "a.tex", matches: [{ line: 1, text: "an intro", from: 3, to: 8 }] },
      {
        id: "m",
        path: "main.tex",
        matches: [
          { line: 1, text: "Intro", from: 0, to: 5 },
          { line: 2, text: "the LaTeX intro, again: INTRO", from: 10, to: 15 },
          { line: 2, text: "the LaTeX intro, again: INTRO", from: 24, to: 29 },
        ],
      },
    ],
    truncated: false,
  });

  expect(searchFiles(files, "  ")).toEqual({ files: [], truncated: false });

  const capped = searchFiles([{ id: "m", path: "main.tex", text: "aaaa\naaaa" }], "a", 5);
  expect(capped.truncated).toBe(true);
  expect(capped.files[0]?.matches.map((m) => [m.line, m.from])).toEqual([
    [1, 0],
    [1, 1],
    [1, 2],
    [1, 3],
    [2, 0],
  ]);
});

test("searchProjectFiles supports regex, glob filtering, contextLines, and limit", () => {
  const files = [
    { id: "1", path: "main.tex", text: "line 1\n\\section{Intro}\nline 3\nline 4" },
    { id: "2", path: "ch/one.tex", text: "before\n\\subsection{Details}\nafter" },
    { id: "3", path: "refs.bib", text: "@article{intro2026}" },
    { id: "4", path: "notes.md", text: "# Intro" },
  ];

  const byGlob = searchProjectFiles(files, "intro", { glob: "**/*.{tex,bib}" });
  expect(byGlob.files.map((f) => f.path)).toEqual(["main.tex", "refs.bib"]);

  const topLevelOnly = searchProjectFiles(files, "section", { glob: "*.tex" });
  expect(topLevelOnly.files.map((f) => f.path)).toEqual(["main.tex"]);

  const regexWithContext = searchProjectFiles(files, "\\\\(sub)?section\\{[^}]+\\}", {
    regex: true,
    glob: "**/*.tex",
    contextLines: 1,
  });
  expect(regexWithContext).toEqual({
    files: [
      {
        id: "2",
        path: "ch/one.tex",
        matches: [
          {
            line: 2,
            text: "\\subsection{Details}",
            from: 0,
            to: 20,
            before: ["before"],
            after: ["after"],
          },
        ],
      },
      {
        id: "1",
        path: "main.tex",
        matches: [
          {
            line: 2,
            text: "\\section{Intro}",
            from: 0,
            to: 15,
            before: ["line 1"],
            after: ["line 3"],
          },
        ],
      },
    ],
    truncated: false,
  });

  const zeroLength = searchProjectFiles([{ id: "1", path: "a.tex", text: "ab" }], "^", {
    regex: true,
    limit: 5,
  });
  expect(zeroLength.files[0]?.matches).toEqual([
    { line: 1, text: "ab", from: 0, to: 0, before: [], after: [] },
  ]);

  const capped = searchProjectFiles(files, "i", { limit: 2 });
  expect(capped.truncated).toBe(true);
  expect(capped.files.reduce((sum, f) => sum + f.matches.length, 0)).toBe(2);
});

test("searchProjectFiles runs regexes in linear time and stops lazily at limit on dense lines", () => {
  const redosInput = [{ id: "1", path: "a.tex", text: `${"a".repeat(50_000)}!` }];
  const redosStart = performance.now();
  const redosRes = searchProjectFiles(redosInput, "(a+)+$", { regex: true });
  expect(performance.now() - redosStart).toBeLessThan(500);
  expect(redosRes).toEqual({ files: [], truncated: false });

  const denseLine = [{ id: "1", path: "dense.tex", text: "a".repeat(1_000_000) }];
  const limitStart = performance.now();
  const limited = searchProjectFiles(denseLine, "a", { limit: 1 });
  expect(performance.now() - limitStart).toBeLessThan(200);
  expect(limited.truncated).toBe(true);
  expect(limited.files[0]?.matches).toHaveLength(1);
  expect(limited.files[0]?.matches[0]).toMatchObject({ line: 1, from: 0, to: 1 });
});
