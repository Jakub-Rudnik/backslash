import type { DocFile } from "@backslash/shared/doc";
import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "cn";
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { toast } from "sonner";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  fileNameOf,
  renameSelectionRange,
  resolveTabRename,
  tabLabels,
  type Tab,
} from "@/features/editor/tabs";
import type { Peer } from "@/features/editor/use-collab";
import { fileIcon } from "@/features/files/mime";

const TAB_DRAG = "application/x-backslash-tab";
const MAX_PEER_DOTS = 3;

// Chrome-style: the active tab is the editor's own background, rounded on top, and its
// outline curves out into the strip's bottom line ("feet"), so the two read as one surface.
const FOOT =
  "before:absolute before:bottom-0 before:size-[calc(var(--radius)+1px)] after:absolute after:bottom-0 after:size-[calc(var(--radius)+1px)] before:-left-[calc(var(--radius)+1px)] after:-right-[calc(var(--radius)+1px)] before:bg-[radial-gradient(circle_at_0_0,transparent_var(--radius),var(--border)_var(--radius),var(--border)_calc(var(--radius)+1px),var(--background)_calc(var(--radius)+1px))] after:bg-[radial-gradient(circle_at_100%_0,transparent_var(--radius),var(--border)_var(--radius),var(--border)_calc(var(--radius)+1px),var(--background)_calc(var(--radius)+1px))]";
const ACTIVE_TAB = `z-1 border-border bg-background text-foreground ${FOOT}`;
const INACTIVE_TAB =
  "text-muted-foreground hover:text-foreground before:absolute before:inset-x-0.5 before:top-0.75 before:bottom-1 before:rounded-md before:transition-colors hover:before:bg-foreground/6";
// A short line on each inactive tab's left, hidden next to the active or hovered tab.
const SEPARATOR =
  "absolute inset-y-2.5 -left-px w-px bg-border group-hover/tab:hidden [[data-tab]:first-child>&]:hidden [[data-active]+[data-tab]>&]:hidden [[data-tab]:hover+[data-tab]>&]:hidden";

export interface TabActions {
  activate: (id: string) => void;
  keep: (id: string) => void;
  move: (id: string, index: number) => void;
  close: (id: string) => void;
  closeOthers: (id: string) => void;
  closeAll: () => void;
  reveal: (id: string) => void;
  rename: (id: string, path: string) => string | null;
}

interface TabStripProps {
  tabs: Tab[];
  activeId: string | null;
  files: DocFile[];
  peers: Peer[];
  errorCounts: ReadonlyMap<string, number>;
  readOnly?: boolean;
  renamingId: string | null;
  onStartRename: (id: string) => void;
  onEndRename: (restoreFocus: boolean) => void;
  actions: TabActions;
}

type DropTarget = { id: string; after: boolean };

function TabNameInput({
  path,
  onCommit,
  onDone,
}: {
  path: string;
  onCommit: (nextPath: string) => string | null;
  onDone: (restoreFocus: boolean) => void;
}) {
  const initial = fileNameOf(path);
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const finishedRef = useRef(false);

  function finish(restoreFocus: boolean) {
    if (finishedRef.current) return;
    finishedRef.current = true;
    onDone(restoreFocus);
  }

  function attemptCommit(): string | null {
    const result = resolveTabRename(path, value);
    if (result.kind === "unchanged") return null;
    if (result.kind === "error") return result.message;
    return onCommit(result.path);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      const err = attemptCommit();
      if (err) {
        setError(err);
        return;
      }
      finish(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      finish(true);
    }
  }

  function onBlur() {
    if (finishedRef.current) return;
    const err = attemptCommit();
    if (err && err !== error) toast.error(err);
    finish(false);
  }

  return (
    <Tooltip open={error !== null}>
      <TooltipTrigger
        render={
          <input
            ref={(el) => {
              if (!el || el.dataset.ready) return;
              el.dataset.ready = "1";
              el.focus();
              const [start, end] = renameSelectionRange(initial);
              el.setSelectionRange(start, end);
            }}
            value={value}
            aria-label="Rename file"
            aria-invalid={error !== null}
            title={error ?? undefined}
            spellCheck={false}
            onChange={(e) => {
              setValue(e.target.value);
              setError(null);
            }}
            onKeyDown={onKeyDown}
            onBlur={onBlur}
            className="h-6 w-40 min-w-20 rounded-md border bg-background px-1.5 font-mono text-xs outline-none select-text focus-visible:ring-2 focus-visible:ring-ring/40 aria-invalid:border-destructive aria-invalid:focus-visible:ring-destructive/30"
          />
        }
      />
      {error && (
        <TooltipContent side="bottom" align="start" role="alert">
          {error}
        </TooltipContent>
      )}
    </Tooltip>
  );
}

