import {
  canBeMainFile,
  createFile,
  createFolder,
  DEFAULT_IMAGE_FOLDER,
  deleteFile,
  deleteFolder,
  filesMap,
  foldersMap,
  getImageFolder,
  getMainFile,
  isFileTreeChange,
  listFiles,
  listFolders,
  projectMap,
  renameFile,
  renameFolder,
  setImageFolder,
  setMainFile,
  upsertFile,
  validateFolderPath,
  validateFolderRename,
  validatePath,
  type DocFile,
  type FileContent,
} from "@backslash/shared/doc";
import type { ProjectType } from "@backslash/shared";
import { useEffect, useMemo, useState } from "react";
import type { CollabSession } from "@/features/editor/use-collab";

type FilesState = {
  files: DocFile[];
  folders: string[];
  mainId: string | null;
  imageFolder: string;
};

const EMPTY: FilesState = {
  files: [],
  folders: [],
  mainId: null,
  imageFolder: DEFAULT_IMAGE_FOLDER,
};

function read(session: CollabSession, type: ProjectType): FilesState {
  const files = listFiles(session.doc);
  return {
    files,
    folders: listFolders(session.doc, files),
    mainId: getMainFile(session.doc, type, files)?.id ?? null,
    imageFolder: getImageFolder(session.doc),
  };
}

export function useProjectFiles(session: CollabSession | null, type: ProjectType) {
  const [state, setState] = useState<FilesState>(EMPTY);

  useEffect(() => {
    if (!session) return;
    const files = filesMap(session.doc);
    const folders = foldersMap(session.doc);
    const project = projectMap(session.doc);
    const update = () => setState(read(session, type));
    const onFiles = (events: Parameters<Parameters<typeof files.observeDeep>[0]>[0]) => {
      if (isFileTreeChange(events)) update();
    };
    update();
    files.observeDeep(onFiles);
    folders.observe(update);
    project.observe(update);
    return () => {
      files.unobserveDeep(onFiles);
      folders.unobserve(update);
      project.unobserve(update);
      setState(EMPTY);
    };
  }, [session, type]);

  const actions = useMemo(() => {
    const doc = () => {
      if (!session) throw new Error("Not connected");
      return session.doc;
    };
    return {
      validatePath: (path: string, ignoreId?: string) => validatePath(doc(), path, ignoreId),
      validateFolderPath: (path: string) => validateFolderPath(doc(), path),
      validateFolderRename: (from: string, to: string) => validateFolderRename(doc(), from, to),
      create: (path: string, content?: string) => createFile(doc(), path, content),
      upsert: (path: string, content: FileContent) => upsertFile(doc(), path, content),
      current: () => listFiles(doc()),
      currentFolders: () => listFolders(doc()),
      currentImageFolder: () => getImageFolder(doc()),
      currentMainFile: () => (session ? getMainFile(session.doc, type) : null),
      rename: (id: string, path: string) => renameFile(doc(), id, path),
      remove: (id: string) => deleteFile(doc(), id),
      createFolder: (path: string) => createFolder(doc(), path),
      renameFolder: (from: string, to: string) => renameFolder(doc(), from, to),
      removeFolder: (dir: string) => deleteFolder(doc(), dir),
      setMain: (id: string) => setMainFile(doc(), id),
      setImageFolder: (dir: string) => setImageFolder(doc(), dir),
      canBeMain: (path: string) => canBeMainFile(type, path),
    };
  }, [session, type]);

  return { ...state, ...actions };
}

export type ProjectFiles = ReturnType<typeof useProjectFiles>;
