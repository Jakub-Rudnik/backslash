import { snippet } from "@codemirror/autocomplete";
import { EditorSelection, StateEffect, StateField, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import {
  isOwnDrag,
  isOwnFileDrag,
  readOwnFileDrag,
  type DraggedProjectFile,
} from "@/features/files/file-drag";
import { toastUploadErrors, uploadFiles, type UploadTarget } from "@/features/files/upload";
import {
  buildMarkdownSnippet,
  buildTexSnippet,
  clipboardPrefersText,
  formatRefusalMessage,
  imageTargetType,
  planImageInsert,
  type ImageInsertPlan,
  type ImageSource,
} from "./insert-image";

export const EDITOR_IMAGE_DROP = "[data-editor-image-drop]";

export interface ImageInsertHost {
  projectId: string;
  project: UploadTarget;
  getFilePath: () => string;
  getProjectPaths: () => readonly string[];
  getProjectFolders: () => readonly string[];
  getProjectTexSources: () => readonly string[];
  getImageFolder?: () => string;
  onTexInserted?: (insertedText: string) => void;
}

interface PendingAnchor {
  from: number;
  to: number;
}

interface ExtensionSession {
  nextAnchorId: number;
  destroyed: boolean;
  inFlightPaths: Set<string>;
  inFlightLabels: Set<string>;
}

const addAnchor = StateEffect.define<{ id: number; from: number; to: number }>();
const removeAnchor = StateEffect.define<number>();

export const pendingImageAnchors = StateField.define<ReadonlyMap<number, PendingAnchor>>({
  create: () => new Map(),
  update(anchors, tr) {
    let next = anchors;
    if (tr.docChanged && anchors.size > 0) {
      const mapped = new Map<number, PendingAnchor>();
      for (const [id, range] of anchors) {
        if (range.from === range.to) {
          const at = tr.changes.mapPos(range.from, 1);
          mapped.set(id, { from: at, to: at });
        } else {
          const from = tr.changes.mapPos(range.from, 1);
          const to = Math.max(from, tr.changes.mapPos(range.to, -1));
          mapped.set(id, { from, to });
        }
      }
      next = mapped;
    }
    for (const effect of tr.effects) {
      if (effect.is(addAnchor)) {
        const copy = new Map(next);
        copy.set(effect.value.id, { from: effect.value.from, to: effect.value.to });
        next = copy;
      } else if (effect.is(removeAnchor) && next.has(effect.value)) {
        const copy = new Map(next);
        copy.delete(effect.value);
        next = copy;
      }
    }
    return next;
  },
});

function clipboardFiles(data: DataTransfer): File[] {
  const fromItems: File[] = [];
  for (const item of data.items) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file) fromItems.push(file);
  }
  return fromItems.length > 0 ? fromItems : [...data.files];
}

function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Couldn't encode PNG"));
    }, "image/png");
  });
}

async function decodeImageElement(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("Couldn't decode image"));
      image.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function convertImageToPng(blob: Blob): Promise<Blob> {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas 2D context unavailable");

  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob);
    try {
      if (bitmap.width === 0 || bitmap.height === 0) {
        throw new Error("Image has zero dimensions");
      }
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      context.drawImage(bitmap, 0, 0);
    } finally {
      bitmap.close();
    }
    return canvasToPng(canvas);
  }

  const image = await decodeImageElement(blob);
  if (image.naturalWidth === 0 || image.naturalHeight === 0) {
    throw new Error("Image has zero dimensions");
  }
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  context.drawImage(image, 0, 0);
  return canvasToPng(canvas);
}

function applyInsert(
  view: EditorView,
  plan: ImageInsertPlan,
  template: string,
  from: number,
  to: number,
  focus: boolean,
  host: ImageInsertHost,
) {
  if (plan.targetType === "md" || plan.tex?.placement !== "inline") {
    if (view.state.selection.main.from === to && !view.state.selection.main.empty) {
      view.dispatch({ selection: EditorSelection.cursor(to) });
    }
    snippet(template)(view, null, from, to);
  } else {
    view.dispatch({
      changes: { from, to, insert: template },
      selection: EditorSelection.cursor(from + template.length),
      scrollIntoView: true,
      userEvent: "input",
    });
  }
  if (plan.targetType === "tex") host.onTexInserted?.(template);
  if (focus) view.focus();
}

