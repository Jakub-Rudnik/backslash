import type { SharedBuild } from "@backslash/shared";
import { useRef } from "react";
import type { PdfPoint } from "@/features/compile/pdf-viewer";
import {
  parseSynctex,
  sourceAt,
  type SourceLocation,
  type Synctex,
} from "@/features/compile/synctex";
import { fetchSynctex } from "@/lib/api";

type Loaded = { key: string; synctex: Promise<Synctex | null> };

export function useSourceLookup(projectId: string, pdf: SharedBuild | null) {
  const loaded = useRef<Loaded | null>(null);

  function load(pdfHash: string, key: string) {
    if (loaded.current?.key === key) return loaded.current.synctex;
    const entry: Loaded = {
      key,
      synctex: fetchSynctex(projectId, pdfHash).then(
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

  return async (
    { page, x, y }: PdfPoint,
    isProjectFile: (path: string) => boolean,
  ): Promise<SourceLocation | null> => {
    if (!pdf?.pdfHash) return null;
    const synctex = await load(pdf.pdfHash, `${projectId}/${pdf.pdfHash}/${pdf.seq}`);
    return synctex && sourceAt(synctex, page, x, y, isProjectFile);
  };
}
