import { isMarkdownFile } from "@backslash/shared";
import { getMainFile, listFiles } from "@backslash/shared/doc";
import { toJsxRuntime, type Components } from "hast-util-to-jsx-runtime";
import "katex/dist/katex.min.css";
import { useMemo } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import type { CollabSession } from "@/features/editor/use-collab";
import { useDocValue } from "@/features/editor/use-doc-value";
import { renderMarkdown } from "@/features/reader/render-markdown";
import "@/features/reader/reader.css";

interface ReaderSource {
  path: string | null;
  text: string | null;
}

const EMPTY_SOURCE: ReaderSource = { path: null, text: null };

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

const COMPONENTS: Partial<Components> = {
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
  session,
  synced,
  activeId,
}: {
  session: CollabSession | null;
  synced: boolean;
  activeId: string | null;
}) {
  const source = useDocValue(
    synced ? session : null,
    (s) => readMarkdownSource(s, activeId),
    EMPTY_SOURCE,
    activeId,
  );

  const content = useMemo(() => {
    if (source.text === null) return null;
    const { tree } = renderMarkdown(source.text);
    return toJsxRuntime(tree, { Fragment, jsx, jsxs, components: COMPONENTS });
  }, [source.text]);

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
      <article className="reader-content mx-auto max-w-3xl px-6 py-8 sm:px-8">{content}</article>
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
