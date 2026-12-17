import type { DocFile } from "@backslash/shared/doc";
import { Image01Icon, ImageNotFound01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { Root } from "hast";
import { toJsxRuntime, type Components } from "hast-util-to-jsx-runtime";
import "katex/dist/katex.min.css";
import { createContext, useContext, useMemo, useState, type ComponentPropsWithoutRef } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { blobKey, imageMimeType, type ImageBlobState } from "@/features/reader/reader-images";
import "@/features/reader/reader.css";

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

interface ReaderContentProps extends ReaderContextValue {
  tree: Root;
  className: string;
}

const ReaderContext = createContext<ReaderContextValue>({
  projectId: "",
  filesByPath: new Map(),
  images: new Map(),
  onOpenFile: () => {},
});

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

export function ReaderContent({
  tree,
  className,
  projectId,
  filesByPath,
  images,
  onOpenFile,
}: ReaderContentProps) {
  const value = useMemo<ReaderContextValue>(
    () => ({ projectId, filesByPath, images, onOpenFile }),
    [projectId, filesByPath, images, onOpenFile],
  );
  const content = useMemo(
    () => toJsxRuntime(tree, { Fragment, jsx, jsxs, components: COMPONENTS }),
    [tree],
  );
  return (
    <ReaderContext.Provider value={value}>
      <article className={className}>{content}</article>
    </ReaderContext.Provider>
  );
}
