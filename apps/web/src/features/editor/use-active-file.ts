import type { DocFile } from "@backslash/shared/doc";
import { useEffect, useState } from "react";

function readHash() {
  return window.location.hash.slice(1) || null;
}

export function useActiveFile(files: DocFile[], mainId: string | null) {
  const [requested, setRequested] = useState(readHash);
  const active =
    files.find((f) => f.id === requested) ?? files.find((f) => f.id === mainId) ?? null;
  const activeId = active?.id ?? null;

  useEffect(() => {
    if (activeId && readHash() !== activeId) {
      window.history.replaceState(null, "", `#${activeId}`);
    }
  }, [activeId]);

  return { active, open: setRequested };
}
