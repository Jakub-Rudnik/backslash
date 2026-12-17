import { BuiltInStyle } from "@backslash/shared/doc";
import * as z from "zod";

export const READER_FRAME_SRC = "/reader-frame.html";
export const READER_FRAME_SANDBOX =
  "allow-scripts allow-modals allow-popups allow-popups-to-escape-sandbox";

export const THEME_VARIABLES = [
  "--background",
  "--foreground",
  "--muted",
  "--muted-foreground",
  "--border",
  "--brand",
] as const;

export const ReaderFile = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), id: z.string(), path: z.string() }),
  z.object({ kind: z.literal("blob"), id: z.string(), path: z.string(), hash: z.string() }),
]);
export type ReaderFile = z.infer<typeof ReaderFile>;

export const ReaderTheme = z.object({
  dark: z.boolean(),
  variables: z.record(z.string(), z.string()),
});
export type ReaderTheme = z.infer<typeof ReaderTheme>;

export const ReaderRender = z.object({
  path: z.string(),
  text: z.string(),
  files: z.array(ReaderFile),
  style: BuiltInStyle,
  sheet: z.object({ path: z.string(), text: z.string() }).nullable(),
  theme: ReaderTheme,
});
export type ReaderRender = z.infer<typeof ReaderRender>;

export const RenderMessage = ReaderRender.extend({
  type: z.literal("render"),
  appOrigin: z.string(),
});
export type RenderMessage = z.infer<typeof RenderMessage>;

export const BlobRequest = z.object({ key: z.string(), hash: z.string(), mime: z.string() });
export type BlobRequest = z.infer<typeof BlobRequest>;

export const HostMessage = z.discriminatedUnion("type", [
  RenderMessage,
  z.object({ type: z.literal("blob"), key: z.string(), blob: z.instanceof(Blob).nullable() }),
  z.object({ type: z.literal("print"), title: z.string() }),
]);
export type HostMessage = z.infer<typeof HostMessage>;

export const FrameMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready") }),
  z.object({ type: z.literal("need"), blobs: z.array(BlobRequest) }),
  z.object({ type: z.literal("open-file"), fileId: z.string() }),
  z.object({
    type: z.literal("key"),
    key: z.string(),
    code: z.string(),
    ctrlKey: z.boolean(),
    metaKey: z.boolean(),
    altKey: z.boolean(),
    shiftKey: z.boolean(),
  }),
  z.object({ type: z.literal("printed") }),
]);
export type FrameMessage = z.infer<typeof FrameMessage>;

export function blobKey(hash: string, mime: string): string {
  return `${hash}\0${mime}`;
}