async function handleIncomingFiles(
  view: EditorView,
  host: ImageInsertHost,
  session: ExtensionSession,
  files: File[],
  source: ImageSource,
  from: number,
  to: number,
) {
  const filePath = host.getFilePath();
  const targetType = imageTargetType(filePath);
  if (!targetType) return;

  const plan = planImageInsert({
    text: view.state.doc.toString(),
    from,
    to,
    filePath,
    projectPaths: [...host.getProjectPaths(), ...session.inFlightPaths],
    projectFolders: host.getProjectFolders(),
    projectTexts: targetType === "tex" ? host.getProjectTexSources() : undefined,
    extraLabels: targetType === "tex" ? [...session.inFlightLabels] : undefined,
    files: files.map((file) => ({ name: file.name, type: file.type, source })),
    imageFolder: host.getImageFolder?.(),
  });

  if (plan.refusals.length > 0) {
    toastUploadErrors(plan.refusals.map(formatRefusalMessage));
  }
  if (plan.uploads.length === 0 || !plan.targetType) return;

  const anchorId = ++session.nextAnchorId;
  for (const upload of plan.uploads) {
    session.inFlightPaths.add(upload.path);
    if (upload.label) session.inFlightLabels.add(upload.label);
  }
  if (plan.tex?.figureLabel) session.inFlightLabels.add(plan.tex.figureLabel);
  view.dispatch({ effects: addAnchor.of({ id: anchorId, from: plan.from, to: plan.to }) });

  try {
    const conversionErrors: string[] = [];
    const items: { path: string; data: Blob }[] = [];
    for (const upload of plan.uploads) {
      const file = files[upload.index]!;
      if (!upload.convertToPng) {
        items.push({ path: upload.path, data: file });
        continue;
      }
      try {
        items.push({ path: upload.path, data: await convertImageToPng(file) });
      } catch {
        conversionErrors.push(
          formatRefusalMessage({
            index: upload.index,
            name: file.name,
            reason: "Couldn't convert image to PNG",
          }),
        );
      }
    }
    if (session.destroyed) return;
    if (conversionErrors.length > 0) {
      toastUploadErrors(conversionErrors);
    }
    if (items.length === 0) return;

    const result = await uploadFiles(host.projectId, host.project, items);
    if (session.destroyed) return;

    const anchor = view.state.field(pendingImageAnchors).get(anchorId);
    view.dispatch({ effects: removeAnchor.of(anchorId) });
    if (!anchor || view.state.readOnly || result.uploaded.length === 0) return;

    const uploadedPaths = new Set(result.uploaded.map((file) => file.path));
    const succeeded = plan.uploads.filter((upload) => uploadedPaths.has(upload.path));
    const template =
      plan.targetType === "md"
        ? buildMarkdownSnippet(succeeded, host.getFilePath())
        : plan.tex
          ? buildTexSnippet(succeeded, plan.tex)
          : null;
    if (!template) return;

    applyInsert(view, plan, template, anchor.from, anchor.to, source === "drop", host);
  } finally {
    for (const upload of plan.uploads) {
      session.inFlightPaths.delete(upload.path);
      if (upload.label) session.inFlightLabels.delete(upload.label);
    }
    if (plan.tex?.figureLabel) session.inFlightLabels.delete(plan.tex.figureLabel);
    if (!session.destroyed && view.state.field(pendingImageAnchors).has(anchorId)) {
      view.dispatch({ effects: removeAnchor.of(anchorId) });
    }
  }
}

function handleTreeDrop(
  view: EditorView,
  host: ImageInsertHost,
  session: ExtensionSession,
  files: readonly DraggedProjectFile[],
  pos: number,
) {
  const filePath = host.getFilePath();
  const targetType = imageTargetType(filePath);
  if (!targetType) return;

  const plan = planImageInsert({
    text: view.state.doc.toString(),
    from: pos,
    to: pos,
    filePath,
    projectPaths: [...host.getProjectPaths(), ...session.inFlightPaths],
    projectFolders: host.getProjectFolders(),
    projectTexts: targetType === "tex" ? host.getProjectTexSources() : undefined,
    extraLabels: targetType === "tex" ? [...session.inFlightLabels] : undefined,
    files: files.map((file) => ({
      name: file.path,
      type: file.kind === "text" ? "text/plain" : "",
      source: "tree",
    })),
    imageFolder: host.getImageFolder?.(),
  });

  if (plan.refusals.length > 0) {
    toastUploadErrors(plan.refusals.map(formatRefusalMessage));
  }
  if (!plan.snippet || !plan.targetType) return;

  applyInsert(view, plan, plan.snippet, plan.from, plan.to, true, host);
}

