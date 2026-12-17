import type { DocFile } from "@backslash/shared/doc";
import type { QueryClient } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import type { CollabSession } from "@/features/editor/use-collab";
import printCss from "@/features/reader/print.css?inline";
import { ReaderContent } from "@/features/reader/reader-content";
import { blobQuery, imageBlobRequests, type ImageBlobState } from "@/features/reader/reader-images";
import { readMarkdownSource } from "@/features/reader/reader-source";
import { renderMarkdown } from "@/features/reader/render-markdown";

const SETTLE_TIMEOUT_MS = 10_000;

interface ExportOptions {
  projectId: string;
  files: DocFile[];
  session: CollabSession;
  activeId: string | null;
  queryClient: QueryClient;
}

function documentTitle(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name.replace(/\.md$/i, "") || name;
}

function whenLoaded(target: HTMLLinkElement | HTMLIFrameElement): Promise<void> {
  return new Promise((resolve) => {
    target.addEventListener("load", () => resolve(), { once: true });
    target.addEventListener("error", () => resolve(), { once: true });
  });
}

async function loadImages(
  projectId: string,
  imagePaths: string[],
  files: DocFile[],
  queryClient: QueryClient,
): Promise<Map<string, ImageBlobState>> {
  const filesByPath = new Map(files.map((f) => [f.path, f]));
  const images = new Map<string, ImageBlobState>();
  await Promise.all(
    imageBlobRequests(imagePaths, filesByPath, projectId).map(async ({ key, hash, mime }) => {
      try {
        const blob = await queryClient.fetchQuery(blobQuery(projectId, hash, mime));
        images.set(key, { status: "ready", url: URL.createObjectURL(blob) });
      } catch {
        images.set(key, { status: "error" });
      }
    }),
  );
  return images;
}

async function createPrintFrame(title: string): Promise<HTMLIFrameElement> {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
  frame.srcdoc =
    "<!doctype html><html lang='en'><head><meta charset='utf-8'></head><body></body></html>";
  const loaded = whenLoaded(frame);
  document.body.append(frame);
  await loaded;

  const doc = frame.contentDocument;
  if (!doc) throw new Error("Print frame has no document");
  doc.title = title;
  const sheets: Promise<void>[] = [];
  for (const source of document.querySelectorAll("style")) {
    const style = doc.createElement("style");
    style.textContent = source.textContent;
    doc.head.append(style);
  }
  for (const source of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) {
    const link = doc.createElement("link");
    link.rel = "stylesheet";
    link.href = source.href;
    sheets.push(whenLoaded(link));
    doc.head.append(link);
  }
  const style = doc.createElement("style");
  style.textContent = printCss;
  doc.head.append(style);
  await Promise.all(sheets);
  return frame;
}

async function settle(doc: Document): Promise<void> {
  doc.body.getBoundingClientRect();
  await Promise.all([...doc.images].map((img) => img.decode().catch(() => undefined)));
  await doc.fonts.ready;
}

function timeout(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function printReader({
  projectId,
  files,
  session,
  activeId,
  queryClient,
}: ExportOptions): Promise<void> {
  const source = readMarkdownSource(session, activeId);
  if (source.path === null || source.text === null || source.text.trim() === "") {
    toast.error("Nothing to export: open a .md file with some text.");
    return;
  }
  const rendered = renderMarkdown(source.text, {
    filePath: source.path,
    projectPaths: files.map((f) => f.path),
  });
  const images = await loadImages(projectId, rendered.imagePaths, files, queryClient);
  const title = documentTitle(source.path);
  const frame = await createPrintFrame(title);
  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  if (!doc || !win) throw new Error("Print frame has no document");

  const container = doc.createElement("div");
  doc.body.append(container);
  const root = createRoot(container);
  flushSync(() =>
    root.render(
      <ReaderContent
        tree={rendered.tree}
        className="reader-content"
        projectId={projectId}
        filesByPath={new Map(files.map((f) => [f.path, f]))}
        images={images}
        onOpenFile={() => {}}
      />,
    ),
  );
  for (const details of doc.querySelectorAll("details")) details.open = true;
  await Promise.race([settle(doc), timeout(SETTLE_TIMEOUT_MS)]);

  const appTitle = document.title;
  const cleanup = () => {
    root.unmount();
    frame.remove();
    document.title = appTitle;
    for (const image of images.values()) {
      if (image.status === "ready") URL.revokeObjectURL(image.url);
    }
  };
  win.addEventListener("afterprint", cleanup, { once: true });
  document.title = title;
  win.focus();
  win.print();
}

export async function exportReaderPdf(options: ExportOptions): Promise<void> {
  try {
    await printReader(options);
  } catch {
    toast.error("Couldn't export this file. Try again.");
  }
}
