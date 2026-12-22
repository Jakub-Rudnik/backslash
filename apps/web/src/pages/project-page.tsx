import {
  isTexFile,
  type CompileError,
  type ProjectRole,
  type ProjectType,
  type ProjectSummary,
} from "@backslash/shared";
import type { HocuspocusProvider } from "@hocuspocus/provider";
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Download04Icon, MinusSignIcon, PlayIcon, PlusSignIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { Link, useParams } from "react-router";
import { toast } from "sonner";
import { AppHeader } from "@/components/app-header";
import { CollabStatus } from "@/features/editor/collab-status";
import type { PeerLocation } from "@/features/editor/peer-location";
import { CompileErrors } from "@/features/compile/compile-errors";
import { CompileStatus } from "@/features/compile/compile-status";
import { BlobViewer } from "@/features/files/blob-viewer";
import { FileDropZone } from "@/features/files/file-drop-zone";
import { FILE_TREE_DROP, type FileTreeHandle } from "@/features/files/file-tree";
import { LatexEditor, type EditorImageUpload, type Reveal } from "@/features/editor/latex-editor";
import {
  formatAddToMainLabel,
  formatMissingPackagesMessage,
  missingPackages,
  planPackageInsert,
} from "@/features/editor/missing-packages";
import { PdfViewer, type PdfHighlight, type PdfPoint } from "@/features/compile/pdf-viewer";
import { exportReaderPdf } from "@/features/reader/export-pdf";
import { ReaderPane } from "@/features/reader/reader-pane";
import { useSynctex } from "@/features/compile/use-synctex";
import { FullPageMessage } from "@/features/auth/require-auth";
import { useAccount } from "@/features/auth/account";
import { ShareDialog } from "@/features/sharing/share-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { ActivityBar, SidebarPanel } from "@/features/sidebar/sidebar";
import { useSidebar } from "@/features/sidebar/use-sidebar";
import {
  actionsFor,
  viewById,
  viewsFor,
  type SidebarView,
  type ViewContext,
} from "@/features/sidebar/views";
import { useLayoutSettings } from "@/features/sidebar/layout-settings";
import { LayoutToggles } from "@/features/sidebar/layout-toggles";
import { PhoneTabs } from "@/features/sidebar/phone-tabs";
import { CommandPalette, type PaletteCommand } from "@/features/palette/command-palette";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { TabStrip, type TabActions } from "@/features/editor/tab-strip";
import { useTabs } from "@/features/editor/use-tabs";
import { useCollab } from "@/features/editor/use-collab";
import { useCompile } from "@/features/compile/use-compile";
import { useProjectFiles } from "@/features/files/use-project-files";
import { useSharedBuild } from "@/features/compile/use-shared-build";
import { useUpload } from "@/features/files/use-upload";
import { usePreferences } from "@/hooks/use-preferences";
import { useTheme } from "@/hooks/use-theme";
import { mod, useShortcut } from "@/hooks/use-shortcut";
import { api, ApiError, pdfUrl } from "@/lib/api";
import { downloadZip as zipFiles } from "@/features/files/download";

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
const DEFAULT_ZOOM_STEP = 2;
const MISSING_PACKAGES_TOAST_ID = "missing-latex-packages";

function isRenameShortcutTarget(target: EventTarget | null) {
  if (!(target instanceof Element)) return true;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    return false;
  }
  if (target instanceof HTMLElement && target.isContentEditable && !target.closest(".cm-editor")) {
    return false;
  }
  if (target.closest('[role="dialog"], [role="alertdialog"], [role="menu"]')) return false;
  if (target.closest(FILE_TREE_DROP)) return false;
  return true;
}

