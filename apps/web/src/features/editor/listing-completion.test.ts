import { CompletionContext, type Completion } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { describe, expect, test } from "vite-plus/test";
import { findListingOption, listingCompletionSource } from "./listing-completion";

function labels(before: string, explicit = false) {
  const state = EditorState.create({ doc: before });
  const result = listingCompletionSource(new CompletionContext(state, before.length, explicit));
  return result?.options.map((option: Completion) => option.label) ?? null;
}

describe("listing completion", () => {
  test("finds the option being typed, also across lines and past braced values", () => {
    expect(findListingOption("\\begin{lstlisting}[\n  caption={A, b [c]},\n  la")).toEqual({
      key: null,
      typed: "la",
      used: ["caption"],
    });
    expect(findListingOption("\\lstinputlisting[language=Py")).toEqual({
      key: "language",
      typed: "Py",
      used: [],
    });
    expect(findListingOption("\\lstset{basicstyle={\\ttfamily}, num")?.typed).toBe("num");
    expect(findListingOption("\\lstset{basicstyle={\\color{red}\\small}, num")).toEqual({
      key: null,
      typed: "num",
      used: ["basicstyle"],
    });
    expect(findListingOption(`\\lstset{a={${"{x} ".repeat(400)}`)).toBeNull();
  });

  test("stays quiet inside values, code, comments and other commands", () => {
    expect(findListingOption("\\begin{lstlisting}[caption={Sho")).toBeNull();
    expect(findListingOption("\\begin{lstlisting}[caption={A}]\nla")).toBeNull();
    expect(findListingOption("% \\lstinputlisting[la")).toBeNull();
    expect(findListingOption("\\includegraphics[wi")).toBeNull();
  });

  test("offers unused options, known values and the full template", () => {
    expect(labels("\\begin{lstlisting}[caption={A}, l")).toContain("label");
    expect(labels("\\begin{lstlisting}[caption={A}, l")).not.toContain("caption");
    expect(labels("\\lstinputlisting[language=P")).toContain("Python");
    expect(labels("\\begin{lstlisting}[")).toBeNull();
    expect(labels("\\begin{lstlisting}[", true)).toContain("caption");
    expect(labels("\\begin{lst")).toEqual(["\\begin{lstlisting}"]);
    expect(labels("\\begin{fig")).toBeNull();
  });

  test("offers nothing after a finished value, for unknown options or inside a listing", () => {
    expect(labels("\\lstset{language={Python}", true)).toBeNull();
    expect(labels("\\lstset{constructor=x")).toBeNull();
    expect(labels("\\begin{lstlisting}\n\\begin{lst")).toBeNull();
    expect(labels("\\begin{lstlisting}\nx\n\\end{lstlisting}\n\\begin{lst")).toHaveLength(1);
  });
});