function PeerDots({ peers }: { peers: Peer[] }) {
  if (peers.length === 0) return null;
  const extra = peers.length - MAX_PEER_DOTS;
  return (
    <span
      className="flex shrink-0 items-center -space-x-1"
      title={peers.map((p) => p.user.name).join(", ")}
    >
      {peers.slice(0, MAX_PEER_DOTS).map((p) => (
        <span
          key={p.clientId}
          className="size-2.5 rounded-full border border-background"
          style={{ backgroundColor: p.user.color }}
        />
      ))}
      {extra > 0 && <span className="pl-1.5 text-[0.625rem] tabular-nums">+{extra}</span>}
    </span>
  );
}

export function TabStrip({
  tabs,
  activeId,
  files,
  peers,
  errorCounts,
  readOnly = false,
  renamingId,
  onStartRename,
  onEndRename,
  actions,
}: TabStripProps) {
  const stripRef = useRef<HTMLDivElement>(null);
  const skipMenuFocusRef = useRef(false);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [drop, setDrop] = useState<DropTarget | null>(null);
  const open = tabs.flatMap((tab) => {
    const file = files.find((f) => f.id === tab.id);
    return file ? [{ tab, file }] : [];
  });
  const labels = tabLabels(open.map((o) => o.file.path));
  const menuTab = open.find((o) => o.tab.id === menuId)?.tab;
  const activeRenamingId = readOnly ? null : renamingId;
  const scrollTargetId = activeRenamingId ?? activeId;

  useEffect(() => {
    if (!scrollTargetId) return;
    stripRef.current
      ?.querySelector(`[data-tab="${CSS.escape(scrollTargetId)}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [scrollTargetId]);

  function tabAt(target: EventTarget | null) {
    const el = target instanceof Element ? target.closest<HTMLElement>("[data-tab]") : null;
    return el?.dataset.tab ?? null;
  }

  function dropTarget(e: DragEvent<HTMLElement>, id: string): DropTarget {
    const rect = e.currentTarget.getBoundingClientRect();
    return { id, after: e.clientX > rect.left + rect.width / 2 };
  }

  function onDrop(e: DragEvent<HTMLElement>, id: string) {
    const dragged = e.dataTransfer.getData(TAB_DRAG);
    setDrop(null);
    if (!dragged || dragged === id) return;
    e.preventDefault();
    const { after } = dropTarget(e, id);
    const from = tabs.findIndex((t) => t.id === dragged);
    const to = tabs.findIndex((t) => t.id === id) + (after ? 1 : 0);
    actions.move(dragged, to > from ? to - 1 : to);
  }

  return (
    <ContextMenu
      open={menuTab !== undefined}
      onOpenChange={(next, details) => {
        if (!next) return setMenuId(null);
        const id = tabAt(details.event.target);
        if (!id) return details.cancel();
        skipMenuFocusRef.current = false;
        setMenuId(id);
      }}
    >
      <ContextMenuTrigger
        ref={stripRef}
        role="tablist"
        aria-label="Open files"
        onContextMenu={(e) => {
          if (!(e.target instanceof HTMLInputElement)) return;
          e.preventBaseUIHandler();
          e.stopPropagation();
        }}
        onWheel={(e) => {
          if (e.deltaX === 0) e.currentTarget.scrollLeft += e.deltaY;
        }}
        className="flex h-10 shrink-0 items-end overflow-x-auto overflow-y-hidden bg-muted px-(--radius) shadow-[inset_0_-1px_0_var(--border)] [scrollbar-width:none] dark:bg-muted/40"
      >
        {open.map(({ tab, file }, i) => {
          const active = tab.id === activeId;
          const renaming = tab.id === activeRenamingId;
          const errors = errorCounts.get(tab.id) ?? 0;
          const { name, folder } = labels[i];
          return (
            <div
              key={tab.id}
              data-tab={tab.id}
              data-active={active || undefined}
              draggable={!renaming}
              title={file.path}
              onDragStart={(e) => {
                if (renaming) {
                  e.preventDefault();
                  return;
                }
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData(TAB_DRAG, tab.id);
              }}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes(TAB_DRAG)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                const next = dropTarget(e, tab.id);
                if (drop?.id !== next.id || drop.after !== next.after) setDrop(next);
              }}
              onDragLeave={(e) => {
                if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)))
                  setDrop(null);
              }}
              onDrop={(e) => onDrop(e, tab.id)}
              onDragEnd={() => setDrop(null)}
              onMouseDown={(e) => {
                if (e.button === 1) e.preventDefault();
              }}
              onAuxClick={(e) => {
                if (e.button !== 1) return;
                e.preventDefault();
                actions.close(tab.id);
              }}
              className={cn(
                "group/tab relative flex h-8.5 max-w-60 shrink-0 items-center rounded-t-lg border border-b-0 border-transparent text-sm select-none",
                active ? ACTIVE_TAB : INACTIVE_TAB,
              )}
            >
              {!active && <span aria-hidden className={SEPARATOR} />}
              {drop?.id === tab.id && (
                <span
                  aria-hidden
                  className={cn(
                    "absolute inset-y-1.5 z-10 w-0.5 rounded-full bg-primary",
                    drop.after ? "-right-px" : "-left-px",
                  )}
                />
              )}
              {renaming ? (
                <div className="relative flex h-full min-w-0 items-center gap-1.5 rounded-[inherit] pr-2 pl-3">
                  <HugeiconsIcon icon={fileIcon(file)} className="size-4 shrink-0" />
                  <TabNameInput
                    key={tab.id}
                    path={file.path}
                    onCommit={(nextPath) => actions.rename(tab.id, nextPath)}
                    onDone={onEndRename}
                  />
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => actions.activate(tab.id)}
                    onDoubleClick={() => actions.keep(tab.id)}
                    className="relative flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-[inherit] pr-1 pl-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset"
                  >
                    <HugeiconsIcon icon={fileIcon(file)} className="size-4 shrink-0" />
                    <span
                      className={cn(
                        "truncate",
                        tab.preview && "italic",
                        errors > 0 && "text-destructive",
                      )}
                    >
                      {name}
                    </span>
                    {folder && (
                      <span className="max-w-24 shrink-[2] truncate text-xs text-muted-foreground">
                        {folder}
                      </span>
                    )}
                    {errors > 0 && (
                      <span
                        className="shrink-0 text-xs font-medium text-destructive tabular-nums"
                        aria-label={`${errors} compile ${errors === 1 ? "error" : "errors"}`}
                      >
                        {errors}
                      </span>
                    )}
                    <PeerDots peers={peers.filter((p) => p.fileId === tab.id)} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Close ${name}`}
                    title="Close (Alt+W)"
                    onClick={() => actions.close(tab.id)}
                    className={cn(
                      "relative mr-1.5 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground opacity-0 group-hover/tab:opacity-100 hover:bg-foreground/10 hover:text-foreground focus-visible:opacity-100 pointer-coarse:opacity-100",
                      active && "opacity-100",
                    )}
                  >
                    <HugeiconsIcon icon={Cancel01Icon} className="size-3.5" />
                  </button>
                </>
              )}
            </div>
          );
        })}
      </ContextMenuTrigger>
      <ContextMenuContent
        className="w-56"
        finalFocus={() => {
          if (!skipMenuFocusRef.current) return true;
          skipMenuFocusRef.current = false;
          return false;
        }}
      >
        {menuTab && (
          <>
            <DropdownMenuItem onClick={() => actions.close(menuTab.id)}>
              Close
              {menuTab.id === activeId && <DropdownMenuShortcut>Alt+W</DropdownMenuShortcut>}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={open.length < 2}
              onClick={() => actions.closeOthers(menuTab.id)}
            >
              Close others
            </DropdownMenuItem>
            <DropdownMenuItem onClick={actions.closeAll}>Close all</DropdownMenuItem>
            <DropdownMenuSeparator />
            {menuTab.preview && (
              <DropdownMenuItem onClick={() => actions.keep(menuTab.id)}>
                Keep open
              </DropdownMenuItem>
            )}
            {!readOnly && (
              <DropdownMenuItem
                onClick={() => {
                  skipMenuFocusRef.current = true;
                  onStartRename(menuTab.id);
                }}
              >
                Rename
                {menuTab.id === activeId && <DropdownMenuShortcut>F2</DropdownMenuShortcut>}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={() => actions.reveal(menuTab.id)}>
              Reveal in Files
            </DropdownMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
