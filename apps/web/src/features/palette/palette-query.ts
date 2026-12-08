export type PaletteMode = "files" | "commands" | "headings";

const PREFIXES: Record<string, PaletteMode> = { ">": "commands", "@": "headings" };

export function parsePaletteInput(input: string): { mode: PaletteMode; query: string } {
  const mode = PREFIXES[input[0]];
  return mode ? { mode, query: input.slice(1).trim() } : { mode: "files", query: input.trim() };
}

export function filterPalette<T>(items: T[], query: string, label: (item: T) => string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return items;
  return items
    .flatMap((item) => {
      const text = label(item).toLowerCase();
      if (!words.every((w) => text.includes(w))) return [];
      return [{ item, at: text.indexOf(words[0]), length: text.length }];
    })
    .toSorted((a, b) => a.at - b.at || a.length - b.length)
    .map((m) => m.item);
}
