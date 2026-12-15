import { COMPILE_WORKDIR } from "@backslash/shared";

export type SourceLocation = { file: string; line: number };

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
        const path = projectPath(value);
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
        const left = toBp(x);
        const baseline = toBp(y);
        const box = {
          ...origin,
          vertical: kind === "[",
          left,
          right: left + toBp(width),
          top: baseline - toBp(height),
          bottom: baseline + toBp(depth),
          leaves: [],
        };
        boxes.push(box);
        open.push(box);
      } else if (kind !== "h" && kind !== "v") {
        open.at(-1)?.leaves.push({ ...origin, x: toBp(x) });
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
