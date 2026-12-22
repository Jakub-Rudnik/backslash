import { parentDir } from "@backslash/shared/doc";
import * as z from "zod";

export interface Tab {
  id: string;
  preview: boolean;
}

export interface Tabs {
  tabs: Tab[];
  activeId: string | null;
}

export const NO_TABS: Tabs = { tabs: [], activeId: null };

export const TabPosition = z.object({
  anchor: z.int().nonnegative(),
  head: z.int().nonnegative(),
  top: z.int().nonnegative(),
});
export type TabPosition = z.infer<typeof TabPosition>;

export type TabPositions = Record<string, TabPosition>;

export interface StoredTabs extends Tabs {
  positions: TabPositions;
}

const StoredTab = z.object({ id: z.string(), preview: z.boolean().catch(false) });

const Stored = z.object({
  tabs: z.array(z.unknown()).catch([]),
  activeId: z.string().nullable().catch(null),
  positions: z.record(z.string(), z.unknown()).catch({}),
});

function parseJson(raw: string | null): unknown {
  try {
    return raw === null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

export function parseStoredTabs(raw: string | null): StoredTabs {
  const stored = Stored.safeParse(parseJson(raw));
  if (!stored.success) return { ...NO_TABS, positions: {} };
  const tabs: Tab[] = [];
  for (const item of stored.data.tabs) {
    const tab = StoredTab.safeParse(item);
    if (!tab.success || tabs.some((t) => t.id === tab.data.id)) continue;
    tabs.push({ ...tab.data, preview: tab.data.preview && !tabs.some((t) => t.preview) });
  }
  const positions: TabPositions = {};
  for (const [id, value] of Object.entries(stored.data.positions)) {
    const position = TabPosition.safeParse(value);
    if (position.success) positions[id] = position.data;
  }
  return { tabs, activeId: stored.data.activeId, positions };
}

export function serializeTabs(state: Tabs, positions: TabPositions) {
  const open = state.tabs.flatMap((t) => (positions[t.id] ? [[t.id, positions[t.id]]] : []));
  return JSON.stringify({ ...state, positions: Object.fromEntries(open) });
}

export interface ProjectFileIds {
  fileIds: readonly string[];
  mainId: string | null;
  /** Whether the main file, shown when no tabs are left, opens as a preview tab. */
  preview: boolean;
}

export interface RestoreOptions extends ProjectFileIds {
  hashId: string | null;
}

export function openTab(state: Tabs, id: string, { preview }: { preview: boolean }): Tabs {
  const open = state.tabs.find((t) => t.id === id);
  if (open) {
    const tabs = preview || !open.preview ? state.tabs : keep(state.tabs, id);
    return { tabs, activeId: id };
  }
  const tab = { id, preview };
  const previewAt = state.tabs.findIndex((t) => t.preview);
  if (preview && previewAt !== -1) {
    return { tabs: state.tabs.with(previewAt, tab), activeId: id };
  }
  const at = state.tabs.findIndex((t) => t.id === state.activeId) + 1 || state.tabs.length;
  return { tabs: state.tabs.toSpliced(at, 0, tab), activeId: id };
}

export function keepTab(state: Tabs, id: string): Tabs {
  return { ...state, tabs: keep(state.tabs, id) };
}

export function closeTab(state: Tabs, id: string): Tabs {
  const at = state.tabs.findIndex((t) => t.id === id);
  if (at === -1) return state;
  const tabs = state.tabs.toSpliced(at, 1);
  if (state.activeId !== id) return { ...state, tabs };
  return { tabs, activeId: (tabs[at] ?? tabs[at - 1])?.id ?? null };
}

export function closeOtherTabs(state: Tabs, id: string): Tabs {
  const tab = state.tabs.find((t) => t.id === id);
  return tab ? { tabs: [tab], activeId: id } : state;
}

export function moveTab(state: Tabs, id: string, index: number): Tabs {
  const tab = state.tabs.find((t) => t.id === id);
  if (!tab) return state;
  const rest = state.tabs.filter((t) => t !== tab);
  return { ...state, tabs: rest.toSpliced(index, 0, { id, preview: false }) };
}

export function stepTab(state: Tabs, delta: number): Tabs {
  const count = state.tabs.length;
  if (count === 0) return state;
  const at = state.tabs.findIndex((t) => t.id === state.activeId);
  return { ...state, activeId: state.tabs[(at + delta + count) % count].id };
}

export function reconcileTabs(state: Tabs, { fileIds, mainId, preview }: ProjectFileIds): Tabs {
  const exists = new Set(fileIds);
  let next = state.tabs
    .filter((t) => !exists.has(t.id))
    .reduce((acc, t) => closeTab(acc, t.id), state);
  if (next.tabs.length > 0 && !next.tabs.some((t) => t.id === next.activeId)) {
    next = { ...next, activeId: next.tabs[0].id };
  }
  if (next.tabs.length === 0 && mainId !== null && exists.has(mainId)) {
    return { tabs: [{ id: mainId, preview }], activeId: mainId };
  }
  return next;
}

export function restoreTabs(stored: Tabs, { hashId, ...files }: RestoreOptions): Tabs {
  const kept = reconcileTabs(stored, { ...files, mainId: null });
  const opened =
    hashId !== null && files.fileIds.includes(hashId)
      ? openTab(kept, hashId, { preview: files.preview })
      : kept;
  return reconcileTabs(opened, files);
}

function keep(tabs: Tab[], id: string) {
  return tabs.map((t) => (t.id === id ? { id, preview: false } : t));
}

export interface TabLabel {
  name: string;
  folder: string;
}

function splitPath(path: string) {
  const parts = path.split("/");
  return { name: parts.at(-1) ?? path, dirs: parts.slice(0, -1) };
}

const folderSuffix = (dirs: string[], depth: number) => dirs.slice(-depth).join("/");

function distinctFolder(dirs: string[], others: string[][]) {
  const deepest = Math.max(dirs.length, ...others.map((o) => o.length));
  for (let depth = 1; depth < deepest; depth++) {
    const folder = folderSuffix(dirs, depth);
    if (others.every((o) => folderSuffix(o, depth) !== folder)) return folder;
  }
  return dirs.join("/");
}

export function tabLabels(paths: readonly string[]): TabLabel[] {
  const split = paths.map(splitPath);
  return split.map(({ name, dirs }, i) => {
    const others = split.filter((s, j) => j !== i && s.name === name).map((s) => s.dirs);
    return { name, folder: others.length > 0 ? distinctFolder(dirs, others) : "" };
  });
}

export function fileNameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function renameSelectionRange(name: string): [number, number] {
  const dot = name.lastIndexOf(".");
  return [0, dot > 0 ? dot : name.length];
}

export type TabRenameResult =
  | { kind: "unchanged" }
  | { kind: "rename"; path: string }
  | { kind: "error"; message: string };

export function resolveTabRename(currentPath: string, input: string): TabRenameResult {
  const trimmed = input.trim();
  const currentName = fileNameOf(currentPath);
  if (!trimmed || trimmed === currentName) return { kind: "unchanged" };
  if (trimmed.includes("/")) return { kind: "error", message: "File name can't contain '/'" };
  const dir = parentDir(currentPath);
  return { kind: "rename", path: dir ? `${dir}/${trimmed}` : trimmed };
}
