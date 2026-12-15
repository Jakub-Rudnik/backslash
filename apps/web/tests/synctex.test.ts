import { expect, test } from "vite-plus/test";
import { parseSynctex, sourceAt } from "@/features/compile/synctex";
import sample from "./fixtures/sample.synctex?raw";

const synctex = parseSynctex(sample);

test("keeps only project files, as paths relative to the project", () => {
  expect([...new Set(synctex.files.values())].sort()).toEqual([
    "chapters/more.tex",
    "main.tex",
    "output.aux",
  ]);
});

test("maps a point on a page to the source line that produced it", () => {
  expect(sourceAt(synctex, 1, 160, 130)).toEqual({ file: "main.tex", line: 4 });
  expect(sourceAt(synctex, 1, 300, 154)).toEqual({ file: "main.tex", line: 5 });
  expect(sourceAt(synctex, 1, 300, 166)).toEqual({ file: "main.tex", line: 6 });
  expect(sourceAt(synctex, 1, 305, 225)).toEqual({ file: "main.tex", line: 9 });
  expect(sourceAt(synctex, 1, 160, 306)).toEqual({ file: "chapters/more.tex", line: 1 });
  expect(sourceAt(synctex, 1, 200, 330)).toEqual({ file: "chapters/more.tex", line: 2 });
});

test("falls back to the nearest line outside the text and finds nothing on a missing page", () => {
  expect(sourceAt(synctex, 1, 300, 400)).toEqual({ file: "chapters/more.tex", line: 2 });
  expect(sourceAt(synctex, 2, 300, 300)).toBeNull();
});
