import type { DocFile } from "@backslash/shared/doc";
import { FileExportIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import type { CollabSession } from "@/features/editor/use-collab";
import { useDocValue } from "@/features/editor/use-doc-value";
import { exportReaderPdf } from "@/features/reader/export-pdf";
import {
  hostReaderFrame,
  readTheme,
  type ReaderFrameHost,
} from "@/features/reader/reader-frame-host";
import { blobQuery } from "@/features/reader/reader-images";
import {
  READER_FRAME_SANDBOX,
  READER_FRAME_SRC,
  type BlobRequest,
  type ReaderFile,
} from "@/features/reader/reader-messages";
import {
  EMPTY_SOURCE,
  readerFiles,
  readMarkdownSource,
  type ReaderSource,
} from "@/features/reader/reader-source";
import { StyleMenu } from "@/features/reader/style-menu";

function subscribeRootClass(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}

function useDarkRoot(): boolean {
  return useSyncExternalStore(subscribeRootClass, () =>
    document.documentElement.classList.contains("dark"),
  );
}

interface ReaderViewProps {
  projectId: string;
  path: string;
  text: string;
  files: ReaderFile[];
  source: ReaderSource;
  onOpenFile: (fileId: string) => void;
}

function ReaderView({ projectId, path, text, files, source, onOpenFile }: ReaderViewProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const hostRef = useRef<ReaderFrameHost | null>(null);
  const queryClient = useQueryClient();
  const dark = useDarkRoot();
  const openFile = useEffectEvent((fileId: string) => onOpenFile(fileId));
  const fetchBlob = useEffectEvent(({ hash, mime }: BlobRequest) =>
    queryClient.fetchQuery(blobQuery(projectId, hash, mime)),
  );

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const host = hostReaderFrame(frame, {
      fetchBlob: (request) => fetchBlob(request),
      onOpenFile: (fileId) => openFile(fileId),
    });
    hostRef.current = host;
    return () => {
      host.dispose();
      hostRef.current = null;
    };
  }, []);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    hostRef.current?.render({
      path,
      text,
      files,
      style: source.style,
      sheet: source.sheet,
      theme: readTheme(frame, dark),
    });
  }, [path, text, files, source.style, source.sheet, dark]);

  return (
    <iframe
      ref={frameRef}
      src={READER_FRAME_SRC}
      sandbox={READER_FRAME_SANDBOX}
      title="Rendered view"
      className="block size-full border-0 bg-background"
    />
  );
}

export function ReaderPane({
  projectId,
  files,
  session,
  synced,
  readOnly,
  activeId,
  onOpenFile,
}: {
  projectId: string;
  files: DocFile[];
  session: CollabSession | null;
  synced: boolean;
  readOnly: boolean;
  activeId: string | null;
  onOpenFile: (fileId: string) => void;
}) {
  const source = useDocValue(
    synced ? session : null,
    (s) => readMarkdownSource(s, activeId),
    EMPTY_SOURCE,
    activeId,
  );

  const frameFiles = useMemo(() => readerFiles(files), [files]);

  const queryClient = useQueryClient();
  const [exporting, setExporting] = useState(false);

  async function exportPdf() {
    if (!session) return;
    setExporting(true);
    try {
      await exportReaderPdf({ projectId, files, session, activeId, queryClient });
    } finally {
      setExporting(false);
    }
  }

  const empty = source.path === null || source.text?.trim() === "";

  let body;
  if (!synced) {
    body = (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        Loading project…
      </div>
    );
  } else if (source.path === null) {
    body = (
      <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
        Add a .md file to see its rendered view.
      </div>
    );
  } else if (source.text === null || source.text.trim() === "") {
    body = (
      <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
        This file is empty.
      </div>
    );
  } else {
    body = (
      <ReaderView
        projectId={projectId}
        path={source.path}
        text={source.text}
        files={frameFiles}
        source={source}
        onOpenFile={onOpenFile}
      />
    );
  }

  return (
    <>
      <div className="flex h-10 shrink-0 items-center gap-1 border-b px-2 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate px-1 font-mono">{source.path ?? "Reader"}</span>
        {session && synced && !readOnly && (
          <StyleMenu session={session} files={files} source={source} onOpenFile={onOpenFile} />
        )}
        <Button
          size="sm"
          className="h-7"
          onClick={() => void exportPdf()}
          disabled={!synced || empty || exporting}
          title="Save the rendered view as a PDF"
        >
          <HugeiconsIcon icon={FileExportIcon} data-icon="inline-start" />
          Export
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden bg-background">{body}</div>
    </>
  );
}
