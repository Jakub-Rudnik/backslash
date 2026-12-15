import { expect, test } from "vite-plus/test";
import { parseSynctex, sourceAt } from "@/features/compile/synctex";
import edgeCases from "./fixtures/edge-cases.synctex?raw";
import sample from "./fixtures/sample.synctex?raw";

const synctex = parseSynctex(sample);
const inSample = (path: string) => path === "main.tex" || path === "chapters/more.tex";

test("keeps files in the compile directory, as paths relative to the project", () => {
  expect([...new Set(synctex.files.values())].sort()).toEqual([
    "chapters/more.tex",
    "main.tex",
    "output.aux",
  ]);
  expect([...new Set(parseSynctex(edgeCases).files.values())]).toContain("sibling.tex");
});

test("maps a point on a page to the source line that produced it", () => {
  const at = (x: number, y: number) => sourceAt(synctex, 1, x, y, inSample);
  expect(at(160, 130)).toEqual({ file: "main.tex", line: 4 });
  expect(at(300, 154)).toEqual({ file: "main.tex", line: 5 });
  expect(at(300, 166)).toEqual({ file: "main.tex", line: 6 });
  expect(at(305, 225)).toEqual({ file: "main.tex", line: 9 });
  expect(at(160, 306)).toEqual({ file: "chapters/more.tex", line: 1 });
  expect(at(200, 330)).toEqual({ file: "chapters/more.tex", line: 2 });
});

test("finds a paragraph's last line and skips files that aren't in the project", () => {
  const edge = parseSynctex(edgeCases);
  const at = (x: number, y: number) =>
    sourceAt(edge, 1, x, y, (path) => path === "main.tex" || path === "sibling.tex");
  expect(at(140, 207)).toEqual({ file: "main.tex", line: 5 });
  expect(at(265, 207)).toEqual({ file: "main.tex", line: 6 });
  expect(at(160, 152)).toEqual({ file: "main.tex", line: 3 });
  expect(at(290, 231)).toEqual({ file: "sibling.tex", line: 1 });
});

test("falls back to the nearest line outside the text and finds nothing on a missing page", () => {
  expect(sourceAt(synctex, 1, 300, 400, inSample)).toEqual({
    file: "chapters/more.tex",
    line: 2,
  });
  expect(sourceAt(synctex, 2, 300, 300, inSample)).toBeNull();
});
