import { snippet } from "@codemirror/autocomplete";
import { EditorSelection, StateEffect, StateField, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { toastUploadErrors, uploadFiles, type UploadTarget } from "@/features/files/upload";
import {
  buildTexSnippet,
  clipboardPrefersText,
  formatRefusalMessage,
  imageTargetType,
  planImageInsert,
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

async function handleIncomingFiles(
  view: EditorView,
  host: ImageInsertHost,
  session: ExtensionSession,
  files: File[],
  source: ImageSource,
  from: number,
  to: number,
) {
  const plan = planImageInsert({
    text: view.state.doc.toString(),
    from,
    to,
    filePath: host.getFilePath(),
    projectPaths: [...host.getProjectPaths(), ...session.inFlightPaths],
    projectFolders: host.getProjectFolders(),
    projectTexts: host.getProjectTexSources(),
    extraLabels: [...session.inFlightLabels],
    files: files.map((file) => ({ name: file.name, type: file.type, source })),
    imageFolder: host.getImageFolder?.(),
  });

  if (plan.refusals.length > 0) {
    toastUploadErrors(plan.refusals.map(formatRefusalMessage));
  }
  if (plan.uploads.length === 0 || !plan.placement) return;

  const anchorId = ++session.nextAnchorId;
  for (const upload of plan.uploads) {
    session.inFlightPaths.add(upload.path);
    session.inFlightLabels.add(upload.label);
  }
  view.dispatch({ effects: addAnchor.of({ id: anchorId, from, to }) });

  try {
    const result = await uploadFiles(
      host.projectId,
      host.project,
      plan.uploads.map((upload) => ({ path: upload.path, data: files[upload.index]! })),
    );
    if (session.destroyed) return;

    const anchor = view.state.field(pendingImageAnchors).get(anchorId);
    view.dispatch({ effects: removeAnchor.of(anchorId) });
    if (!anchor || view.state.readOnly || result.uploaded.length === 0) return;

    const uploadedPaths = new Set(result.uploaded.map((file) => file.path));
    const succeeded = plan.uploads.filter((upload) => uploadedPaths.has(upload.path));
    const template = buildTexSnippet(succeeded, plan.placement);
    if (!template) return;

    if (plan.placement === "figure") {
      if (view.state.selection.main.from === anchor.to && !view.state.selection.main.empty) {
        view.dispatch({ selection: EditorSelection.cursor(anchor.to) });
      }
      snippet(template)(view, null, anchor.from, anchor.to);
    } else {
      view.dispatch({
        changes: { from: anchor.from, to: anchor.to, insert: template },
        selection: EditorSelection.cursor(anchor.from + template.length),
        scrollIntoView: true,
        userEvent: "input",
      });
    }
    if (source === "drop") view.focus();
  } finally {
    for (const upload of plan.uploads) {
      session.inFlightPaths.delete(upload.path);
      session.inFlightLabels.delete(upload.label);
    }
    if (!session.destroyed && view.state.field(pendingImageAnchors).has(anchorId)) {
      view.dispatch({ effects: removeAnchor.of(anchorId) });
    }
  }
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
    if (view.state.readOnly || !event.dataTransfer?.types.includes("Files")) return false;
    const host = getHost();
    if (!host || !imageTargetType(host.getFilePath())) return false;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    return false;
  }

  function handleDrop(event: DragEvent, view: EditorView) {
    if (view.state.readOnly || !event.dataTransfer) return false;
    const files = [...event.dataTransfer.files];
    if (files.length === 0) return false;
    const host = getHost();
    if (!host || !imageTargetType(host.getFilePath())) return false;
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
