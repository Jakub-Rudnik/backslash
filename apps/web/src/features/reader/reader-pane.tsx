import type { DocFile } from "@backslash/shared/doc";
import { FileExportIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { CollabSession } from "@/features/editor/use-collab";
import { useDocValue } from "@/features/editor/use-doc-value";
import { exportReaderPdf } from "@/features/reader/export-pdf";
import { ReaderContent } from "@/features/reader/reader-content";
import {
  blobQuery,
  imageBlobRequests,
  type ImageBlobRequest,
  type ImageBlobState,
} from "@/features/reader/reader-images";
import { EMPTY_SOURCE, readMarkdownSource } from "@/features/reader/reader-source";
import { renderMarkdown } from "@/features/reader/render-markdown";

function useReaderImages(
  projectId: string,
  requests: ImageBlobRequest[],
): Map<string, ImageBlobState> {
  const queries = useQueries({
    queries: requests.map(({ hash, mime }) => blobQuery(projectId, hash, mime)),
  });

  const cacheRef = useRef(new Map<string, { blob: Blob; url: string }>());
  const [urls, setUrls] = useState<Map<string, string>>(() => new Map());

  useEffect(() => {
    const cache = cacheRef.current;
    const activeKeys = new Set<string>();
    let changed = false;

    for (let i = 0; i < requests.length; i++) {
      const req = requests[i];
      const blob = queries[i]?.data;
      if (!req) continue;
      activeKeys.add(req.key);
      if (!blob) continue;
      const existing = cache.get(req.key);
      if (existing && existing.blob === blob) continue;
      if (existing) URL.revokeObjectURL(existing.url);
      cache.set(req.key, { blob, url: URL.createObjectURL(blob) });
      changed = true;
    }

    for (const [key, entry] of cache) {
      if (!activeKeys.has(key)) {
        URL.revokeObjectURL(entry.url);
        cache.delete(key);
        changed = true;
      }
    }

    if (changed) {
      const next = new Map<string, string>();
      for (const [key, entry] of cache) next.set(key, entry.url);
      // oxlint-disable-next-line react/set-state-in-effect
      setUrls(next);
    }
  }, [requests, queries]);

  useEffect(() => {
    const cache = cacheRef.current;
    return () => {
      for (const entry of cache.values()) URL.revokeObjectURL(entry.url);
      cache.clear();
    };
  }, []);

  return useMemo(() => {
    const states = new Map<string, ImageBlobState>();
    for (let i = 0; i < requests.length; i++) {
      const req = requests[i];
      const query = queries[i];
      if (!req || !query) continue;
      const url = urls.get(req.key);
      if (url) {
        states.set(req.key, { status: "ready", url });
      } else if (query.isError) {
        states.set(req.key, { status: "error" });
      } else {
        states.set(req.key, { status: "loading" });
      }
    }
    return states;
  }, [requests, queries, urls]);
}

export function ReaderPane({
  projectId,
  files,
  session,
  synced,
  activeId,
  onOpenFile,
}: {
  projectId: string;
  files: DocFile[];
  session: CollabSession | null;
  synced: boolean;
  activeId: string | null;
  onOpenFile: (fileId: string) => void;
}) {
  const source = useDocValue(
    synced ? session : null,
    (s) => readMarkdownSource(s, activeId),
    EMPTY_SOURCE,
    activeId,
  );

  const filesByPath = useMemo(() => new Map(files.map((f) => [f.path, f])), [files]);
  const projectPaths = useMemo(() => files.map((f) => f.path), [files]);

  const rendered = useMemo(() => {
    if (source.text === null) return null;
    return renderMarkdown(source.text, {
      filePath: source.path ?? "",
      projectPaths,
    });
  }, [source.text, source.path, projectPaths]);

  const requests = useMemo(
    () => (rendered ? imageBlobRequests(rendered.imagePaths, filesByPath, projectId) : []),
    [rendered, filesByPath, projectId],
  );

  const images = useReaderImages(projectId, requests);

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
  } else if (source.text?.trim() === "") {
    body = (
      <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
        This file is empty.
      </div>
    );
  } else if (rendered) {
    body = (
      <ReaderContent
        tree={rendered.tree}
        className="reader-content mx-auto max-w-3xl px-6 py-8 sm:px-8"
        projectId={projectId}
        filesByPath={filesByPath}
        images={images}
        onOpenFile={onOpenFile}
      />
    );
  }

  return (
    <>
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-2 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate px-1 font-mono">{source.path ?? "Reader"}</span>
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
      <div className="min-h-0 flex-1 overflow-auto bg-background">{body}</div>
    </>
  );
}
