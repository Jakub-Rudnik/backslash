import type { DocFile } from "@backslash/shared/doc";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  closeOtherTabs,
  closeTab,
  keepTab,
  moveTab,
  NO_TABS,
  openTab,
  parseStoredTabs,
  reconcileTabs,
  restoreTabs,
  serializeTabs,
  stepTab,
  type TabPosition,
  type Tabs,
} from "@/features/editor/tabs";

const SAVE_DELAY_MS = 500;

function readHash() {
  return window.location.hash.slice(1) || null;
}

function readStored(key: string) {
  try {
    return parseStoredTabs(localStorage.getItem(key));
  } catch {
    return parseStoredTabs(null);
  }
}

interface TabsOptions {
  projectId: string;
  files: DocFile[];
  mainId: string | null;
  ready: boolean;
  previewTabs: boolean;
}

export function useTabs({ projectId, files, mainId, ready, previewTabs }: TabsOptions) {
  const key = `tabs:${projectId}`;
  const [stored] = useState(() => readStored(key));
  const positions = useRef(stored.positions);
  const [state, setState] = useState<Tabs | null>(null);
  const fileIds = useMemo(() => files.map((f) => f.id), [files]);
  const project = { fileIds, mainId, preview: previewTabs };

  let tabs = state ?? NO_TABS;
  if (ready) {
    tabs =
      state === null
        ? restoreTabs(stored, { ...project, hashId: readHash() })
        : reconcileTabs(state, project);
    if (tabs !== state) setState(tabs);
  }

  const latest = useRef<Tabs | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const save = useCallback(() => {
    clearTimeout(saveTimer.current);
    if (latest.current === null) return;
    try {
      localStorage.setItem(key, serializeTabs(latest.current, positions.current));
    } catch {}
  }, [key]);

  useEffect(() => {
    if (!ready) return;
    latest.current = tabs;
    save();
  }, [tabs, ready, save]);

  useEffect(() => {
    window.addEventListener("pagehide", save);
    return () => {
      window.removeEventListener("pagehide", save);
      save();
    };
  }, [save]);

  const activeId = tabs.activeId;
  useEffect(() => {
    if (activeId && readHash() !== activeId) {
      window.history.replaceState(null, "", `#${activeId}`);
    }
  }, [activeId]);

  function update(op: (tabs: Tabs) => Tabs) {
    setState((prev) => (prev === null ? prev : op(reconcileTabs(prev, project))));
  }

  return {
    ...tabs,
    open: (id: string, { keep = false } = {}) =>
      update((s) => openTab(s, id, { preview: previewTabs && !keep })),
    activate: (id: string) => update((s) => ({ ...s, activeId: id })),
    activateAt: (index: number) =>
      update((s) => {
        const tab = index === 8 ? s.tabs.at(-1) : s.tabs[index];
        return tab ? { ...s, activeId: tab.id } : s;
      }),
    step: (delta: number) => update((s) => stepTab(s, delta)),
    keep: (id: string) => update((s) => keepTab(s, id)),
    move: (id: string, index: number) => update((s) => moveTab(s, id, index)),
    close: (id: string) => update((s) => closeTab(s, id)),
    closeOthers: (id: string) => update((s) => closeOtherTabs(s, id)),
    closeAll: () => update(() => NO_TABS),
    positionOf: (id: string): TabPosition | null => positions.current[id] ?? null,
    setPosition: (id: string, position: TabPosition) => {
      positions.current[id] = position;
      clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(save, SAVE_DELAY_MS);
    },
  };
}
