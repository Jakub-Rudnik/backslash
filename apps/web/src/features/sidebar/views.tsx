import {
  CopyMinusIcon,
  Download04Icon,
  FileAddIcon,
  Folder01Icon,
  FolderAddIcon,
  LeftToRightListBulletIcon,
  Search01Icon,
  Upload04Icon,
} from "@hugeicons/core-free-icons";
import type { ProjectType } from "@backslash/shared";
import type { IconSvgElement } from "@hugeicons/react";
import type { ReactNode, Ref } from "react";
import type { CollabSession, Peer } from "@/features/editor/use-collab";
import { FileTree, type FileTreeHandle } from "@/features/files/file-tree";
import type { ProjectFiles } from "@/features/files/use-project-files";
import type { useUpload } from "@/features/files/use-upload";
import { OutlineView } from "@/features/outline/outline-view";
import { SearchView } from "@/features/search/search-view";
import type { ViewId } from "@/features/sidebar/layout-settings";

export interface ViewContext {
  projectId: string;
  type: ProjectType;
  session: CollabSession | null;
  project: ProjectFiles;
  upload: ReturnType<typeof useUpload>;
  readOnly: boolean;
  synced: boolean;
  activeId: string | null;
  peers: Peer[];
  openFile: (id: string, keep?: boolean) => void;
  openAt: (id: string, line: number) => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  downloadZip: () => void;
  fileTree: FileTreeHandle & {
    ref: Ref<FileTreeHandle>;
    canCollapse: boolean;
    onCanCollapseChange: (canCollapse: boolean | null) => void;
  };
}

export interface ViewAction {
  id: string;
  title: string;
  icon: IconSvgElement;
  hint?: string;
  editorsOnly?: boolean;
  disabled?: boolean;
  takesFocus?: boolean;
  run: () => void;
}

export interface SidebarView {
  id: ViewId;
  title: string;
  icon: IconSvgElement;
  editorsOnly?: boolean;
  actions: (ctx: ViewContext) => ViewAction[];
  render: (ctx: ViewContext) => ReactNode;
}

export const VIEWS: SidebarView[] = [
  {
    id: "files",
    title: "Files",
    icon: Folder01Icon,
    actions: (ctx) => [
      {
        id: "new-file",
        title: "New file",
        hint: "New file (use / for folders)",
        icon: FileAddIcon,
        editorsOnly: true,
        takesFocus: true,
        run: () => ctx.fileTree.startCreate("create"),
      },
      {
        id: "new-folder",
        title: "New folder",
        icon: FolderAddIcon,
        editorsOnly: true,
        takesFocus: true,
        run: () => ctx.fileTree.startCreate("create-folder"),
      },
      {
        id: "upload",
        title: "Upload files",
        hint: "Upload files or a .zip (or drop them here)",
        icon: Upload04Icon,
        editorsOnly: true,
        disabled: ctx.upload.busy,
        takesFocus: true,
        run: () => ctx.fileTree.pickFiles(),
      },
      {
        id: "download-zip",
        title: "Download as ZIP",
        hint: "Download project as .zip",
        icon: Download04Icon,
        disabled: ctx.project.files.length === 0,
        run: ctx.downloadZip,
      },
      {
        id: "collapse-all",
        title: "Collapse all folders",
        icon: CopyMinusIcon,
        disabled: !ctx.fileTree.canCollapse,
        run: () => ctx.fileTree.collapseAll(),
      },
    ],
    render: (ctx) => (
      <FileTree
        ref={ctx.fileTree.ref}
        projectId={ctx.projectId}
        project={ctx.project}
        upload={ctx.upload}
        readOnly={ctx.readOnly}
        activeId={ctx.activeId}
        peers={ctx.peers}
        onOpen={ctx.openFile}
        onCanCollapseChange={ctx.fileTree.onCanCollapseChange}
        className="min-h-0 flex-1"
      />
    ),
  },
  {
    id: "outline",
    title: "Outline",
    icon: LeftToRightListBulletIcon,
    actions: () => [],
    render: (ctx) => (
      <OutlineView
        session={ctx.session}
        type={ctx.type}
        activeId={ctx.activeId}
        synced={ctx.synced}
        openAt={ctx.openAt}
      />
    ),
  },
  {
    id: "search",
    title: "Search",
    icon: Search01Icon,
    actions: () => [],
    render: (ctx) => (
      <SearchView
        session={ctx.session}
        query={ctx.searchQuery}
        onQueryChange={ctx.setSearchQuery}
        openAt={ctx.openAt}
      />
    ),
  },
];

export function viewsFor(readOnly: boolean) {
  return VIEWS.filter((v) => !(v.editorsOnly && readOnly));
}

export function viewById(id: ViewId, readOnly: boolean): SidebarView {
  const views = viewsFor(readOnly);
  return views.find((v) => v.id === id) ?? views[0];
}

export function actionsFor(view: SidebarView, ctx: ViewContext) {
  return view.actions(ctx).filter((a) => !(a.editorsOnly && ctx.readOnly));
}
