import { isInFolder, parentDir, type DocFile } from "@backslash/shared/doc";
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  Copy01Icon,
  Delete02Icon,
  Download04Icon,
  FileAddIcon,
  FileViewIcon,
  Folder01Icon,
  FolderAddIcon,
  FolderMoveToIcon,
  Image01Icon,
  MoreHorizontalIcon,
  PencilEdit01Icon,
  StarIcon,
  Upload04Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "cn";
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Peer } from "@/features/editor/use-collab";
import type { ProjectFiles } from "@/features/files/use-project-files";
import type { useUpload } from "@/features/files/use-upload";
import { downloadFile, downloadZip } from "@/features/files/download";
import { carriesFiles, isOwnDrag, startFileDrag } from "@/features/files/file-drag";
import { fileIcon } from "@/features/files/mime";
import { fromFileList } from "@/features/files/upload-sources";
import { usePreferences } from "@/hooks/use-preferences";

type FileTreeProps = {
  projectId: string;
  project: ProjectFiles;
  upload: ReturnType<typeof useUpload>;
  readOnly?: boolean;
  activeId: string | null;
  peers: Peer[];
  onOpen: (id: string, keep?: boolean) => void;
  onCanCollapseChange?: (canCollapse: boolean | null) => void;
  className?: string;
  ref?: Ref<FileTreeHandle>;
};

export interface FileTreeHandle {
  startCreate: (kind: "create" | "create-folder") => void;
  pickFiles: () => void;
  reveal: (id: string) => void;
  collapseAll: () => void;
}

export const FILE_TREE_DROP = "[data-file-tree-drop]";

type DirNode = { kind: "dir"; name: string; path: string; children: TreeNode[] };
type FileNode = { kind: "file"; name: string; path: string; file: DocFile };
type TreeNode = DirNode | FileNode;

type Editing =
  | { kind: "create"; dir: string }
  | { kind: "create-folder"; dir: string }
  | { kind: "paste"; dir: string; path: string; data: Blob }
  | { kind: "rename-file"; id: string; path: string }
  | { kind: "rename-folder"; path: string };

type Entry = { kind: "file"; id: string; path: string } | { kind: "folder"; path: string };

type MenuTarget = Entry | { kind: "selection"; items: Entry[] } | { kind: "root" };

function allFolders(nodes: TreeNode[]): string[] {
  return nodes.flatMap((n) => (n.kind === "dir" ? [n.path, ...allFolders(n.children)] : []));
}

function entryPaths(nodes: TreeNode[], collapsed: ReadonlySet<string> = new Set()): string[] {
  return nodes.flatMap((n) =>
    n.kind === "file"
      ? [n.path]
      : [n.path, ...(collapsed.has(n.path) ? [] : entryPaths(n.children, collapsed))],
  );
}

function buildTree(files: DocFile[], folders: string[]): TreeNode[] {
  const root: DirNode = { kind: "dir", name: "", path: "", children: [] };
  const dirNode = (segs: string[]) => {
    let dir = root;
    for (const [i, name] of segs.entries()) {
      let next = dir.children.find((c): c is DirNode => c.kind === "dir" && c.name === name);
      if (!next) {
        next = { kind: "dir", name, path: segs.slice(0, i + 1).join("/"), children: [] };
        dir.children.push(next);
      }
      dir = next;
    }
    return dir;
  };
  for (const folder of folders) dirNode(folder.split("/"));
  for (const file of files) {
    const segs = file.path.split("/");
    dirNode(segs.slice(0, -1)).children.push({
      kind: "file",
      name: segs.at(-1)!,
      path: file.path,
      file,
    });
  }
  const sort = (nodes: TreeNode[]) => {
    nodes.sort((a, b) =>
      a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1,
    );
    for (const n of nodes) if (n.kind === "dir") sort(n.children);
  };
  sort(root.children);
  return root.children;
}

const indent = (depth: number) => ({ paddingLeft: 8 + depth * 14 });

