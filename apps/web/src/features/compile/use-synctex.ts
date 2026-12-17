import type { SharedBuild } from "@backslash/shared";
import { useRef } from "react";
import type { PdfPoint } from "@/features/compile/pdf-viewer";
import {
  parseSynctex,
  pdfSpotFor,
  sourceAt,
  type PdfSpot,
  type SourceLocation,
  type Synctex,
} from "@/features/compile/synctex";
import { fetchSynctex } from "@/lib/api";

type Loaded = { key: string; synctex: Promise<Synctex | null> };

export function useSynctex(projectId: string, pdf: SharedBuild | null) {
  const loaded = useRef<Loaded | null>(null);

  function load() {
    if (!pdf?.pdfHash) return Promise.resolve(null);
    const key = `${projectId}/${pdf.pdfHash}/${pdf.seq}`;
    if (loaded.current?.key === key) return loaded.current.synctex;
    const entry: Loaded = {
      key,
      synctex: fetchSynctex(projectId, pdf.pdfHash).then(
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

  return {
    available: !!pdf?.pdfHash,
    async sourceAt(
      { page, x, y }: PdfPoint,
      isProjectFile: (path: string) => boolean,
    ): Promise<SourceLocation | null> {
      const synctex = await load();
      return synctex && sourceAt(synctex, page, x, y, isProjectFile);
    },
    async spotFor(file: string, line: number): Promise<PdfSpot | null> {
      const synctex = await load();
      return synctex && pdfSpotFor(synctex, file, line);
    },
  };
}
