import type { DocFile } from "@backslash/shared/doc";
import * as Y from "yjs";
import * as z from "zod";
import type { CollabUser } from "@/lib/user";

const YId = z.object({
  client: z.number().int().nonnegative(),
  clock: z.number().int().nonnegative(),
});

const RelativePositionJson = z
  .object({
    type: YId.nullish(),
    tname: z.string().nullish(),
    item: YId.nullish(),
    assoc: z.number().int().nullish(),
  })
  .refine((pos) => pos.item != null || pos.type != null || pos.tname != null);

export const PeerCursor = z.object({
  anchor: RelativePositionJson,
  head: RelativePositionJson,
});

export type PeerCursor = z.infer<typeof PeerCursor>;

export interface PeerLocation {
  fileId: string;
  path: string;
  line: number | null;
}

export interface PeerLocationInput {
  fileId: string | null;
  cursor?: unknown;
}

export interface PeerCandidate extends PeerLocationInput {
  clientId: number;
  user: CollabUser;
  compiling: boolean;
}

export interface ResolvedPeer<T extends PeerCandidate = PeerCandidate> {
  peer: T;
  compiling: boolean;
  location: PeerLocation | null;
}

export function offsetToLine(text: string, offset: number): number {
  const end = Math.min(Math.max(offset, 0), text.length);
  let line = 1;
  for (let i = 0; i < end; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 10) {
      line++;
    } else if (ch === 13) {
      line++;
      if (i + 1 < end && text.charCodeAt(i + 1) === 10) i++;
    }
  }
  return line;
}

function resolveCursorLine(cursor: unknown, doc: Y.Doc, ytext: Y.Text): number | null {
  const parsed = PeerCursor.safeParse(cursor);
  if (!parsed.success) return null;
  const { head } = parsed.data;
  if (
    head.item == null &&
    head.type == null &&
    (head.tname == null || !doc.share.has(head.tname))
  ) {
    return null;
  }
  try {
    const relative = Y.createRelativePositionFromJSON(head);
    const absolute = Y.createAbsolutePositionFromRelativePosition(relative, doc);
    if (!absolute || absolute.type !== ytext) return null;
    return offsetToLine(ytext.toJSON(), absolute.index);
  } catch {
    return null;
  }
}

export function resolvePeerLocation(
  peer: PeerLocationInput,
  doc: Y.Doc,
  files: readonly DocFile[],
): PeerLocation | null {
  if (!peer.fileId) return null;
  const file = files.find((f) => f.id === peer.fileId);
  if (!file) return null;
  if (file.kind !== "text") {
    return { fileId: file.id, path: file.path, line: null };
  }
  return {
    fileId: file.id,
    path: file.path,
    line: resolveCursorLine(peer.cursor, doc, file.text),
  };
}

function locationRank(location: PeerLocation | null): number {
  if (!location) return 0;
  return location.line !== null ? 2 : 1;
}

export function selectPeers<T extends PeerCandidate>(
  peers: readonly T[],
  myUserId: string,
  doc: Y.Doc | null,
  files: readonly DocFile[],
): ResolvedPeer<T>[] {
  const byUser = new Map<string, ResolvedPeer<T>>();
  for (const peer of peers) {
    if (peer.user.id === myUserId) continue;
    const location = doc ? resolvePeerLocation(peer, doc, files) : null;
    const existing = byUser.get(peer.user.id);
    if (!existing) {
      byUser.set(peer.user.id, { peer, compiling: peer.compiling, location });
      continue;
    }
    const compiling = existing.compiling || peer.compiling;
    if (locationRank(location) > locationRank(existing.location)) {
      byUser.set(peer.user.id, { peer, compiling, location });
    } else if (compiling !== existing.compiling) {
      byUser.set(peer.user.id, { ...existing, compiling });
    }
  }
  return [...byUser.values()];
}
