import { describe, expect, test } from "vite-plus/test";
import {
  formatAddToMainLabel,
  formatMissingPackagesMessage,
  loadedPackages,
  missingPackages,
  planPackageInsert,
  type LatexPackage,
} from "./missing-packages";

const FIGURE_SNIPPET = [
  "\\begin{figure}[htbp]",
  "\t\\centering",
  "\t\\includegraphics[width=\\linewidth]{img/plot.png}",
  "\t\\caption{${1}}",
  "\t\\label{${2:fig:plot}}",
  "\\end{figure}${0}",
].join("\n");

const SUBFIGURE_SNIPPET = [
  "\\begin{subfigure}[b]{${3:0.48\\linewidth}}",
  "\t\\centering",
  "\t\\includegraphics[width=\\linewidth]{img/plot.png}",
  "\t\\caption{${1}}",
  "\t\\label{${2:fig:plot}}",
  "\\end{subfigure}${0}",
].join("\n");

const INLINE_SNIPPET = String.raw`\includegraphics{img/plot.png}`;

function applyInsert(packages: readonly LatexPackage[], mainSource: string): string {
  const edit = planPackageInsert(packages, mainSource);
  if (!edit) return mainSource;
  return mainSource.slice(0, edit.at) + edit.text + mainSource.slice(edit.at);
}

describe("loadedPackages", () => {
  test("recognizes usepackage, options, combined lists, RequirePackage, and ignores comments and body", () => {
    const source = String.raw`\documentclass{article}
\usepackage[draft]{graphicx}
\usepackage{amsmath, subcaption, hyperref}
\RequirePackage[utf8]{inputenc}
\RequirePackage{xcolor, booktabs}
% \usepackage{commented}
\usepackage{foo} % \usepackage{trailingcomment}
\\usepackage{notacommand}
\usepackage[key={a,b}]{tikz}
\usepackage[demo] % option comment
{wrapfig}
\begin{document}
\usepackage{inbody}
\end{document}
`;
    const loaded = loadedPackages(source);
    expect([...loaded].toSorted()).toEqual([
      "amsmath",
      "booktabs",
      "foo",
      "graphicx",
      "hyperref",
      "inputenc",
      "subcaption",
      "tikz",
      "wrapfig",
      "xcolor",
    ]);
  });

  test("handles escaped percent and double backslash before comments", () => {
    const source = String.raw`\documentclass{article}
\newcommand{\pct}{\%} \usepackage{afterescaped}
\newcommand{\brk}{\\}% \usepackage{afterbreakcomment}
\begin{document}
\end{document}
`;
    const loaded = loadedPackages(source);
    expect(loaded.has("afterescaped")).toBe(true);
    expect(loaded.has("afterbreakcomment")).toBe(false);
  });
});

describe("missingPackages", () => {
  const bareMain = String.raw`\documentclass{article}
\begin{document}
Hello
\end{document}
`;

  test("detects graphicx for figures and inline images, and subcaption for subfigures", () => {
    expect(missingPackages(FIGURE_SNIPPET, bareMain)).toEqual(["graphicx"]);
    expect(missingPackages(INLINE_SNIPPET, bareMain)).toEqual(["graphicx"]);
    expect(missingPackages(SUBFIGURE_SNIPPET, bareMain)).toEqual(["graphicx", "subcaption"]);
    expect(missingPackages("plain text", bareMain)).toEqual([]);
  });

  test("returns nothing when required packages are already loaded", () => {
    const withGraphicx = String.raw`\documentclass{article}
\usepackage[draft]{graphicx}
\begin{document}
\end{document}
`;
    expect(missingPackages(FIGURE_SNIPPET, withGraphicx)).toEqual([]);
    expect(missingPackages(INLINE_SNIPPET, withGraphicx)).toEqual([]);
    expect(missingPackages(SUBFIGURE_SNIPPET, withGraphicx)).toEqual(["subcaption"]);

    const withBoth = String.raw`\documentclass{article}
\usepackage{amsmath, graphicx, subcaption}
\begin{document}
\end{document}
`;
    expect(missingPackages(SUBFIGURE_SNIPPET, withBoth)).toEqual([]);
  });

  test("handles graphics vs graphicx distinction", () => {
    const withGraphics = String.raw`\documentclass{article}
\usepackage{graphics}
\begin{document}
\end{document}
`;
    expect(missingPackages(INLINE_SNIPPET, withGraphics)).toEqual([]);
    expect(missingPackages(FIGURE_SNIPPET, withGraphics)).toEqual(["graphicx"]);
    expect(missingPackages(SUBFIGURE_SNIPPET, withGraphics)).toEqual(["graphicx", "subcaption"]);
  });

  test("does not match commented packages or similarly named packages", () => {
    const source = String.raw`\documentclass{article}
% \usepackage{graphicx}
\usepackage{graphicx-extra}
\usepackage{subfigure}
\begin{document}
\end{document}
`;
    expect(missingPackages(SUBFIGURE_SNIPPET, source)).toEqual(["graphicx", "subcaption"]);
  });

  test("detects hyperref for href/url and ulem for sout", () => {
    expect(missingPackages(String.raw`\href{https://example.com}{Example}`, bareMain)).toEqual([
      "hyperref",
    ]);
    expect(missingPackages(String.raw`\url{https://example.com}`, bareMain)).toEqual(["hyperref"]);
    expect(
      missingPackages(
        String.raw`\href{https://example.com}{Example} and \url{https://example.com}`,
        bareMain,
      ),
    ).toEqual(["hyperref"]);
    expect(missingPackages(String.raw`\sout{removed}`, bareMain)).toEqual(["ulem"]);
    expect(
      missingPackages(String.raw`See \href{https://example.com}{link} and \sout{old}`, bareMain),
    ).toEqual(["hyperref", "ulem"]);
    expect(
      missingPackages(String.raw`% \href{https://example.com}{x}\n\\sout{y}`, bareMain),
    ).toEqual([]);

    const withUrl = String.raw`\documentclass{article}
\usepackage{url}
\begin{document}
\end{document}
`;
    expect(missingPackages(String.raw`\url{https://example.com}`, withUrl)).toEqual([]);
    expect(missingPackages(String.raw`\href{https://example.com}{Example}`, withUrl)).toEqual([
      "hyperref",
    ]);

    const withBoth = String.raw`\documentclass{article}
\usepackage{hyperref}
\usepackage[normalem]{ulem}
\begin{document}
\end{document}
`;
    expect(
      missingPackages(String.raw`\href{https://example.com}{Example} \sout{removed}`, withBoth),
    ).toEqual([]);
  });
});

