import { describe, expect, test } from "vite-plus/test";
import { findPathContext, pathOptions } from "./file-completion";

const PATHS = [
  "main.tex",
  "chapters/intro.tex",
  "figures/plot.png",
  "figures/diagram.pdf",
  "refs.bib",
  "code/app.py",
];

function complete(text: string, current = "main.tex") {
  const pos = text.indexOf("|");
  const before = text.slice(0, pos);
  const after = text.slice(pos + 1);
  const found = findPathContext(before, after, pos);
  if (!found) return null;
  return {
    replaced: before.slice(found.from) + after.slice(0, found.to - pos),
    inserted: pathOptions(found.argument, PATHS, current).map((o) => o.apply),
  };
}

describe("file path completion", () => {
  test("offers files matching the command's argument", () => {
    expect(complete(String.raw`\includegraphics[width=0.5\textwidth]{fig|}`)).toEqual({
      replaced: "fig",
      inserted: ["figures/plot.png", "figures/diagram.pdf"],
    });
    expect(complete(String.raw`\input{|}`)?.inserted).toEqual(["chapters/intro"]);
    expect(complete(String.raw`\include*{|}`, "chapters/intro.tex")?.inserted).toEqual(["main"]);
    expect(complete(String.raw`\includegraphics<2->[scale=2]{|}`)?.inserted).toHaveLength(2);
    expect(complete(String.raw`\addbibresource{|}`)?.inserted).toEqual(["refs.bib"]);
    expect(complete(String.raw`\inputminted{python}{|}`)?.inserted).toHaveLength(5);
    expect(complete(String.raw`\lstinputlisting[language=Python]{code/|}`)?.replaced).toBe("code/");
  });

  test("replaces only the token under the cursor", () => {
    expect(complete(String.raw`\includegraphics{figures/|old.png}`)?.replaced).toBe(
      "figures/old.png",
    );
    expect(complete(String.raw`\bibliography{refs, ot|her}`)?.replaced).toBe("other");
    expect(complete(String.raw`\includeonly{a,|}`)?.replaced).toBe("");
  });

  test("ignores other commands and arguments", () => {
    expect(complete(String.raw`\caption{|}`)).toBeNull();
    expect(complete(String.raw`% \input{|}`)).toBeNull();
    expect(complete(String.raw`50\% \input{|}`)?.inserted).toEqual(["chapters/intro"]);
    expect(complete(String.raw`\inputminted{py|}`)).toBeNull();
    expect(complete(String.raw`\includegraphics{a.png} |`)).toBeNull();
    expect(complete(String.raw`\input{chapters/intro}\n\ref{|}`)).toBeNull();
    expect(complete(String.raw`\input{|`.replace("{", "{x\n"))).toBeNull();
  });
});
