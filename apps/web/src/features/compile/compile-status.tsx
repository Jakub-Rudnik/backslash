import type { SharedBuild } from "@backslash/shared";
import { Alert02Icon, CheckmarkCircle02Icon, Loading03Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "cn";
import { Avatar } from "@/components/avatar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Peer } from "@/features/editor/use-collab";
import type { CollabUser } from "@/lib/user";

type CompileStatusProps = {
  /** names of whoever is compiling right now (including "You") */
  compiling: string[];
  build: SharedBuild | null;
  error: Error | null;
  me: CollabUser;
  peers: Peer[];
};

const DAY_MS = 86_400_000;
const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const dayWithYear = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
});
const relativeDay = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

function startOfDay(at: number): number {
  return new Date(at).setHours(0, 0, 0, 0);
}

/** "Today", "Yesterday", "2 Dec", "14 Nov 2025" (in the user's locale) */
function formatDay(at: number): string {
  const now = Date.now();
  const daysAgo = Math.round((startOfDay(now) - startOfDay(at)) / DAY_MS);
  if (daysAgo === 0 || daysAgo === 1) {
    const word = relativeDay.format(-daysAgo, "day");
    return word.charAt(0).toUpperCase() + word.slice(1);
  }
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return (sameYear ? day : dayWithYear).format(at);
}

export function CompileStatus({ compiling, build, error, me, peers }: CompileStatusProps) {
  if (compiling.length > 0) {
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
        <HugeiconsIcon icon={Loading03Icon} className="size-4 shrink-0 animate-spin" />
        <span className="truncate">
          {compiling.join(", ")} {compiling.length === 1 && compiling[0] === "You" ? "are" : "is"}{" "}
          compiling…
        </span>
      </span>
    );
  }

  if (error) {
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-destructive">
        <HugeiconsIcon icon={Alert02Icon} className="size-4 shrink-0" />
        <span className="truncate">{error.message}</span>
      </span>
    );
  }

  if (!build) return null;

  const failed = build.status === "error";
  const mine = build.by === me.name;
  const color = mine ? me.color : peers.find((p) => p.user.name === build.by)?.user.color;
  const label = `${failed ? "Failed" : "Compiled"} by ${mine ? "you" : build.by} · ${dayWithYear.format(build.at)}, ${time.format(build.at)}`;
  return (
    <Tooltip>
      <TooltipTrigger
        aria-label={label}
        render={
          <span className="flex min-w-0 items-center gap-1.5 rounded-full border py-0.5 pr-1.5 pl-0.5 text-xs text-muted-foreground" />
        }
      >
        <Avatar name={build.by} color={color} className="size-5 text-[9px]" />
        <span className="truncate tabular-nums">
          {formatDay(build.at)}
          <span className="hidden @md:inline">, {time.format(build.at)}</span>
        </span>
        <HugeiconsIcon
          icon={failed ? Alert02Icon : CheckmarkCircle02Icon}
          className={cn("size-4 shrink-0", failed ? "text-destructive" : "text-emerald-500")}
        />
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}
