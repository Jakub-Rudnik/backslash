import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { describe, expect, test } from "vite-plus/test";
import { findListingOption, listingCompletionSource } from "./listing-completion";

function complete(before: string, explicit = false) {
  const state = EditorState.create({ doc: before });
  return listingCompletionSource(new CompletionContext(state, before.length, explicit));
}

function labels(before: string, explicit = false) {
  return complete(before, explicit)?.options.map((option) => option.label) ?? null;
}

const TEMPLATE = ["\\begin{lstlisting}"];

describe("listing completion", () => {
  test("finds the option being typed past braces, comments and line breaks", () => {
    const label = { key: null, typed: "la", used: ["caption"] };
    expect(findListingOption("\\begin{lstlisting}[\n  caption={A, b [c]},\n  la")).toEqual(label);
    expect(findListingOption("\\begin{lstlisting}[caption={A}, % a ] {\n  la")).toEqual(label);
    expect(findListingOption("\\lstset{caption={\\textbf{\\textit{\\texttt{x}}}}, la")).toEqual(
      label,
    );
    expect(findListingOption("\\lstinputlisting[language=Py")).toEqual({
      key: "language",
      typed: "Py",
      used: [],
    });
  });

  test("offers unused options and known values", () => {
    expect(labels("\\begin{lstlisting}[caption={A}, l")).toContain("label");
    expect(labels("\\begin{lstlisting}[caption={A}, l")).not.toContain("caption");
    expect(labels("\\lstinputlisting[language=P")).toContain("Python");
    expect(labels("\\begin{lstlisting}[")).toBeNull();
    expect(labels("\\begin{lstlisting}[", true)).toContain("caption");
    const lua = complete("\\lstset{language=L")?.options.find(({ label }) => label === "Lua");
    expect(lua?.apply).toBe("{[5.3]Lua}");
  });

  test.each([
    "\\begin{lstlisting}[caption={Sho",
    "\\begin{lstlisting}[caption={\\begin{lst",
    "\\lstset{language={Python}",
    "\\lstset{language={Python}P",
    "\\lstset{constructor=x",
    "\\begin{lstlisting}[language=C]\n\\lstset{la",
    "\\begin {lstlisting}\n\\begin{lst",
    `\\begin{lstlisting}\n${"a = 1\n".repeat(1000)}\\begin{lst`,
    "% \\lstinputlisting[la",
    `% ${"a".repeat(3000)}\\begin{lst`,
    "a \\\\lstset{la",
    "a \\\\begin{lst",
    "\\includegraphics[wi",
    "\\begin{fig",
  ])("stays quiet in %j", (before) => {
    expect(labels(before, true)).toBeNull();
  });

  test("offers the template, on top only once a listing is being typed", () => {
    expect(labels("\\begin{lst")).toEqual(TEMPLATE);
    expect(labels("a \\\\\\begin{lst")).toEqual(TEMPLATE);
    expect(labels("% \\begin{lstlisting}\n\\begin{lst")).toEqual(TEMPLATE);
    expect(labels("\\begin{lstlisting}\nx\n\\end{lstlisting}\n\\begin{lst")).toEqual(TEMPLATE);
    expect(labels("\\lstset{caption={A\n\n\\begin{lst")).toEqual(TEMPLATE);
    expect(complete("\\begin{ls")?.options[0]?.boost).toBe(2);
    expect(complete("\\beg")?.options[0]?.boost).toBe(0);
    expect(complete("\\begin{")?.options[0]?.boost).toBe(0);
  });
});