function waitForSync(provider: HocuspocusProvider, timeoutMs = 5000): Promise<boolean> {
  if (!provider.hasUnsyncedChanges) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (synced: boolean) => {
      clearTimeout(timer);
      provider.off("unsyncedChanges", onChange);
      resolve(synced);
    };
    const onChange = ({ number }: { number: number }) => number === 0 && done(true);
    const timer = setTimeout(() => done(false), timeoutMs);
    provider.on("unsyncedChanges", onChange);
  });
}

export function ProjectPage() {
  const { projectId = "" } = useParams();
  const project = useQuery({
    queryKey: ["project", projectId],
    queryFn: () => api.project(projectId),
    retry: false,
  });

  if (project.isPending) return <FullPageMessage>Loading project…</FullPageMessage>;
  if (project.error) {
    const notFound = project.error instanceof ApiError && project.error.status === 404;
    return (
      <FullPageMessage>
        <div className="space-y-4">
          <p>
            {notFound
              ? "This project doesn't exist or you don't have access to it."
              : project.error.message}
          </p>
          <Link to="/" className="font-medium text-foreground underline">
            Back to your projects
          </Link>
        </div>
      </FullPageMessage>
    );
  }
  return (
    <ProjectEditor
      key={projectId}
      projectId={projectId}
      name={project.data.name}
      type={project.data.type}
      role={project.data.role}
    />
  );
}

function ProjectTitle({
  projectId,
  name,
  canRename,
}: {
  projectId: string;
  name: string;
  canRename: boolean;
}) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const rename = useMutation({
    mutationFn: (next: string) => api.renameProject(projectId, next),
    onSuccess: (_, next) => {
      queryClient.setQueryData<ProjectSummary>(
        ["project", projectId],
        (p) => p && { ...p, name: next },
      );
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
      setEditing(false);
    },
  });

  if (!editing) {
    return (
      <span
        className="max-w-64 min-w-0 truncate font-medium"
        title={canRename ? `${name} (double-click to rename)` : name}
        onDoubleClick={
          canRename
            ? () => {
                rename.reset();
                setEditing(true);
              }
            : undefined
        }
      >
        {name}
      </span>
    );
  }

  function submit(value: string) {
    if (rename.isPending) return;
    const next = value.trim();
    if (!next || next === name) return setEditing(false);
    rename.mutate(next);
  }

  return (
    <input
      ref={(el) => {
        if (!el || el.dataset.ready) return;
        el.dataset.ready = "1";
        el.focus();
        el.select();
      }}
      defaultValue={name}
      maxLength={100}
      readOnly={rename.isPending}
      aria-label="Project name"
      aria-invalid={rename.isError}
      title={rename.error?.message}
      spellCheck={false}
      onChange={() => rename.isError && rename.reset()}
      onKeyDown={(e) => {
        if (e.key === "Enter") submit(e.currentTarget.value);
        if (e.key === "Escape") setEditing(false);
      }}
      onBlur={(e) => submit(e.currentTarget.value)}
      className="h-7 w-64 min-w-0 rounded-md border bg-background px-2 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/40 aria-invalid:border-destructive"
    />
  );
}