export function imageDropAttribute(enabled: boolean): Extension {
  return enabled ? EditorView.editorAttributes.of({ "data-editor-image-drop": "" }) : [];
}

export function imageInsertExtension(getHost: () => ImageInsertHost | null): Extension {
  const session: ExtensionSession = {
    nextAnchorId: 0,
    destroyed: false,
    inFlightPaths: new Set(),
    inFlightLabels: new Set(),
  };

  function handleDragOver(event: DragEvent, view: EditorView) {
    const data = event.dataTransfer;
    if (!data) return false;
    const ownDrag = isOwnDrag(data);
    if (!ownDrag && !data.types.includes("Files")) return false;
    if (view.state.readOnly) {
      if (!ownDrag) return false;
      event.preventDefault();
      data.dropEffect = "none";
      return true;
    }
    const host = getHost();
    if (!host || !imageTargetType(host.getFilePath())) return false;
    event.preventDefault();
    data.dropEffect = ownDrag && !isOwnFileDrag(data) ? "none" : "copy";
    return false;
  }

  function handleDrop(event: DragEvent, view: EditorView) {
    const data = event.dataTransfer;
    if (!data) return false;
    const ownDrag = isOwnDrag(data);
    if (view.state.readOnly) {
      if (!ownDrag) return false;
      event.preventDefault();
      return true;
    }
    const host = getHost();
    if (!host || !imageTargetType(host.getFilePath())) return false;
    if (ownDrag) {
      event.preventDefault();
      const dragged = readOwnFileDrag(data, host.projectId);
      if (!dragged || dragged.length === 0) return true;
      const dropPos = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
      handleTreeDrop(view, host, session, dragged, dropPos);
      return true;
    }
    const files = [...data.files];
    if (files.length === 0) return false;
    event.preventDefault();
    const dropPos = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
    void handleIncomingFiles(view, host, session, files, "drop", dropPos, dropPos);
    return true;
  }

  const domFallback = ViewPlugin.fromClass(
    class {
      private view: EditorView;
      private onDragOver: (event: DragEvent) => void;
      private onDrop: (event: DragEvent) => void;

      constructor(view: EditorView) {
        this.view = view;
        this.onDragOver = (event) => {
          if (!event.defaultPrevented) handleDragOver(event, view);
        };
        this.onDrop = (event) => {
          if (!event.defaultPrevented) handleDrop(event, view);
        };
        view.dom.addEventListener("dragover", this.onDragOver);
        view.dom.addEventListener("drop", this.onDrop);
      }

      destroy() {
        session.destroyed = true;
        this.view.dom.removeEventListener("dragover", this.onDragOver);
        this.view.dom.removeEventListener("drop", this.onDrop);
      }
    },
  );

  return [
    pendingImageAnchors,
    domFallback,
    EditorView.domEventHandlers({
      paste(event, view) {
        if (view.state.readOnly) return false;
        const data = event.clipboardData;
        if (!data) return false;
        const files = clipboardFiles(data);
        if (files.length === 0) return false;
        if (
          clipboardPrefersText({
            plainText: data.getData("text/plain"),
            types: [...data.types],
            fileNames: files.map((file) => file.name),
            uriList: data.getData("text/uri-list"),
          })
        ) {
          return false;
        }
        const host = getHost();
        if (!host || !imageTargetType(host.getFilePath())) return false;
        event.preventDefault();
        const { from, to } = view.state.selection.main;
        void handleIncomingFiles(view, host, session, files, "paste", from, to);
        return true;
      },
      dragover: handleDragOver,
      drop: handleDrop,
    }),
  ];
}

export { addAnchor as addPendingImageAnchor, removeAnchor as removePendingImageAnchor };
