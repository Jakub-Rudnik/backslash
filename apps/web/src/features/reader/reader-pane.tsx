import { isMarkdownFile } from "@backslash/shared";
import { getMainFile, listFiles, type DocFile } from "@backslash/shared/doc";
import { Image01Icon, ImageNotFound01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQueries } from "@tanstack/react-query";
import { toJsxRuntime, type Components } from "hast-util-to-jsx-runtime";
import "katex/dist/katex.min.css";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
} from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import type { CollabSession } from "@/features/editor/use-collab";
import { useDocValue } from "@/features/editor/use-doc-value";
import { previewType } from "@/features/files/mime";
import { renderMarkdown } from "@/features/reader/render-markdown";
import { fetchBlob } from "@/lib/api";
import "@/features/reader/reader.css";

interface ReaderSource {
  path: string | null;
  text: string | null;
}

interface ImageBlobRequest {
  key: string;
  hash: string;
  mime: string;
}

type ImageBlobState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; url: string };

interface ReaderContextValue {
  projectId: string;
  filesByPath: Map<string, DocFile>;
  images: Map<string, ImageBlobState>;
  onOpenFile: (fileId: string) => void;
}

interface ReaderImgProps extends ComponentPropsWithoutRef<"img"> {
  "data-reader-image"?: string;
  "data-reader-path"?: string;
}

interface ReaderLinkProps extends ComponentPropsWithoutRef<"a"> {
  "data-reader-link"?: string;
  "data-reader-path"?: string;
}

const EMPTY_SOURCE: ReaderSource = { path: null, text: null };

const ReaderContext = createContext<ReaderContextValue>({
  projectId: "",
  filesByPath: new Map(),
  images: new Map(),
  onOpenFile: () => {},
});

function imageMimeType(path: string): string | null {
  const type = previewType(path);
  return type?.startsWith("image/") ? type : null;
}

function blobKey(projectId: string, hash: string, mime: string): string {
  return `${projectId}\0${hash}\0${mime}`;
}

function readMarkdownSource(session: CollabSession, activeId: string | null): ReaderSource {
  const files = listFiles(session.doc);
  const active = files.find((f) => f.id === activeId);
  const target =
    active?.kind === "text" && isMarkdownFile(active.path)
      ? active
      : getMainFile(session.doc, "markdown", files);
  if (!target) return EMPTY_SOURCE;
  return { path: target.path, text: target.text.toJSON() };
}

