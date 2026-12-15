import { useRef } from "react";
import type { PdfPoint } from "@/features/compile/pdf-viewer";
import {
  parseSynctex,
  sourceAt,
  type SourceLocation,
  type Synctex,
} from "@/features/compile/synctex";
import { fetchSynctex } from "@/lib/api";

type Loaded = { pdfHash: string; synctex: Promise<Synctex | null> };

export function useSourceLookup(projectId: string, pdfHash: string | null) {
  const loaded = useRef<Loaded | null>(null);

  function load(hash: string) {
    if (loaded.current?.pdfHash === hash) return loaded.current.synctex;
    const entry: Loaded = {
      pdfHash: hash,
      synctex: fetchSynctex(projectId, hash).then(
        (text) => (text === null ? null : parseSynctex(text)),
        () => {
          if (loaded.current === entry) loaded.current = null;
          return null;
        },
      ),
    };
    loaded.current = entry;
    return entry.synctex;
  }

  return async ({ page, x, y }: PdfPoint): Promise<SourceLocation | null> => {
    if (!pdfHash) return null;
    const synctex = await load(pdfHash);
    return synctex && sourceAt(synctex, page, x, y);
  };
}