function ProjectEditor({
  projectId,
  name,
  type,
  role,
}: {
  projectId: string;
  name: string;
  type: ProjectType;
  role: ProjectRole;
}) {
  const account = useAccount();
  const collab = useCollab(projectId, account);
  const { session, status, synced, denied, me, peers, setCompiling, setActiveFile } = collab;
  const readOnly = collab.readOnly ?? role === "viewer";
  const compiles = type === "latex";
  const outputLabel = compiles ? "PDF" : "Reader";
  const queryClient = useQueryClient();
  const build = useSharedBuild(session);
  const project = useProjectFiles(session, type);
  const { preferences, update: updatePreferences } = usePreferences();
  const tabs = useTabs({
    projectId,
    files: project.files,
    mainId: project.mainId,
    ready: session !== null && synced,
    previewTabs: preferences.previewTabs,
  });
  const active = project.files.find((f) => f.id === tabs.activeId) ?? null;
  const [focusKey, setFocusKey] = useState(0);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [reveal, setReveal] = useState<(Reveal & { fileId: string }) | null>(null);
  const [syncError, setSyncError] = useState<Error | null>(null);
  const mainFile = project.files.find((f) => f.id === project.mainId) ?? null;
  const filePaths = useMemo(() => project.files.map((f) => f.path), [project.files]);
  const readOnlyRef = useRef(readOnly);
  useEffect(() => {
    readOnlyRef.current = readOnly;
  }, [readOnly]);
  useEffect(() => {
    return () => {
      toast.dismiss(MISSING_PACKAGES_TOAST_ID);
    };
  }, [projectId, session]);
  const imageUpload = useMemo<EditorImageUpload>(
    () => ({
      projectId,
      project,
      getProjectPaths: () => project.current().map((f) => f.path),
      getProjectFolders: () => project.currentFolders(),
      getProjectTexSources: () =>
        project
          .current()
          .flatMap((f) => (f.kind === "text" && isTexFile(f.path) ? [f.text.toJSON()] : [])),
      getImageFolder: () => project.currentImageFolder(),
      onTexInserted: compiles
        ? (insertedText) => {
            const main = project.currentMainFile();
            if (!main) return;
            const missing = missingPackages(insertedText, main.text.toJSON());
            if (missing.length === 0) return;
            toast.info(formatMissingPackagesMessage(missing), {
              id: MISSING_PACKAGES_TOAST_ID,
              duration: 8000,
              action: {
                label: formatAddToMainLabel(main.path),
                onClick: () => {
                  if (readOnlyRef.current) return;
                  const currentMain = project.currentMainFile();
                  if (!currentMain) return;
                  const source = currentMain.text.toJSON();
                  const edit = planPackageInsert(missingPackages(insertedText, source), source);
                  if (!edit) return;
                  currentMain.text.insert(edit.at, edit.text);
                },
              },
            });
          }
        : undefined,
    }),
    [compiles, projectId, project],
  );
  const upload = useUpload(projectId, project, (id) => openFile(id));

  const fileBase = name.replace(/[^\w.-]+/g, "-") || "project";
  const [zoomStep, setZoomStep] = useState(DEFAULT_ZOOM_STEP);
  const pdf = build.pdf?.pdfHash ? pdfUrl(projectId, build.pdf.pdfHash) : null;

  function downloadZip() {
    zipFiles(projectId, project.files, `${fileBase}.zip`).catch((err: unknown) => {
      toast.error(`ZIP download failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  }
  const { theme } = useTheme();
  const sidebar = useSidebar();
  const fileTreeRef = useRef<FileTreeHandle>(null);
  const [canCollapseOverride, setCanCollapseOverride] = useState<boolean | null>(null);
  const hasFolders = project.folders.length > 0 || project.files.some((f) => f.path.includes("/"));
  const fileTree = {
    ref: (handle: FileTreeHandle | null) => {
      fileTreeRef.current = handle;
    },
    canCollapse: hasFolders && (canCollapseOverride ?? true),
    onCanCollapseChange: setCanCollapseOverride,
    startCreate: (kind: "create" | "create-folder") => fileTreeRef.current?.startCreate(kind),
    pickFiles: () => fileTreeRef.current?.pickFiles(),
    reveal: (id: string) => fileTreeRef.current?.reveal(id),
    collapseAll: () => fileTreeRef.current?.collapseAll(),
  };
  const [searchQuery, setSearchQuery] = useState("");
  const [shareOpen, setShareOpen] = useState(false);
  const [errorsOpen, setErrorsOpen] = useState(false);
  const { settings: layout, update: updateLayout } = useLayoutSettings();

  useLayoutEffect(() => {
    document.body.dataset.projectType = type;
    return () => {
      delete document.body.dataset.projectType;
    };
  }, [type]);

  const { run, isPending, error } = useCompile(projectId, build.latest);
  useEffect(() => {
    setCompiling(isPending);
  }, [isPending, setCompiling]);

  const activeId = active?.id ?? null;
  useEffect(() => {
    setActiveFile(activeId);
  }, [activeId, setActiveFile]);

  function openFile(id: string, keep = false) {
    setReveal(null);
    tabs.open(id, { keep });
    sidebar.fileOpened();
  }

  function focusing<T extends unknown[]>(run: (...args: T) => void) {
    return (...args: T) => {
      run(...args);
      setFocusKey((key) => key + 1);
    };
  }

  const activeRenamingTabId =
    !readOnly && !sidebar.phone && layout.showCode && tabs.tabs.some((t) => t.id === renamingTabId)
      ? renamingTabId
      : null;

  function renameTabFile(id: string, nextPath: string): string | null {
    if (readOnly) return "Read-only";
    const validationError = project.validatePath(nextPath, id);
    if (validationError) return validationError;
    try {
      project.rename(id, nextPath);
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
    return null;
  }

  function startRenameActiveTab() {
    if (readOnly || !activeId || sidebar.phone) return;
    if (!layout.showCode) updateLayout({ showCode: true });
    setRenamingTabId(activeId);
  }

  function endTabRename(restoreFocus: boolean) {
    setRenamingTabId(null);
    if (restoreFocus) setFocusKey((key) => key + 1);
  }

  const tabActions: TabActions = {
    activate: focusing(tabs.activate),
    keep: tabs.keep,
    move: tabs.move,
    close: focusing(tabs.close),
    closeOthers: focusing(tabs.closeOthers),
    closeAll: focusing(tabs.closeAll),
    reveal: (id) => {
      flushSync(() => sidebar.show("files"));
      fileTree.reveal(id);
    },
    rename: renameTabFile,
  };

  const viewContext: ViewContext = {
    projectId,
    type,
    session,
    project,
    upload,
    readOnly,
    synced,
    activeId,
    peers,
    openFile,
    openAt,
    searchQuery,
    setSearchQuery,
    downloadZip,
    fileTree,
  };
  const views = viewsFor(readOnly);
  const sidebarView = viewById(sidebar.view, readOnly);

  const fileForError = (e: CompileError) =>
    e.file ? project.files.find((f) => f.path === e.file) : undefined;

  const synctex = useSynctex(projectId, build.pdf);
  const [pdfHighlight, setPdfHighlight] = useState<PdfHighlight | null>(null);
  async function openSourceAt(point: PdfPoint) {
    const source = await synctex.sourceAt(point, (path) =>
      project.files.some((f) => f.path === path),
    );
    const file = source && project.files.find((f) => f.path === source.file);
    if (file && source) openAt(file.id, source.line);
  }

  async function jumpToPdf(file: string, line: number) {
    const spot = await synctex.spotFor(file, line);
    if (!spot) {
      toast.error("No matching location in PDF");
      return;
    }
    if (sidebar.phone) sidebar.setPhoneTab("pdf");
    else updateLayout({ showPdf: true });
    setPdfHighlight((prev) => ({ ...spot, key: (prev?.key ?? 0) + 1 }));
  }

  function openAt(id: string, line: number) {
    tabs.open(id);
    setReveal((prev) => ({ fileId: id, line, key: (prev?.key ?? 0) + 1 }));
    sidebar.fileOpened();
  }

  function jumpToPeer(location: PeerLocation) {
    if (location.line !== null) openAt(location.fileId, location.line);
    else openFile(location.fileId);
  }

  function jumpTo(e: CompileError) {
    const file = fileForError(e);
    if (!file) return;
    if (e.line) openAt(file.id, e.line);
    else openFile(file.id);
  }

  async function compile() {
    if (!compiles || !session || !synced || !mainFile) return;
    setErrorsOpen(false);
    const ready = readOnly || (await waitForSync(session.provider));
    setSyncError(
      ready ? null : new Error("Your latest edits haven't reached the server, try again"),
    );
    if (ready) void run();
  }
  const compileNow = useEffectEvent(compile);
  const hasPdf = useEffectEvent(() => !!build.pdf);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    if (synced && !hasPdf()) void compileNow();
  }, [synced]);

  useShortcut(
    (e) => mod(e) && (e.key === "s" || (compiles && e.key === "Enter")),
    () => void compile(),
  );

  const leftAlt = (e: KeyboardEvent) => e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
  const stepTab = focusing(tabs.step);
  const closeActiveTab = () => {
    if (activeId) tabActions.close(activeId);
  };
  useShortcut((e) => leftAlt(e) && e.code === "KeyW", closeActiveTab);
  useShortcut(
    (e) => leftAlt(e) && (e.code === "BracketLeft" || e.code === "BracketRight"),
    (e) => stepTab(e.code === "BracketRight" ? 1 : -1),
  );
  useShortcut(
    (e) => leftAlt(e) && /^Digit[1-9]$/.test(e.code),
    (e) => focusing(tabs.activateAt)(Number(e.code.slice(-1)) - 1),
  );
  useShortcut(
    (e) =>
      !readOnly &&
      activeId !== null &&
      !sidebar.phone &&
      layout.showCode &&
      activeRenamingTabId === null &&
      e.key === "F2" &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !e.shiftKey &&
      isRenameShortcutTarget(e.target),
    startRenameActiveTab,
  );

  const errors = build.latest?.errors ?? [];
  const errorCounts = new Map<string, number>();
  for (const e of errors) {
    const file = fileForError(e);
    if (file) errorCounts.set(file.id, (errorCounts.get(file.id) ?? 0) + 1);
  }
  const activeTab = tabs.tabs.find((t) => t.id === activeId);
  const tabCommands: PaletteCommand[] = activeTab
    ? [
        ...(!readOnly && !sidebar.phone
          ? [
              {
                id: "rename-active-file",
                title: "Rename active file",
                keys: "F2",
                takesFocus: true,
                run: startRenameActiveTab,
              },
            ]
          : []),
        { id: "close-tab", title: "Close tab", keys: "Alt+W", run: closeActiveTab },
        {
          id: "close-other-tabs",
          title: "Close other tabs",
          run: () => tabActions.closeOthers(activeTab.id),
        },
        { id: "close-all-tabs", title: "Close all tabs", run: tabActions.closeAll },
        ...(activeTab.preview
          ? [{ id: "keep-tab", title: "Keep tab open", run: () => tabs.keep(activeTab.id) }]
          : []),
        { id: "next-tab", title: "Next tab", keys: "Alt+]", run: () => stepTab(1) },
        { id: "previous-tab", title: "Previous tab", keys: "Alt+[", run: () => stepTab(-1) },
      ]
    : [];
  function paletteCommands(): PaletteCommand[] {
    const viewCommands = (view: SidebarView) =>
      actionsFor(view, viewContext)
        .filter((a) => !a.disabled)
        .map((a) => ({
          id: `${view.id}:${a.id}`,
          title: a.title,
          takesFocus: a.takesFocus,
          run: () => {
            flushSync(() => sidebar.show(view.id));
            a.run();
          },
        }));
    return [
      {
        id: "toggle-sidebar",
        title: sidebar.open ? "Hide sidebar" : "Show sidebar",
        keys: "Ctrl+Shift+B",
        run: () => sidebar.setOpen(!sidebar.open),
      },
      ...views.map((v) => ({
        id: `show:${v.id}`,
        title: `Show ${v.title}`,
        takesFocus: v.id === "search",
        run: () => sidebar.show(v.id),
      })),
      ...views.flatMap(viewCommands),
      ...tabCommands,
      ...(sidebar.phone
        ? [
            { id: "show-code", title: "Show code", run: () => sidebar.setPhoneTab("code") },
            {
              id: "show-pdf",
              title: `Show ${outputLabel}`,
              run: () => sidebar.setPhoneTab("pdf"),
            },
          ]
        : [
            {
              id: "toggle-code",
              title: layout.showCode ? "Hide code" : "Show code",
              run: () =>
                updateLayout(
                  layout.showCode ? { showCode: false, showPdf: true } : { showCode: true },
                ),
            },
            {
              id: "toggle-pdf",
              title: layout.showPdf ? `Hide ${outputLabel}` : `Show ${outputLabel}`,
              run: () =>
                updateLayout(
                  layout.showPdf ? { showPdf: false, showCode: true } : { showPdf: true },
                ),
            },
          ]),
      ...(compiles && mainFile
        ? [{ id: "compile", title: "Compile", keys: "Ctrl+S", run: () => void compile() }]
        : []),
      ...(!compiles && session && synced
        ? [
            {
              id: "export",
              title: "Export",
              run: () =>
                void exportReaderPdf({
                  projectId,
                  files: project.files,
                  session,
                  activeId,
                  queryClient,
                }),
            },
          ]
        : []),
      ...(errors.length > 0
        ? [
            {
              id: "compile-errors",
              title: "Show compile errors",
              run: () => {
                if (sidebar.phone) sidebar.setPhoneTab("pdf");
                else updateLayout({ showPdf: true });
                setErrorsOpen(true);
              },
            },
          ]
        : []),
      {
        id: "toggle-preview-tabs",
        title: preferences.previewTabs ? "Turn off preview tabs" : "Turn on preview tabs",
        run: () => updatePreferences({ previewTabs: !preferences.previewTabs }),
      },
      { id: "share", title: "Share", takesFocus: true, run: () => setShareOpen(true) },
    ];
  }

  const compiling = [
    ...(isPending ? ["You"] : []),
    ...peers.filter((p) => p.compiling).map((p) => p.user.name),
  ];

  if (denied) {
    return (
      <FullPageMessage>
        <div className="space-y-4">
          <p>
            {denied === "too-many-connections"
              ? "You have too many projects open. Close some tabs and reload this page."
              : "You no longer have access to this project."}
          </p>
          <Link to="/" className="font-medium text-foreground underline">
            Back to your projects
          </Link>
        </div>
      </FullPageMessage>
    );
  }

  let editorPanel;
  if (!session || !synced) {
    editorPanel = (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        Loading project…
      </div>
    );
  } else {
    const textTabs = tabs.tabs.flatMap((tab) => {
      const file = project.files.find((f) => f.id === tab.id);
      return file?.kind === "text" ? [{ tab, file }] : [];
    });
    editorPanel = (
      <>
        {textTabs.map(({ tab, file }) => (
          <LatexEditor
            key={file.id}
            ytext={file.text}
            path={file.path}
            files={filePaths}
            imageUpload={imageUpload}
            reveal={reveal?.fileId === file.id ? reveal : null}
            readOnly={readOnly}
            awareness={session.provider.awareness}
            dark={theme === "dark"}
            lineWrap={preferences.lineWrap}
            onLineWrapChange={(lineWrap) => updatePreferences({ lineWrap })}
            onJumpToPdf={
              compiles && isTexFile(file.path)
                ? (line) => void jumpToPdf(file.path, line)
                : undefined
            }
            jumpToPdfDisabled={!synctex.available}
            onError={(msg) => toast.error(msg)}
            active={file.id === activeId}
            focusKey={focusKey}
            position={tabs.positionOf(file.id)}
            onPositionChange={(position) => tabs.setPosition(file.id, position)}
            onEdit={tab.preview ? () => tabs.keep(file.id) : undefined}
            onRevealed={() => setReveal((prev) => (prev?.fileId === file.id ? null : prev))}
            className={cn("absolute inset-0", file.id !== activeId && "invisible")}
          />
        ))}
        {active?.kind === "blob" && (
          <BlobViewer projectId={projectId} file={active} className="absolute inset-0" />
        )}
        {!active && (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
            No file open
          </div>
        )}
      </>
    );
  }

  const codePane = (
    <>
      {sidebar.phone ? (
        <div className="flex h-10 shrink-0 items-center border-b px-3 text-xs text-muted-foreground">
          <span className="truncate font-mono">{active?.path}</span>
        </div>
      ) : (
        <TabStrip
          tabs={tabs.tabs}
          activeId={activeId}
          files={project.files}
          peers={peers}
          errorCounts={errorCounts}
          readOnly={readOnly}
          renamingId={activeRenamingTabId}
          onStartRename={setRenamingTabId}
          onEndRename={endTabRename}
          actions={tabActions}
        />
      )}
      <div className="relative min-h-0 flex-1">{editorPanel}</div>
    </>
  );

  const pdfPane = (
    <>
      <div className="@container flex h-10 shrink-0 items-center gap-3 border-b px-2 text-sm">
        {compiles && (
          <Button
            size="sm"
            className="h-7"
            onClick={() => void compile()}
            disabled={isPending || !synced || !mainFile}
            title={synced && !mainFile ? "Add a .tex file to compile" : undefined}
          >
            <HugeiconsIcon icon={PlayIcon} data-icon="inline-start" />
            Recompile
          </Button>
        )}
        <CompileStatus
          compiling={compiling}
          build={build.latest}
          error={isPending ? null : (syncError ?? error)}
          me={me}
          peers={peers}
        />
        <div className="ml-auto flex shrink-0 items-center text-xs text-muted-foreground">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Zoom out"
            disabled={zoomStep === 0}
            onClick={() => setZoomStep(zoomStep - 1)}
          >
            <HugeiconsIcon icon={MinusSignIcon} />
          </Button>
          <button
            type="button"
            title="Reset zoom"
            onClick={() => setZoomStep(DEFAULT_ZOOM_STEP)}
            className="w-10 cursor-pointer text-center tabular-nums"
          >
            {Math.round(ZOOM_STEPS[zoomStep] * 100)}%
          </button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Zoom in"
            disabled={zoomStep === ZOOM_STEPS.length - 1}
            onClick={() => setZoomStep(zoomStep + 1)}
          >
            <HugeiconsIcon icon={PlusSignIcon} />
          </Button>
          {pdf ? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Download PDF"
              title="Download PDF"
              nativeButton={false}
              render={<a href={pdf} download={`${fileBase}.pdf`} />}
            >
              <HugeiconsIcon icon={Download04Icon} />
            </Button>
          ) : (
            <Button variant="ghost" size="icon-sm" aria-label="Download PDF" disabled>
              <HugeiconsIcon icon={Download04Icon} />
            </Button>
          )}
        </div>
      </div>
      {!isPending && (
        <CompileErrors
          errors={errors}
          canJump={(e) => !!fileForError(e)}
          onJump={jumpTo}
          open={errorsOpen}
          onOpenChange={setErrorsOpen}
        />
      )}
      <PdfViewer
        url={pdf}
        zoom={ZOOM_STEPS[zoomStep]}
        highlight={pdfHighlight}
        onDoubleClickPoint={(point) => void openSourceAt(point)}
        className={cn(
          "min-h-0 flex-1 overflow-auto bg-muted p-4 transition-opacity",
          build.latest?.status === "error" && "opacity-50",
        )}
      />
    </>
  );

  const rightPane = compiles ? (
    pdfPane
  ) : (
    <ReaderPane
      projectId={projectId}
      files={project.files}
      session={session}
      synced={synced}
      readOnly={readOnly}
      activeId={activeId}
      onOpenFile={openFile}
    />
  );

  return (
    <FileDropZone
      readOnly={readOnly}
      onDrop={(dt) => {
        upload.drop(dt, "");
        sidebar.show("files");
      }}
      className="flex h-dvh flex-col"
    >
      <AppHeader>
        <svg
          aria-hidden
          viewBox="0 0 10 20"
          className="mx-1 h-4 w-2 shrink-0 text-brand max-sm:hidden"
        >
          <line
            x1="2"
            y1="2"
            x2="8"
            y2="18"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
        <ProjectTitle projectId={projectId} name={name} canRename={role === "owner"} />
        {readOnly && <Badge variant="secondary">Read-only</Badge>}
        <div className="flex-1" />
        {!sidebar.phone && <LayoutToggles outputLabel={outputLabel} />}
        <CollabStatus
          status={status}
          me={me}
          peers={peers}
          doc={session?.doc ?? null}
          files={project.files}
          onJump={jumpToPeer}
        />
        <ShareDialog
          projectId={projectId}
          role={role}
          open={shareOpen}
          onOpenChange={setShareOpen}
        />
      </AppHeader>
      <CommandPalette
        session={session}
        type={type}
        activeId={activeId}
        files={project.files}
        commands={paletteCommands}
        openFile={openFile}
        openAt={openAt}
      />
      {sidebar.phone ? (
        <>
          <div className="min-h-0 flex-1">
            <SidebarPanel
              view={sidebarView}
              ctx={viewContext}
              onSwitchView={sidebar.show}
              className={cn(sidebar.phoneTab !== "view" && "hidden")}
            />
            <div className={cn("flex h-full flex-col", sidebar.phoneTab !== "code" && "hidden")}>
              {codePane}
            </div>
            <div className={cn("flex h-full flex-col", sidebar.phoneTab !== "pdf" && "hidden")}>
              {rightPane}
            </div>
          </div>
          <PhoneTabs
            view={sidebarView}
            tab={sidebar.phoneTab}
            onSelect={sidebar.setPhoneTab}
            outputLabel={outputLabel}
          />
        </>
      ) : (
        <div className="flex min-h-0 flex-1">
          <ActivityBar
            views={views}
            view={sidebar.view}
            open={sidebar.open}
            onSelect={sidebar.select}
          />
          {!sidebar.docked && (
            <Sheet
              open={sidebar.open}
              modal="trap-focus"
              onOpenChange={(open, details) => {
                if (
                  details.event.target instanceof Element &&
                  details.event.target.closest("#activity-bar")
                ) {
                  return details.cancel();
                }
                sidebar.setOpen(open);
              }}
            >
              <SheetContent
                side="left"
                showCloseButton={false}
                overlayClassName="top-12 left-12"
                className="data-[side=left]:top-12 data-[side=left]:left-12 data-[side=left]:h-auto data-[side=left]:w-72"
              >
                <SheetTitle className="sr-only">{sidebarView.title}</SheetTitle>
                <SidebarPanel view={sidebarView} ctx={viewContext} />
              </SheetContent>
            </Sheet>
          )}
          <ResizablePanelGroup
            orientation="horizontal"
            className="min-w-0 flex-1"
            onLayoutChanged={sidebar.onLayoutChanged}
          >
            {sidebar.docked && (
              <>
                <ResizablePanel
                  id="sidebar"
                  panelRef={sidebar.panelRef}
                  collapsible
                  defaultSize={sidebar.initialSize}
                  minSize={160}
                  maxSize="40"
                >
                  <SidebarPanel view={sidebarView} ctx={viewContext} />
                </ResizablePanel>
                <ResizableHandle />
              </>
            )}
            {layout.showCode && (
              <ResizablePanel id="code" className="flex flex-col">
                {codePane}
              </ResizablePanel>
            )}
            {layout.showCode && layout.showPdf && <ResizableHandle withHandle />}
            {layout.showPdf && (
              <ResizablePanel id="pdf" className="flex flex-col">
                {rightPane}
              </ResizablePanel>
            )}
          </ResizablePanelGroup>
        </div>
      )}
    </FileDropZone>
  );
}
