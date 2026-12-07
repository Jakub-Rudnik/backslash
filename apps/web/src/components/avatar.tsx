import { cn } from "cn";
import type { ComponentProps } from "react";
import { initials } from "@/lib/user";

interface AvatarProps extends ComponentProps<"span"> {
  name: string;
  /** presence color; without one the avatar is neutral */
  color: string | undefined;
}

export function Avatar({ name, color, className, style, ...props }: AvatarProps) {
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full font-semibold",
        color ? "text-black" : "bg-muted text-foreground",
        className,
      )}
      style={{ backgroundColor: color, ...style }}
      {...props}
    >
      {initials(name)}
    </span>
  );
}