function useReaderImages(
  projectId: string,
  requests: ImageBlobRequest[],
): Map<string, ImageBlobState> {
  const queries = useQueries({
    queries: requests.map(({ hash, mime }) => ({
      queryKey: ["blob", projectId, hash, mime],
      queryFn: () => fetchBlob(projectId, hash, mime),
      staleTime: Infinity,
    })),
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

function ImagePlaceholder({
  alt,
  path,
  loading,
}: {
  alt?: string;
  path?: string;
  loading?: boolean;
}) {
  const label = alt?.trim();
  const detail = label && path && label !== path ? `${label} (${path})` : (path ?? label);
  const accessibleLabel = loading
    ? detail
      ? `Loading image: ${detail}`
      : "Loading image"
    : detail
      ? `Missing image: ${detail}`
      : "Missing image";

  return (
    <span
      className={
        loading ? "reader-image-placeholder reader-image-loading" : "reader-image-placeholder"
      }
      role={loading ? "status" : "img"}
      aria-label={accessibleLabel}
    >
      <HugeiconsIcon
        icon={loading ? Image01Icon : ImageNotFound01Icon}
        className="size-4 shrink-0"
        aria-hidden="true"
      />
      <span className="reader-image-placeholder-text">
        <span>
          {loading ? "Loading image" : "Missing image"}
          {label ? `: ${label}` : ""}
        </span>
        {path && path !== label ? (
          <span className="reader-image-placeholder-path">{path}</span>
        ) : null}
      </span>
    </span>
  );
}

function ReaderImage({
  "data-reader-image": kind,
  "data-reader-path": readerPath,
  src,
  alt,
  ...props
}: ReaderImgProps) {
  const { projectId, filesByPath, images } = useContext(ReaderContext);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (kind === "external" && src) {
    if (failedSrc === src) {
      return <ImagePlaceholder alt={alt} path={src} />;
    }
    return <img {...props} src={src} alt={alt ?? ""} onError={() => setFailedSrc(src)} />;
  }

  if (kind === "project" && readerPath) {
    const file = filesByPath.get(readerPath);
    const mime = file?.kind === "blob" ? imageMimeType(file.path) : null;
    if (!file || file.kind !== "blob" || !mime) {
      return <ImagePlaceholder alt={alt} path={readerPath} />;
    }
    const state = images.get(blobKey(projectId, file.hash, mime));
    if (!state || state.status === "loading") {
      return <ImagePlaceholder alt={alt} path={readerPath} loading />;
    }
    if (state.status === "error" || failedSrc === state.url) {
      return <ImagePlaceholder alt={alt} path={readerPath} />;
    }
    return (
      <img {...props} src={state.url} alt={alt ?? ""} onError={() => setFailedSrc(state.url)} />
    );
  }

  return <ImagePlaceholder alt={alt} path={readerPath} />;
}

function ReaderLink({
  "data-reader-link": kind,
  "data-reader-path": readerPath,
  href,
  title,
  children,
  ...props
}: ReaderLinkProps) {
  const { filesByPath, onOpenFile } = useContext(ReaderContext);

  if (kind === "markdown" && readerPath) {
    const target = filesByPath.get(readerPath);
    if (target?.kind === "text") {
      return (
        <a
          {...props}
          href={href ?? readerPath}
          title={title ?? readerPath}
          onClick={(e) => {
            e.preventDefault();
            onOpenFile(target.id);
          }}
        >
          {children}
        </a>
      );
    }
    return (
      <span className="reader-missing-link" title={title ?? `Missing file: ${readerPath}`}>
        {children}
      </span>
    );
  }

  if (kind === "missing") {
    return (
      <span
        className="reader-missing-link"
        title={title ?? (readerPath ? `Missing file: ${readerPath}` : "Missing file")}
      >
        {children}
      </span>
    );
  }

  if (kind === "unresolved") {
    return (
      <span className="reader-missing-link" title={title ?? readerPath}>
        {children}
      </span>
    );
  }

  return (
    <a {...props} href={href} title={title}>
      {children}
    </a>
  );
}

const COMPONENTS: Partial<Components> = {
  a: ReaderLink,
  img: ReaderImage,
  input: ({ checked, ...props }) => (
    <input {...props} checked={Boolean(checked)} readOnly disabled />
  ),
  table: (props) => (
    <div className="reader-table">
      <table {...props} />
    </div>
  ),
};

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

  const requests = useMemo(() => {
    if (!rendered) return [];
    const seen = new Set<string>();
    const list: ImageBlobRequest[] = [];
    for (const path of rendered.imagePaths) {
      const file = filesByPath.get(path);
      if (!file || file.kind !== "blob") continue;
      const mime = imageMimeType(file.path);
      if (!mime) continue;
      const key = blobKey(projectId, file.hash, mime);
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({ key, hash: file.hash, mime });
    }
    return list;
  }, [rendered, filesByPath, projectId]);

  const images = useReaderImages(projectId, requests);

  const contextValue = useMemo<ReaderContextValue>(
    () => ({ projectId, filesByPath, images, onOpenFile }),
    [projectId, filesByPath, images, onOpenFile],
  );

  const content = useMemo(() => {
    if (!rendered) return null;
    return toJsxRuntime(rendered.tree, { Fragment, jsx, jsxs, components: COMPONENTS });
  }, [rendered]);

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
  } else {
    body = (
      <ReaderContext.Provider value={contextValue}>
        <article className="reader-content mx-auto max-w-3xl px-6 py-8 sm:px-8">{content}</article>
      </ReaderContext.Provider>
    );
  }

  return (
    <>
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-xs text-muted-foreground">
        <span className="truncate font-mono">{source.path ?? "Reader"}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto bg-background">{body}</div>
    </>
  );
}
