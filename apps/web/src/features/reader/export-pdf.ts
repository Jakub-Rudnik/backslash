import type { DocFile } from "@backslash/shared/doc";
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { CollabSession } from "@/features/editor/use-collab";
import { hostReaderFrame, readTheme } from "@/features/reader/reader-frame-host";
import { blobQuery } from "@/features/reader/reader-images";
import { READER_FRAME_SANDBOX, READER_FRAME_SRC } from "@/features/reader/reader-messages";
import { readerFiles, readMarkdownSource } from "@/features/reader/reader-source";

const READY_TIMEOUT_MS = 15_000;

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

function failAfter(ms: number): Promise<never> {
  return new Promise((_, reject) => setTimeout(() => reject(new Error("Timed out")), ms));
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

  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.sandbox.value = READER_FRAME_SANDBOX;
  frame.src = READER_FRAME_SRC;
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
  const host = hostReaderFrame(frame, {
    fetchBlob: ({ hash, mime }) => queryClient.fetchQuery(blobQuery(projectId, hash, mime)),
  });
  document.body.append(frame);

  const title = documentTitle(source.path);
  const appTitle = document.title;
  try {
    host.render({
      path: source.path,
      text: source.text,
      files: readerFiles(files),
      style: source.style,
      sheet: source.sheet,
      theme: readTheme(document.documentElement, false),
    });
    await Promise.race([host.ready, failAfter(READY_TIMEOUT_MS)]);
    document.title = title;
    await host.print(title);
  } finally {
    document.title = appTitle;
    host.dispose();
    frame.remove();
  }
}

export async function exportReaderPdf(options: ExportOptions): Promise<void> {
  try {
    await printReader(options);
  } catch {
    toast.error("Couldn't export this file. Try again.");
  }
}
