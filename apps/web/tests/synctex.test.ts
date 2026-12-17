import { expect, test } from "vite-plus/test";
import { parseSynctex, pdfSpotFor, sourceAt } from "@/features/compile/synctex";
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

const rounded = (value: unknown) =>
  JSON.parse(JSON.stringify(value, (_, v: unknown) => (typeof v === "number" ? Math.round(v) : v)));

test("finds the spots in the PDF a source line produced", () => {
  const spot = (file: string, line: number) => rounded(pdfSpotFor(synctex, file, line));
  expect(spot("main.tex", 5)).toEqual({
    page: 1,
    rects: [{ left: 134, right: 469, top: 150, bottom: 159 }],
  });
  expect(spot("main.tex", 6)).toEqual({
    page: 1,
    rects: [
      { left: 469, right: 477, top: 150, bottom: 159 },
      { left: 134, right: 477, top: 162, bottom: 170 },
    ],
  });
  expect(spot("main.tex", 8)).toEqual({
    page: 1,
    rects: [{ left: 249, right: 362, top: 182, bottom: 267 }],
  });
  expect(spot("chapters/more.tex", 1)).toEqual({
    page: 1,
    rects: [{ left: 134, right: 477, top: 300, bottom: 310 }],
  });
});

test("moves to the nearest line with output and finds nothing for files without any", () => {
  expect(pdfSpotFor(synctex, "main.tex", 1)).toEqual(pdfSpotFor(synctex, "main.tex", 4));
  expect(pdfSpotFor(synctex, "chapters/more.tex", 40)).toEqual(
    pdfSpotFor(synctex, "chapters/more.tex", 2),
  );
  expect(pdfSpotFor(synctex, "refs.bib", 1)).toBeNull();
  const twoPages = parseSynctex(
    [
      "Input:1:/work/main.tex",
      "{1",
      "(1,3:0,700:6553600,655360,0",
      ")",
      "}1",
      "{2",
      "(1,3:0,700:6553600,655360,0",
      ")",
      "}2",
    ].join("\n"),
  );
  expect(pdfSpotFor(twoPages, "main.tex", 3)?.page).toBe(1);
});
