import { useEffect, useMemo, useRef, useState } from "react";
import { ReaderContent } from "@/features/reader/reader-content";
import { imageMimeType, type ImageBlobState } from "@/features/reader/reader-images";
import {
  blobKey,
  HostMessage,
  type BlobRequest,
  type FrameMessage,
  type ReaderFile,
  type ReaderTheme,
  type RenderMessage,
} from "@/features/reader/reader-messages";
import { renderMarkdown } from "@/features/reader/render-markdown";
import {
  fontMimeType,
  rewriteStyleSheetUrls,
  styleSheetTarget,
  styleSheetUrls,
  type StyleSheetTarget,
} from "@/features/reader/style-sheet";

const SETTLE_TIMEOUT_MS = 10_000;
const BLOB_POLL_MS = 50;

function post(message: FrameMessage) {
  window.parent.postMessage(message, "*");
}

function blobRequest(file: ReaderFile | undefined, mime: string | null): BlobRequest | null {
  if (file?.kind !== "blob" || mime === null) return null;
  return { key: blobKey(file.hash, mime), hash: file.hash, mime };
}

function sheetAssetRequest(
  target: StyleSheetTarget,
  filesByPath: Map<string, ReaderFile>,
): BlobRequest | null {
  if (target.kind !== "project") return null;
  const mime = imageMimeType(target.path) ?? fontMimeType(target.path);
  return blobRequest(filesByPath.get(target.path), mime);
}

function themeCss(theme: ReaderTheme): string {
  const declarations = Object.entries(theme.variables)
    .map(([name, value]) => `${name}: ${value};`)
    .join(" ");
  return `@media screen { :root { ${declarations} } }`;
}

function useHostMessages() {
  const [render, setRender] = useState<RenderMessage | null>(null);
  const [blobs, setBlobs] = useState<Map<string, ImageBlobState>>(() => new Map());
  const [printTitle, setPrintTitle] = useState<string | null>(null);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      const parsed = HostMessage.safeParse(event.data);
      if (!parsed.success) return;
      const message = parsed.data;
      if (message.type === "render") {
        setRender(message);
      } else if (message.type === "blob") {
        const state: ImageBlobState = message.blob
          ? { status: "ready", url: URL.createObjectURL(message.blob) }
          : { status: "error" };
        setBlobs((current) => new Map(current).set(message.key, state));
      } else {
        setPrintTitle(message.title);
      }
    };
    window.addEventListener("message", onMessage);
    post({ type: "ready" });
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return { render, blobs, setBlobs, printTitle };
}

function forwardShortcut(event: KeyboardEvent) {
  const mod = event.ctrlKey || event.metaKey;
  if (!mod && !event.altKey && event.key !== "F1") return;
  if (mod && (event.key === "s" || event.key === "p")) event.preventDefault();
  post({
    type: "key",
    key: event.key,
    code: event.code,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    altKey: event.altKey,
    shiftKey: event.shiftKey,
  });
}

async function settle(): Promise<void> {
  document.body.getBoundingClientRect();
  await Promise.all([...document.images].map((img) => img.decode().catch(() => undefined)));
  await document.fonts.ready;
}

function timeout(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function blobsSettled(pending: () => boolean): Promise<void> {
  const deadline = Date.now() + SETTLE_TIMEOUT_MS;
  while (pending() && Date.now() < deadline) await timeout(BLOB_POLL_MS);
}

export function ReaderFrame() {
  const { render, blobs, setBlobs, printTitle } = useHostMessages();

  useEffect(() => {
    window.addEventListener("keydown", forwardShortcut, { capture: true });
    return () => window.removeEventListener("keydown", forwardShortcut, { capture: true });
  }, []);

  const path = render?.path ?? null;
  const text = render?.text ?? null;
  const files = render?.files;

  const filesByPath = useMemo(
    () => new Map((files ?? []).map((file) => [file.path, file])),
    [files],
  );

  const rendered = useMemo(() => {
    if (path === null || text === null) return null;
    return renderMarkdown(text, { filePath: path, projectPaths: filesByPath.keys() });
  }, [path, text, filesByPath]);

  const sheet = render?.sheet ?? null;
  const appOrigin = render?.appOrigin ?? "";

  const sheetTargets = useMemo(() => {
    const targets = new Map<string, StyleSheetTarget>();
    if (!sheet) return targets;
    for (const raw of styleSheetUrls(sheet.text)) {
      const target = styleSheetTarget(raw, sheet.path, appOrigin);
      if (target) targets.set(raw, target);
    }
    return targets;
  }, [sheet, appOrigin]);

  const requests = useMemo(() => {
    const list = new Map<string, BlobRequest>();
    for (const path of rendered?.imagePaths ?? []) {
      const request = blobRequest(filesByPath.get(path), imageMimeType(path));
      if (request) list.set(request.key, request);
    }
    for (const target of sheetTargets.values()) {
      const request = sheetAssetRequest(target, filesByPath);
      if (request) list.set(request.key, request);
    }
    return [...list.values()];
  }, [rendered, sheetTargets, filesByPath]);

  const requestKeys = requests.map((r) => r.key).join("\n");
  const requestsRef = useRef(requests);
  useEffect(() => {
    requestsRef.current = requests;
  }, [requests]);

  useEffect(() => {
    const current = requestsRef.current;
    post({ type: "need", blobs: current });
    const needed = new Set(current.map((r) => r.key));
    setBlobs((current) => {
      const unused = [...current.keys()].filter((key) => !needed.has(key));
      if (unused.length === 0) return current;
      const next = new Map(current);
      for (const key of unused) {
        const state = next.get(key);
        if (state?.status === "ready") URL.revokeObjectURL(state.url);
        next.delete(key);
      }
      return next;
    });
  }, [requestKeys, setBlobs]);

  const sheetCss = useMemo(() => {
    if (!sheet) return "";
    return rewriteStyleSheetUrls(sheet.text, (raw) => {
      const target = sheetTargets.get(raw);
      if (!target) return null;
      if (target.kind === "external") return target.url;
      const request = sheetAssetRequest(target, filesByPath);
      const state = request ? blobs.get(request.key) : undefined;
      return state?.status === "ready" ? state.url : null;
    });
  }, [sheet, sheetTargets, filesByPath, blobs]);

  const theme = render?.theme;
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme?.dark ?? false);
  }, [theme?.dark]);

  const scrolledPath = useRef<string | null>(null);
  useEffect(() => {
    if (path === null || scrolledPath.current === path) return;
    scrolledPath.current = path;
    window.scrollTo(0, 0);
  }, [path]);

  const pending = requests.some((r) => !blobs.has(r.key));
  const pendingRef = useRef(pending);
  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);

  const printed = useRef(false);
  useEffect(() => {
    if (printTitle === null || printed.current) return;
    printed.current = true;
    void (async () => {
      await blobsSettled(() => pendingRef.current);
      for (const details of document.querySelectorAll("details")) details.open = true;
      document.documentElement.classList.remove("dark");
      document.title = printTitle;
      await Promise.race([settle(), timeout(SETTLE_TIMEOUT_MS)]);
      window.print();
      post({ type: "printed" });
    })();
  }, [printTitle]);

  if (!render || !rendered) return null;

  return (
    <>
      <style>{theme ? themeCss(theme) : ""}</style>
      <style>{sheetCss}</style>
      <ReaderContent
        tree={rendered.tree}
        readerStyle={render.style}
        filesByPath={filesByPath}
        images={blobs}
        onOpenFile={(fileId) => post({ type: "open-file", fileId })}
      />
    </>
  );
}
