import { COMPILE_WORKDIR } from "./index.ts";

export type SourceLocation = { file: string; line: number };

export type PdfRect = { left: number; right: number; top: number; bottom: number };

export type PdfSpot = { page: number; rects: PdfRect[] };

type Origin = { tag: number; line: number };
type Leaf = Origin & { x: number };
type Box = Origin & {
  vertical: boolean;
  left: number;
  right: number;
  top: number;
  bottom: number;
  leaves: Leaf[];
};

export type Synctex = {
  files: Map<number, string>;
  pages: Map<number, Box[]>;
};

const SP_PER_BP = 65781.76;
const MIN_WIDTH = 0.5;
const RECORD =
  /^([[(hvxkg$])(\d+),(\d+)(?:,-?\d+)?:(-?\d+),(-?\d+)(?::(-?\d+)(?:,(-?\d+),(-?\d+))?)?/;
const HEADER = /^(Input|Unit|Magnification):(?:(\d+):)?(.*)$/;

function projectPath(path: string) {
  const prefix = `${COMPILE_WORKDIR}/`;
  if (!path.startsWith(prefix)) return null;
  const parts: string[] = [];
  for (const part of path.slice(prefix.length).split("/")) {
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else if (part !== "." && part !== "") {
      parts.push(part);
    }
  }
  return parts.join("/");
}

export function parseSynctex(text: string): Synctex {
  const files = new Map<number, string>();
  const pages = new Map<number, Box[]>();
  let unit = 1;
  let magnification = 1000;
  let boxes: Box[] | null = null;
  const open: Box[] = [];
  const toBp = (value: string) => (Number(value) * unit * magnification) / 1000 / SP_PER_BP;

  for (const line of text.split("\n")) {
    if (line.startsWith("Postamble:")) break;
    const header = boxes ? null : HEADER.exec(line);
    if (header) {
      const [, key, tag, value] = header;
      if (key === "Input") {
        const path = projectPath(value ?? "");
        if (path) files.set(Number(tag), path);
      } else if (key === "Unit") unit = Number(value);
      else magnification = Number(value);
      continue;
    }

    const kind = line[0];
    if (kind === "{") {
      boxes = [];
      pages.set(Number(line.slice(1)), boxes);
      open.length = 0;
    } else if (kind === "}") {
      boxes = null;
    } else if (kind === ")" || kind === "]") {
      open.pop();
    } else if (boxes) {
      const record = RECORD.exec(line);
      if (!record) continue;
      const [, , tag, lineNumber, x, y, width, height, depth] = record;
      const origin = { tag: Number(tag), line: Number(lineNumber) };
      if ((kind === "[" || kind === "(") && height !== undefined) {
        const left = toBp(x!);
        const baseline = toBp(y!);
        const box = {
          ...origin,
          vertical: kind === "[",
          left,
          right: left + toBp(width!),
          top: baseline - toBp(height),
          bottom: baseline + toBp(depth!),
          leaves: [],
        };
        boxes.push(box);
        open.push(box);
      } else if (kind !== "h" && kind !== "v") {
        open.at(-1)?.leaves.push({ ...origin, x: toBp(x!) });
      }
    }
  }
  return { files, pages };
}

function distance(box: Box, x: number, y: number) {
  const dx = Math.max(box.left - x, 0, x - box.right);
  const dy = Math.max(box.top - y, 0, y - box.bottom);
  return Math.hypot(dx, dy);
}

function area(box: Box) {
  return (box.right - box.left) * (box.bottom - box.top);
}

function originIn(box: Box, x: number, known: (tag: number) => boolean): Origin | null {
  let best: Leaf | null = null;
  let lineStart = true;
  for (const leaf of box.leaves) {
    const repeatsBox = leaf.tag === box.tag && leaf.line === box.line;
    if (lineStart && repeatsBox) continue;
    lineStart = false;
    if (!known(leaf.tag)) continue;
    const better = best === null || (leaf.x <= x ? best.x > x || leaf.x > best.x : leaf.x < best.x);
    if (better) best = leaf;
  }
  if (best) return best;
  return known(box.tag) ? box : null;
}

function ownLeaves(box: Box) {
  const start = box.leaves.findIndex((leaf) => leaf.tag !== box.tag || leaf.line !== box.line);
  return start === -1 ? [] : box.leaves.slice(start);
}

function rectOf(box: Box, origin: Origin): PdfRect | null {
  const leaves = ownLeaves(box);
  if (leaves.length === 0) {
    if (box.tag !== origin.tag || box.line !== origin.line) return null;
    return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
  }
  const matches = (leaf: Leaf) => leaf.tag === origin.tag && leaf.line === origin.line;
  const first = leaves.findIndex(matches);
  if (first === -1) return null;
  const left = first === 0 ? box.left : leaves[first]!.x;
  const right = leaves[leaves.findLastIndex(matches) + 1]?.x ?? box.right;
  if (right - left < MIN_WIDTH) return null;
  return { left, right, top: box.top, bottom: box.bottom };
}

function contains(outer: PdfRect, inner: PdfRect) {
  return (
    outer.left <= inner.left &&
    outer.right >= inner.right &&
    outer.top <= inner.top &&
    outer.bottom >= inner.bottom
  );
}

function spotOf(synctex: Synctex, origin: Origin): PdfSpot | null {
  const pages = [...synctex.pages.keys()].sort((a, b) => a - b);
  for (const page of pages) {
    const rects: PdfRect[] = [];
    for (const box of synctex.pages.get(page) ?? []) {
      if (box.vertical || area(box) <= 0) continue;
      const rect = rectOf(box, origin);
      if (rect && !rects.some((other) => contains(other, rect))) {
        rects.splice(0, rects.length, ...rects.filter((other) => !contains(rect, other)), rect);
      }
    }
    if (rects.length > 0) return { page, rects };
  }
  return null;
}

export function pdfSpotFor(synctex: Synctex, file: string, line: number): PdfSpot | null {
  const tags = new Set([...synctex.files].filter(([, path]) => path === file).map(([tag]) => tag));
  const lines = new Set<number>();
  for (const boxes of synctex.pages.values()) {
    for (const box of boxes) {
      for (const origin of [box, ...box.leaves]) {
        if (tags.has(origin.tag)) lines.add(origin.line);
      }
    }
  }
  const after = [...lines].filter((l) => l >= line).sort((a, b) => a - b);
  const before = [...lines].filter((l) => l < line).sort((a, b) => b - a);
  for (const candidate of [...after, ...before]) {
    for (const tag of tags) {
      const spot = spotOf(synctex, { tag, line: candidate });
      if (spot) return spot;
    }
  }
  return null;
}

export function sourceAt(
  synctex: Synctex,
  page: number,
  x: number,
  y: number,
  isProjectFile: (path: string) => boolean,
): SourceLocation | null {
  const boxes = (synctex.pages.get(page) ?? []).map((box) => ({
    box,
    distance: distance(box, x, y),
  }));
  const byArea = (a: { box: Box }, b: { box: Box }) => area(a.box) - area(b.box);
  const byDistance = (a: { distance: number }, b: { distance: number }) => a.distance - b.distance;
  const lines = boxes.filter(({ box }) => !box.vertical && area(box) > 0);
  const candidates = [
    ...lines.filter((c) => c.distance === 0).sort(byArea),
    ...lines.filter((c) => c.distance > 0).sort(byDistance),
    ...boxes.filter((c) => c.box.vertical && c.distance === 0).sort(byArea),
  ];

  const known = (tag: number) => {
    const path = synctex.files.get(tag);
    return path !== undefined && isProjectFile(path);
  };
  for (const { box } of candidates) {
    const origin = originIn(box, x, known);
    const file = origin && synctex.files.get(origin.tag);
    if (origin && file) return { file, line: origin.line };
  }
  return null;
}
