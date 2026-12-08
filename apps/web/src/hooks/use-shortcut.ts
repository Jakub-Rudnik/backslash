import { useEffect, useEffectEvent } from "react";

export const mod = (e: KeyboardEvent) => e.ctrlKey || e.metaKey;

export function useShortcut(
  matches: (e: KeyboardEvent) => boolean,
  run: (e: KeyboardEvent) => void,
) {
  const onMatch = useEffectEvent((e: KeyboardEvent) => {
    if (!matches(e)) return;
    e.preventDefault();
    e.stopPropagation();
    run(e);
  });

  useEffect(() => {
    window.addEventListener("keydown", onMatch, { capture: true });
    return () => window.removeEventListener("keydown", onMatch, { capture: true });
  }, []);
}