describe("planPackageInsert", () => {
  test("inserts just before \\begin{document} and preserves blank lines", () => {
    const tight = String.raw`\documentclass{article}
\begin{document}
Hello
\end{document}
`;
    expect(applyInsert(["graphicx"], tight)).toBe(
      String.raw`\documentclass{article}
\usepackage{graphicx}
\begin{document}
Hello
\end{document}
`,
    );

    const spaced = String.raw`\documentclass{article}
\usepackage{amsmath}

\begin{document}
Hello
\end{document}
`;
    expect(applyInsert(["graphicx", "subcaption"], spaced)).toBe(
      String.raw`\documentclass{article}
\usepackage{amsmath}
\usepackage{graphicx}
\usepackage{subcaption}

\begin{document}
Hello
\end{document}
`,
    );
  });

  test("ignores commented \\begin{document} and handles inline or start-of-file \\begin{document}", () => {
    const commented = String.raw`\documentclass{article}
% \begin{document}
\begin{document}
Hello
\end{document}
`;
    expect(applyInsert(["graphicx"], commented)).toBe(
      String.raw`\documentclass{article}
% \begin{document}
\usepackage{graphicx}
\begin{document}
Hello
\end{document}
`,
    );

    expect(applyInsert(["graphicx"], "\\begin{document}\nHello\n\\end{document}\n")).toBe(
      "\\usepackage{graphicx}\n\\begin{document}\nHello\n\\end{document}\n",
    );

    expect(applyInsert(["graphicx"], "\\documentclass{article} \\begin{document}\n")).toBe(
      "\\documentclass{article} \n\\usepackage{graphicx}\n\\begin{document}\n",
    );
  });

  test("inserts at end of preamble when there is no \\begin{document}", () => {
    expect(applyInsert(["graphicx"], "\\documentclass{article}\n")).toBe(
      "\\documentclass{article}\n\\usepackage{graphicx}\n",
    );
    expect(applyInsert(["graphicx"], "\\documentclass{article}")).toBe(
      "\\documentclass{article}\n\\usepackage{graphicx}\n",
    );
    expect(applyInsert(["graphicx"], "\\documentclass{article}\n\n")).toBe(
      "\\documentclass{article}\n\\usepackage{graphicx}\n\n",
    );
    expect(applyInsert(["graphicx"], "")).toBe("\\usepackage{graphicx}\n");
    expect(planPackageInsert([], "\\documentclass{article}\n")).toBeNull();
  });

  test("preserves CRLF line endings", () => {
    const crlf = "\\documentclass{article}\r\n\r\n\\begin{document}\r\n";
    expect(applyInsert(["graphicx"], crlf)).toBe(
      "\\documentclass{article}\r\n\\usepackage{graphicx}\r\n\r\n\\begin{document}\r\n",
    );
  });
});

describe("toast formatting", () => {
  test("formats message and action label from main file name", () => {
    expect(formatMissingPackagesMessage(["graphicx"])).toBe("This needs \\usepackage{graphicx}");
    expect(formatMissingPackagesMessage(["subcaption"])).toBe(
      "This needs \\usepackage{subcaption}",
    );
    expect(formatMissingPackagesMessage(["graphicx", "subcaption"])).toBe(
      "This needs \\usepackage{graphicx} and \\usepackage{subcaption}",
    );
    expect(formatMissingPackagesMessage(["graphicx", "hyperref", "ulem"])).toBe(
      "This needs \\usepackage{graphicx}, \\usepackage{hyperref} and \\usepackage{ulem}",
    );
    expect(formatAddToMainLabel("main.tex")).toBe("Add to main.tex");
    expect(formatAddToMainLabel("chapters/thesis.tex")).toBe("Add to thesis.tex");
  });
});
