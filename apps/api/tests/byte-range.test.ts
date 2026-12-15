import { expect, test } from "vite-plus/test";
import { parseByteRange } from "../src/features/compile/byte-range.ts";

test("single byte ranges are resolved against the file size", () => {
  expect(parseByteRange("bytes=0-99", 1000)).toEqual({ start: 0, end: 99 });
  expect(parseByteRange("bytes=900-", 1000)).toEqual({ start: 900, end: 999 });
  expect(parseByteRange("bytes=-100", 1000)).toEqual({ start: 900, end: 999 });
  expect(parseByteRange("bytes=-5000", 1000)).toEqual({ start: 0, end: 999 });
  expect(parseByteRange("bytes=500-5000", 1000)).toEqual({ start: 500, end: 999 });
});

test("ranges outside the file are unsatisfiable", () => {
  expect(parseByteRange("bytes=1000-", 1000)).toBe("unsatisfiable");
  expect(parseByteRange("bytes=2000-3000", 1000)).toBe("unsatisfiable");
  expect(parseByteRange("bytes=-0", 1000)).toBe("unsatisfiable");
  expect(parseByteRange("bytes=0-", 0)).toBe("unsatisfiable");
});

test("missing, malformed and multi-part ranges fall back to the whole file", () => {
  expect(parseByteRange(undefined, 1000)).toBeNull();
  expect(parseByteRange("bytes=-", 1000)).toBeNull();
  expect(parseByteRange("bytes=99-0", 1000)).toBeNull();
  expect(parseByteRange("items=0-99", 1000)).toBeNull();
  expect(parseByteRange("bytes=0-99,200-299", 1000)).toBeNull();
});
