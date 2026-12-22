import type { DocFile } from "@backslash/shared/doc";
import { WebSocketStatus } from "@hocuspocus/provider";
import { cn } from "cn";
import type * as Y from "yjs";
import { Avatar } from "@/components/avatar";
import {
  resolvePeerLocation,
  selectPeers,
  type PeerLocation,
} from "@/features/editor/peer-location";
import type { Peer } from "@/features/editor/use-collab";
import type { CollabUser } from "@/lib/user";

interface CollabStatusProps {
  status: WebSocketStatus;
  me: CollabUser;
  peers: Peer[];
  doc: Y.Doc | null;
  files: readonly DocFile[];
  onJump: (location: PeerLocation) => void;
}

const MAX_AVATARS = 5;

function peerTitle(name: string, compiling: boolean, location: PeerLocation | null) {
  const base = compiling ? `${name} (compiling…)` : name;
  if (!location) return base;
  const target = location.line !== null ? `${location.path}:${location.line}` : location.path;
  return `${base} — ${target} (click to jump)`;
}

export function CollabStatus({ status, me, peers: all, doc, files, onJump }: CollabStatusProps) {
  const peers = selectPeers(all, me.id, doc, files);
  const label =
    status === WebSocketStatus.Connected
      ? "Connected"
      : status === WebSocketStatus.Connecting
        ? "Connecting…"
        : "Offline, changes will sync on reconnect";

  return (
    <div className="flex items-center gap-2">
      <div className="flex items-center -space-x-1.5">
        {peers.slice(0, MAX_AVATARS).map(({ peer, compiling, location }) => {
          const title = peerTitle(peer.user.name, compiling, location);
          const avatarClass = cn(
            "size-7 border-2 border-background text-[11px]",
            compiling && "animate-pulse",
          );
          if (!location) {
            return (
              <Avatar
                key={peer.user.id}
                name={peer.user.name}
                color={peer.user.color}
                title={title}
                className={avatarClass}
              />
            );
          }
          return (
            <button
              key={peer.user.id}
              type="button"
              title={title}
              aria-label={title}
              onClick={() => {
                const current = doc ? resolvePeerLocation(peer, doc, files) : null;
                if (current) onJump(current);
              }}
              className="relative cursor-pointer rounded-full outline-none transition-transform hover:z-10 hover:scale-110 hover:ring-2 hover:ring-ring/60 focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background active:scale-95"
            >
              <Avatar
                aria-hidden
                name={peer.user.name}
                color={peer.user.color}
                className={avatarClass}
              />
            </button>
          );
        })}
        {peers.length > MAX_AVATARS && (
          <span
            title={peers
              .slice(MAX_AVATARS)
              .map((p) => p.peer.user.name)
              .join(", ")}
            className="flex size-7 items-center justify-center rounded-full border-2 border-background bg-muted text-[11px] font-semibold"
          >
            +{peers.length - MAX_AVATARS}
          </span>
        )}
      </div>
      <span
        role="status"
        title={label}
        aria-label={label}
        className={cn(
          "size-2.5 rounded-full",
          status === WebSocketStatus.Connected && "bg-emerald-500",
          status === WebSocketStatus.Connecting && "animate-pulse bg-amber-500",
          status === WebSocketStatus.Disconnected && "bg-destructive",
        )}
      />
    </div>
  );
}