function PathInput({
  initial,
  suggested = false,
  depth,
  onSubmit,
  onCancel,
}: {
  initial: string;
  suggested?: boolean;
  depth: number;
  onSubmit: (path: string) => string | null;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);

  function submit() {
    const path = value.trim();
    if (!path || (path === initial && !suggested)) return onCancel();
    setError(onSubmit(path));
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Enter") submit();
    if (e.key === "Escape") onCancel();
  }

  return (
    <div className="py-0.5 pr-2" style={indent(depth)}>
      <input
        ref={(el) => {
          if (!el || el.dataset.ready) return;
          el.dataset.ready = "1";
          el.focus();
          const start = initial.lastIndexOf("/") + 1;
          const dot = initial.lastIndexOf(".");
          el.setSelectionRange(start, dot > start ? dot : initial.length);
        }}
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => {
          const path = value.trim();
          if (!path || (path === initial && !suggested) || onSubmit(path)) onCancel();
        }}
        aria-invalid={!!error}
        spellCheck={false}
        className="h-7 w-full rounded-md border bg-background px-2 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/40 aria-invalid:border-destructive"
      />
      {error && <p className="mt-1 text-xs text-destructive">{error}</p>}
    </div>
  );
}

function RowMenu({ children }: { children: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="More actions"
        className="mr-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 group-hover/row:opacity-100 hover:bg-foreground/10 focus-visible:opacity-100 data-popup-open:opacity-100 pointer-coarse:opacity-100"
      >
        <HugeiconsIcon icon={MoreHorizontalIcon} className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

function freePath(dir: string, name: string, taken: ReadonlySet<string>) {
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let i = 1; ; i++) {
    const base = i === 1 ? name : `${stem}-${i}${ext}`;
    const path = dir ? `${dir}/${base}` : base;
    if (!taken.has(path)) return path;
  }
}

function canMove(item: Entry, dir: string) {
  if (parentDir(item.path) === dir) return false;
  return item.kind === "file" || !(dir === item.path || isInFolder(dir, item.path));
}

function canMoveAll(items: Entry[], dir: string) {
  return (
    items.some((i) => canMove(i, dir)) &&
    items.every((i) => parentDir(i.path) === dir || canMove(i, dir))
  );
}

function containsMain(items: Entry[], mainPath: string | null) {
  if (mainPath === null) return false;
  return items.some(
    (i) => i.path === mainPath || (i.kind === "folder" && isInFolder(mainPath, i.path)),
  );
}

export function FileTree({
  projectId,
  project,
  upload,
  readOnly = false,
  activeId,
  peers,
  onOpen,
  onCanCollapseChange,
  className,
  ref,
}: FileTreeProps) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [dropDir, setDropDir] = useState<string | null>(null);
  const dragged = useRef<Entry[] | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const [referenceHint, setReferenceHint] = useState(false);
  const { preferences, update: updatePreferences } = usePreferences();
  const [picked, setPicked] = useState<{ path: string; activeId: string | null } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuTarget, setMenuTarget] = useState<MenuTarget>({ kind: "root" });
  const fileInput = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const uploadDir = useRef("");
  const [editingState, setEditing] = useState<Editing | null>(null);
  const [deletingState, setDeleting] = useState<Entry[] | null>(null);
  const editing = readOnly ? null : editingState;
  const deleting = readOnly ? null : deletingState;
  const tree = buildTree(project.files, project.folders);
  const mainPath = project.files.find((f) => f.id === project.mainId)?.path ?? null;
  const activePath = project.files.find((f) => f.id === activeId)?.path ?? null;
  const folders = allFolders(tree);
  const canCollapse = tree.some((n) => n.kind === "dir" && !collapsed.has(n.path));
  const current =
    picked &&
    picked.activeId === activeId &&
    (picked.path === "" || entryPaths(tree).includes(picked.path))
      ? picked.path
      : (activePath ?? "");
  const currentDir = current === "" || folders.includes(current) ? current : parentDir(current);
  const selection = readOnly
    ? []
    : entryPaths(tree)
        .filter((p) => selected.has(p))
        .filter((p, _, all) => !all.some((dir) => isInFolder(p, dir)))
        .map(entryAt);

  function toggle(path: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }

  function pickFiles(dir: string) {
    uploadDir.current = dir;
    fileInput.current?.click();
  }

  useEffect(() => {
    onCanCollapseChange?.(canCollapse);
  }, [canCollapse, onCanCollapseChange]);

  useEffect(() => {
    return () => onCanCollapseChange?.(null);
  }, [onCanCollapseChange]);

  function reveal(id: string) {
    const file = project.files.find((f) => f.id === id);
    if (!file) return;
    setCollapsed((prev) => new Set([...prev].filter((dir) => !isInFolder(file.path, dir))));
    pick(file.path);
    requestAnimationFrame(() =>
      rootRef.current
        ?.querySelector(`[data-entry="${CSS.escape(file.path)}"]`)
        ?.scrollIntoView({ block: "nearest" }),
    );
  }

  function pick(path: string, id = activeId) {
    setPicked({ path, activeId: id });
  }

  function dirAt(el: EventTarget | null) {
    const row = el instanceof Element ? el.closest<HTMLElement>("[data-dir]") : null;
    return row?.dataset.dir ?? "";
  }

  function expand(dir: string) {
    setCollapsed((prev) => new Set([...prev].filter((p) => p !== dir)));
  }

  function remindReferences() {
    if (!preferences.hideReferenceHint) setReferenceHint(true);
  }

  function entryAt(path: string): Entry {
    const file = project.files.find((f) => f.path === path);
    return file ? { kind: "file", id: file.id, path } : { kind: "folder", path };
  }

  const inSelection = (item: Entry) => selection.length > 1 && selected.has(item.path);

  function targetFor(item: Entry): MenuTarget {
    return inSelection(item) ? { kind: "selection", items: selection } : item;
  }

  function targetOf(el: EventTarget | null): MenuTarget {
    const row = el instanceof Element ? el.closest<HTMLElement>("[data-entry]") : null;
    const path = row?.dataset.entry;
    return path === undefined ? { kind: "root" } : targetFor(entryAt(path));
  }

  function select(e: MouseEvent, path: string) {
    if (readOnly) return false;
    const from = anchor.current ?? activePath;
    if (e.shiftKey && from !== null) {
      const order = entryPaths(tree, collapsed);
      const [a, b] = [order.indexOf(from), order.indexOf(path)];
      if (a !== -1 && b !== -1) {
        setSelected(new Set(order.slice(Math.min(a, b), Math.max(a, b) + 1)));
        return true;
      }
    }
    anchor.current = path;
    if (e.ctrlKey || e.metaKey) {
      setSelected((prev) => {
        const next = new Set(prev.size > 0 || from === null ? prev : [from]);
        if (!next.delete(path)) next.add(path);
        return next;
      });
      return true;
    }
    setSelected(new Set());
    return false;
  }

  function filesIn(items: Entry[]) {
    return items.flatMap((item) => {
      const base = parentDir(item.path);
      return project.files
        .filter((f) => (item.kind === "file" ? f.id === item.id : isInFolder(f.path, item.path)))
        .map((file) => ({ file, path: base ? file.path.slice(base.length + 1) : file.path }));
    });
  }

  function dragProps(item: Entry) {
    if (editing) return {};
    return {
      draggable: true,
      onDragStart: (e: DragEvent) => {
        const items = inSelection(item) ? selection : [item];
        if (!inSelection(item)) setSelected(new Set());
        if (!readOnly) dragged.current = items;
        e.dataTransfer.effectAllowed = readOnly ? "copy" : "copyMove";
        e.dataTransfer.setData("text/plain", items.map((i) => i.path).join("\n"));
        startFileDrag(e.dataTransfer, projectId, filesIn(items));
      },
      onDragEnd: () => {
        dragged.current = null;
        setDropDir(null);
      },
    };
  }

  function movedItems(dt: DataTransfer) {
    if (!isOwnDrag(dt)) dragged.current = null;
    return dragged.current;
  }

  function onDragOver(e: DragEvent) {
    if (readOnly) return;
    const dir = dirAt(e.target);
    const items = movedItems(e.dataTransfer);
    if (items) {
      if (!canMoveAll(items, dir)) return setDropDir(null);
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setDropDir(dir);
    } else if (carriesFiles(e.dataTransfer)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      setDropDir(dir);
    }
  }

  function moveAll(items: Entry[], dir: string) {
    let moved = false;
    for (const item of items.filter((i) => canMove(i, dir))) {
      const to = dir ? `${dir}/${baseName(item.path)}` : baseName(item.path);
      const error =
        item.kind === "file"
          ? attempt(
              () => project.validatePath(to, item.id),
              () => project.rename(item.id, to),
            )
          : attempt(
              () => project.validateFolderRename(item.path, to),
              () => project.renameFolder(item.path, to),
            );
      if (error) toast.error(`Couldn't move ${item.path}: ${error}`);
      else moved = true;
    }
    setSelected(new Set());
    if (!moved) return;
    expand(dir);
    remindReferences();
  }

  function onDrop(e: DragEvent) {
    setDropDir(null);
    const items = movedItems(e.dataTransfer);
    dragged.current = null;
    if (items) {
      e.preventDefault();
      if (!readOnly && canMoveAll(items, dirAt(e.target))) moveAll(items, dirAt(e.target));
      return;
    }
    if (!carriesFiles(e.dataTransfer)) return;
    e.preventDefault();
    if (readOnly) return;
    upload.drop(e.dataTransfer, dirAt(e.target));
  }

  function onPaste(e: ClipboardEvent) {
    if (readOnly || editing || e.target instanceof HTMLInputElement) return;
    const files = [...e.clipboardData.files];
    const [file] = files;
    if (!file) return;
    e.preventDefault();
    const dir = currentDir;
    if (files.length > 1 || !file.type.startsWith("image/")) {
      void upload.start(fromFileList(files), dir);
      return;
    }
    const taken = new Set([...project.files.map((f) => f.path), ...project.folders]);
    expand(dir);
    setEditing({ kind: "paste", dir, path: freePath(dir, file.name, taken), data: file });
  }

  function startCreate(kind: "create" | "create-folder", dir: string) {
    expand(dir);
    setEditing({ kind, dir });
  }

  useImperativeHandle(ref, () => ({
    startCreate: (kind) => startCreate(kind, ""),
    pickFiles: () => pickFiles(""),
    reveal,
    collapseAll: () => setCollapsed(new Set(folders)),
  }));

  function attempt(validate: () => string | null, run: () => void): string | null {
    if (readOnly) return "Read-only";
    const error = validate();
    if (error) return error;
    try {
      run();
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
    setEditing(null);
    return null;
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape") return setSelected(new Set());
    if (readOnly || editing || e.target instanceof HTMLInputElement) return;
    const row = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-entry]") : null;
    const focused = row?.dataset.entry;
    const items = selection.length > 0 ? selection : focused ? [entryAt(focused)] : [];
    if (items.length === 0) return;
    if (e.key === "F2" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      if (items.length !== 1) return;
      e.preventDefault();
      e.stopPropagation();
      const [item] = items;
      setEditing(
        item.kind === "file"
          ? { kind: "rename-file", id: item.id, path: item.path }
          : { kind: "rename-folder", path: item.path },
      );
      return;
    }
    const isDelete = e.key === "Delete" || (e.key === "Backspace" && e.metaKey);
    if (!isDelete) return;
    e.preventDefault();
    if (containsMain(items, mainPath)) {
      toast.error("Can't delete the main file, choose another main file first");
      return;
    }
    setDeleting(items);
  }

  function confirmDelete() {
    if (!deleting || readOnly) return;
    for (const item of deleting) {
      if (item.kind === "file") project.remove(item.id);
      else project.removeFolder(item.path);
    }
    setDeleting(null);
    setSelected(new Set());
  }

  function download(item: Entry) {
    const fail = (err: unknown) => {
      toast.error(
        `Couldn't download ${item.path}: ${err instanceof Error ? err.message : String(err)}`,
      );
    };
    if (item.kind === "folder") {
      const files = project.files.filter((f) => isInFolder(f.path, item.path));
      if (files.length === 0) return;
      const name = `${baseName(item.path)}.zip`;
      downloadZip(projectId, files, name, parentDir(item.path)).catch(fail);
      return;
    }
    const file = project.files.find((f) => f.id === item.id);
    if (file) downloadFile(projectId, file).catch(fail);
  }

  async function copyPath(path: string) {
    try {
      await navigator.clipboard.writeText(path);
    } catch {
      toast.error(`Couldn't copy ${path} to the clipboard`);
    }
  }

  function renderShareItems(item: Entry) {
    const empty =
      item.kind === "folder" && !project.files.some((f) => isInFolder(f.path, item.path));
    return (
      <>
        <DropdownMenuItem disabled={empty} onClick={() => download(item)}>
          <HugeiconsIcon icon={Download04Icon} />
          {item.kind === "folder" ? "Download as ZIP" : "Download"}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => void copyPath(item.path)}>
          <HugeiconsIcon icon={Copy01Icon} />
          Copy path
        </DropdownMenuItem>
      </>
    );
  }

  function renderCreate(dir: string, depth: number) {
    if (editing?.kind === "paste" && editing.dir === dir) {
      const { path: initial, data } = editing;
      return (
        <PathInput
          initial={initial}
          suggested
          depth={depth}
          onCancel={() => setEditing(null)}
          onSubmit={(path) =>
            attempt(
              () => project.validatePath(path),
              () => void upload.start([{ path, data }], ""),
            )
          }
        />
      );
    }
    if (editing?.kind !== "create" && editing?.kind !== "create-folder") return null;
    if (editing.dir !== dir) return null;
    return (
      <PathInput
        initial={dir ? `${dir}/` : ""}
        depth={depth}
        onCancel={() => setEditing(null)}
        onSubmit={(path) =>
          editing.kind === "create"
            ? attempt(
                () => project.validatePath(path),
                () => onOpen(project.create(path), true),
              )
            : attempt(
                () => project.validateFolderPath(path),
                () => project.createFolder(path),
              )
        }
      />
    );
  }

  function renderMoveTo(items: Entry[], label = "Move to…") {
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <HugeiconsIcon icon={FolderMoveToIcon} />
          {label}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {["", ...folders].map((dir) => (
            <DropdownMenuItem
              key={dir}
              disabled={!canMoveAll(items, dir)}
              onClick={() => moveAll(items, dir)}
            >
              <HugeiconsIcon icon={Folder01Icon} />
              <span className="truncate">{dir || "Project root"}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  }

  function renderOpen(item: Entry) {
    if (item.kind !== "file") return null;
    return (
      <>
        <DropdownMenuItem onClick={() => onOpen(item.id, true)}>
          <HugeiconsIcon icon={FileViewIcon} />
          Open
        </DropdownMenuItem>
        <DropdownMenuSeparator />
      </>
    );
  }

  function menuItems(target: MenuTarget) {
    if (readOnly)
      return target.kind === "file" || target.kind === "folder" ? (
        <>
          {renderOpen(target)}
          {renderShareItems(target)}
        </>
      ) : null;
    if (target.kind === "selection") {
      const hasMain = containsMain(target.items, mainPath);
      const count = `${target.items.length} items`;
      return (
        <>
          {renderMoveTo(target.items, `Move ${count} to…`)}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            disabled={hasMain}
            title={hasMain ? "Includes the main file" : undefined}
            onClick={() => setDeleting(target.items)}
          >
            <HugeiconsIcon icon={Delete02Icon} />
            Delete {count}
            <DropdownMenuShortcut>Del</DropdownMenuShortcut>
          </DropdownMenuItem>
        </>
      );
    }
    if (target.kind === "root") {
      return (
        <>
          <DropdownMenuItem onClick={() => startCreate("create", "")}>
            <HugeiconsIcon icon={FileAddIcon} />
            New file
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => startCreate("create-folder", "")}>
            <HugeiconsIcon icon={FolderAddIcon} />
            New folder
          </DropdownMenuItem>
          <DropdownMenuItem disabled={upload.busy} onClick={() => pickFiles("")}>
            <HugeiconsIcon icon={Upload04Icon} />
            Upload files
          </DropdownMenuItem>
        </>
      );
    }
    if (target.kind === "folder") {
      const hasMain = mainPath !== null && isInFolder(mainPath, target.path);
      const isImageFolder = target.path === project.imageFolder;
      return (
        <>
          <DropdownMenuItem onClick={() => startCreate("create", target.path)}>
            <HugeiconsIcon icon={FileAddIcon} />
            New file here
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => startCreate("create-folder", target.path)}>
            <HugeiconsIcon icon={FolderAddIcon} />
            New folder here
          </DropdownMenuItem>
          <DropdownMenuItem disabled={upload.busy} onClick={() => pickFiles(target.path)}>
            <HugeiconsIcon icon={Upload04Icon} />
            Upload here
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => setEditing({ kind: "rename-folder", path: target.path })}
          >
            <HugeiconsIcon icon={PencilEdit01Icon} />
            Rename
            <DropdownMenuShortcut>F2</DropdownMenuShortcut>
          </DropdownMenuItem>
          {renderMoveTo([target])}
          {!isImageFolder && (
            <DropdownMenuItem onClick={() => project.setImageFolder(target.path)}>
              <HugeiconsIcon icon={Image01Icon} />
              Paste images here
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          {renderShareItems(target)}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            disabled={hasMain}
            title={hasMain ? "Contains the main file" : undefined}
            onClick={() => setDeleting([target])}
          >
            <HugeiconsIcon icon={Delete02Icon} />
            Delete folder
            <DropdownMenuShortcut>Del</DropdownMenuShortcut>
          </DropdownMenuItem>
        </>
      );
    }
    const isMain = target.id === project.mainId;
    return (
      <>
        {renderOpen(target)}
        <DropdownMenuItem
          onClick={() => setEditing({ kind: "rename-file", id: target.id, path: target.path })}
        >
          <HugeiconsIcon icon={PencilEdit01Icon} />
          Rename
          <DropdownMenuShortcut>F2</DropdownMenuShortcut>
        </DropdownMenuItem>
        {renderMoveTo([target])}
        {project.canBeMain(target.path) && !isMain && (
          <DropdownMenuItem onClick={() => project.setMain(target.id)}>
            <HugeiconsIcon icon={StarIcon} />
            Set as main file
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        {renderShareItems(target)}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          disabled={isMain}
          title={isMain ? "Choose another main file first" : undefined}
          onClick={() => setDeleting([target])}
        >
          <HugeiconsIcon icon={Delete02Icon} />
          Delete
          <DropdownMenuShortcut>Del</DropdownMenuShortcut>
        </DropdownMenuItem>
      </>
    );
  }

  const menuContent = menuItems(menuTarget);

  function renderNodes(nodes: TreeNode[], depth: number): ReactNode {
    return nodes.map((node) =>
      node.kind === "dir" ? renderDir(node, depth) : renderFile(node, depth),
    );
  }

  function renderDir(node: DirNode, depth: number) {
    const open = !collapsed.has(node.path);
    const isImageFolder = node.path === project.imageFolder;
    if (editing?.kind === "rename-folder" && editing.path === node.path) {
      return (
        <PathInput
          key={node.path}
          initial={node.path}
          depth={depth}
          onCancel={() => setEditing(null)}
          onSubmit={(to) =>
            attempt(
              () => project.validateFolderRename(node.path, to),
              () => {
                project.renameFolder(node.path, to);
                remindReferences();
              },
            )
          }
        />
      );
    }
    return (
      <div
        key={node.path}
        className={cn(
          "rounded-md",
          dropDir === node.path && "bg-primary/5 ring-1 ring-primary/40 ring-inset",
        )}
      >
        <div
          className={cn(
            "group/row flex items-center rounded-md select-none hover:bg-muted",
            current === node.path && "bg-muted",
            selected.has(node.path) && "bg-primary/10 hover:bg-primary/15",
          )}
          data-dir={node.path}
          data-entry={node.path}
          {...dragProps({ kind: "folder", path: node.path })}
        >
          <button
            type="button"
            onClick={(e) => {
              if (select(e, node.path)) return;
              toggle(node.path);
              pick(node.path);
            }}
            className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
            style={indent(depth)}
          >
            <HugeiconsIcon
              icon={open ? ArrowDown01Icon : ArrowRight01Icon}
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <HugeiconsIcon icon={Folder01Icon} className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">{node.name}</span>
            {isImageFolder && (
              <span title="Image folder" className="inline-flex shrink-0 items-center">
                <HugeiconsIcon
                  icon={Image01Icon}
                  className="size-3.5 shrink-0 text-muted-foreground"
                  aria-label="Image folder"
                />
              </span>
            )}
          </button>
          <RowMenu>{menuItems(targetFor({ kind: "folder", path: node.path }))}</RowMenu>
        </div>
        {open && (
          <>
            {renderCreate(node.path, depth + 1)}
            {renderNodes(node.children, depth + 1)}
          </>
        )}
      </div>
    );
  }

  function renderFile({ file, name }: FileNode, depth: number) {
    const isMain = file.id === project.mainId;
    const here = peers.filter((p) => p.fileId === file.id);
    if (editing?.kind === "rename-file" && editing.id === file.id) {
      return (
        <PathInput
          key={file.id}
          initial={file.path}
          depth={depth}
          onCancel={() => setEditing(null)}
          onSubmit={(path) =>
            attempt(
              () => project.validatePath(path, file.id),
              () => {
                project.rename(file.id, path);
                remindReferences();
              },
            )
          }
        />
      );
    }
    return (
      <div
        key={file.id}
        data-dir={parentDir(file.path)}
        data-entry={file.path}
        {...dragProps({ kind: "file", id: file.id, path: file.path })}
        className={cn(
          "group/row flex items-center rounded-md select-none hover:bg-muted",
          "relative",
          current === file.path && "bg-muted",
          file.id === activeId &&
            "font-medium before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-brand",
          selected.has(file.path) && "bg-primary/10 hover:bg-primary/15",
        )}
      >
        <button
          type="button"
          onClick={(e) => {
            if (select(e, file.path)) return;
            pick(file.path, file.id);
            onOpen(file.id);
          }}
          onDoubleClick={(e) => {
            if (!e.shiftKey && !e.ctrlKey && !e.metaKey) onOpen(file.id, true);
          }}
          className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
          style={{ paddingLeft: indent(depth).paddingLeft + 20 }}
        >
          <HugeiconsIcon icon={fileIcon(file)} className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{name}</span>
          {isMain && (
            <HugeiconsIcon
              icon={StarIcon}
              className="size-3 shrink-0 fill-amber-400 text-amber-500"
              aria-label="Main file"
            />
          )}
          <span className="ml-auto flex shrink-0 -space-x-1 pr-1">
            {here.map((p) => (
              <span
                key={p.clientId}
                title={p.user.name}
                className="size-2.5 rounded-full border border-background"
                style={{ backgroundColor: p.user.color }}
              />
            ))}
          </span>
        </button>
        <RowMenu>{menuItems(targetFor({ kind: "file", id: file.id, path: file.path }))}</RowMenu>
      </div>
    );
  }

  return (
    <div ref={rootRef} className={cn("flex flex-col text-sm", className)}>
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const files = e.target.files;
          if (files?.length) void upload.start(fromFileList(files), uploadDir.current);
          e.target.value = "";
        }}
      />
      <ContextMenu
        open={menuOpen && menuContent !== null}
        onOpenChange={(open, details) => {
          if (!open) return setMenuOpen(false);
          const target = targetOf(details.event.target);
          if (readOnly && target.kind === "root") return details.cancel();
          setMenuTarget(target);
          setMenuOpen(true);
        }}
      >
        <ContextMenuTrigger
          data-file-tree-drop=""
          tabIndex={-1}
          className={cn(
            "min-h-0 flex-1 overflow-y-auto p-1 outline-none",
            dropDir === "" && "bg-primary/5 ring-2 ring-primary/40 ring-inset",
          )}
          onContextMenu={(e) => {
            if (!(e.target instanceof HTMLInputElement)) return;
            e.preventBaseUIHandler();
            e.stopPropagation();
          }}
          onClick={(e) => {
            const target = e.target instanceof Node ? e.target : null;
            const onRow = target instanceof Element && target.closest("[data-entry]") !== null;
            if (!target || !e.currentTarget.contains(target) || onRow) return;
            setSelected(new Set());
            pick("");
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onDragOver={onDragOver}
          onDragLeave={(e) => {
            const inside =
              e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget);
            if (!inside) setDropDir(null);
          }}
          onDrop={onDrop}
        >
          {renderCreate("", 0)}
          {renderNodes(tree, 0)}
          {project.files.length === 0 && project.folders.length === 0 && !editing && (
            <p className="p-3 text-xs text-muted-foreground">
              No files yet.{!readOnly && " Drop or paste files here."}
            </p>
          )}
        </ContextMenuTrigger>
        <ContextMenuContent className="w-56">{menuContent}</ContextMenuContent>
      </ContextMenu>

      {referenceHint && (
        <div className="flex shrink-0 items-start gap-1 border-t p-2 text-xs text-muted-foreground">
          <p className="min-w-0 flex-1">
            References to moved or renamed files (<code>\input</code>, <code>\includegraphics</code>
            , …) aren&apos;t updated. Remember to fix them.{" "}
            <button
              type="button"
              onClick={() => {
                updatePreferences({ hideReferenceHint: true });
                setReferenceHint(false);
              }}
              className="cursor-pointer underline underline-offset-2 hover:text-foreground"
            >
              Don&apos;t show again
            </button>
          </p>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setReferenceHint(false)}
            className="cursor-pointer rounded p-0.5 hover:bg-muted"
          >
            <HugeiconsIcon icon={Cancel01Icon} className="size-3.5" />
          </button>
        </div>
      )}

      <AlertDialog
        open={!readOnly && upload.replacing !== null}
        onOpenChange={(open) => !open && upload.cancel()}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Replace existing files?</AlertDialogTitle>
            <AlertDialogDescription>
              These files will be overwritten for all collaborators:
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ul className="max-h-40 overflow-y-auto font-mono text-xs break-all">
            {upload.replacing?.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={upload.confirm}>Replace</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent size="sm">
          {deleting?.length === 1 ? (
            <AlertDialogHeader>
              <AlertDialogTitle>
                Delete {deleting[0].kind === "folder" ? "folder" : "file"}?
              </AlertDialogTitle>
              <AlertDialogDescription>
                <span className="font-mono break-all">{deleting[0].path}</span>
                {deleting[0].kind === "folder" && " and everything in it"} will be deleted for all
                collaborators.
              </AlertDialogDescription>
            </AlertDialogHeader>
          ) : (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete {deleting?.length} items?</AlertDialogTitle>
                <AlertDialogDescription>
                  These
                  {deleting?.some((i) => i.kind === "folder") && ", with everything in them,"} will
                  be deleted for all collaborators:
                </AlertDialogDescription>
              </AlertDialogHeader>
              <ul className="max-h-40 overflow-y-auto font-mono text-xs break-all">
                {deleting?.map((i) => (
                  <li key={i.path}>{i.kind === "folder" ? `${i.path}/` : i.path}</li>
                ))}
              </ul>
            </>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={confirmDelete}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
