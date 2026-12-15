import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react";
import {
  GlobalWorkerOptions,
  getDocument,
  RenderingCancelledException,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
  type PageViewport,
  type RenderTask,
} from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerUrl;

const RENDER_MARGIN = "100% 0px";

type PageSize = { width: number; height: number; viewport: PageViewport; top: number };

type LoadedPdf = {
  url: string;
  task: PDFDocumentLoadingTask;
  pdf: PDFDocumentProxy;
  sizes: PageSize[];
};

type Anchor = { page: number; offset: number };

export type PdfPoint = { page: number; x: number; y: number };

type PdfViewerProps = {
  url: string | null;
  zoom?: number;
  className?: string;
  onDoubleClickPoint?: (point: PdfPoint) => void;
};

export function PdfViewer({ url, zoom = 1, className, onDoubleClickPoint }: PdfViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef<(HTMLDivElement | null)[]>([]);
  const anchor = useRef<Anchor | null>(null);
  const keepPlace = () => {
    if (containerRef.current && anchor.current) {
      restoreAnchor(containerRef.current, mountedPages(pageRefs), anchor.current);
    }
  };
  const recordPlace = (container: HTMLElement) => {
    if (container.clientHeight > 0) anchor.current = readAnchor(container, mountedPages(pageRefs));
  };
  const width = useStableLayout(containerRef, keepPlace, recordPlace);
  const pageWidth = Math.floor(width * zoom);
  const [loaded, setLoaded] = useState<LoadedPdf | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shownTask = useRef<PDFDocumentLoadingTask | null>(null);

  useLayoutEffect(() => {
    shownTask.current = loaded?.task ?? null;
  }, [loaded]);

  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    const task = getDocument({ url });
    task.promise
      .then(async (pdf) => {
        const sizes = await pageSizes(pdf);
        if (cancelled) return;
        setError(null);
        setLoaded({ url, task, pdf, sizes });
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
      if (shownTask.current !== task) void task.destroy();
    };
  }, [url]);

  useEffect(() => {
    return () => {
      void loaded?.task.destroy();
    };
  }, [loaded]);

  const keepPlaceOnLayout = useEffectEvent(keepPlace);
  useLayoutEffect(() => keepPlaceOnLayout(), [loaded, pageWidth]);

  const sizes = loaded?.sizes ?? [];

  return (
    <div ref={containerRef} className={className} onScroll={(e) => recordPlace(e.currentTarget)}>
      {error && <p className="p-4 text-sm text-destructive">{error}</p>}
      {loaded &&
        pageWidth > 0 &&
        sizes.map((size, i) => (
          <PdfPage
            key={i}
            ref={(el) => {
              pageRefs.current[i] = el;
            }}
            root={containerRef}
            pdf={loaded.pdf}
            pageNumber={i + 1}
            size={size}
            width={pageWidth}
            onDoubleClickPoint={loaded.url === url ? onDoubleClickPoint : undefined}
          />
        ))}
    </div>
  );
}

function mountedPages(refs: RefObject<(HTMLDivElement | null)[]>) {
  return refs.current.filter((el) => el !== null);
}

async function pageSizes(pdf: PDFDocumentProxy) {
  const pages = await Promise.all(
    Array.from({ length: pdf.numPages }, (_, i) => pdf.getPage(i + 1)),
  );
  return pages.map((page) => {
    const viewport = page.getViewport({ scale: 1 });
    return { width: viewport.width, height: viewport.height, viewport, top: page.view[3] };
  });
}

function readAnchor(container: HTMLElement, pages: HTMLElement[]): Anchor | null {
  const top = container.getBoundingClientRect().top;
  for (const [page, el] of pages.entries()) {
    const rect = el.getBoundingClientRect();
    if (rect.bottom > top) return { page, offset: (top - rect.top) / rect.height };
  }
  return null;
}

function restoreAnchor(container: HTMLElement, pages: HTMLElement[], anchor: Anchor) {
  const el = pages[Math.min(anchor.page, pages.length - 1)];
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const top = container.getBoundingClientRect().top;
  container.scrollTop += rect.top - top + anchor.offset * rect.height;
}

type PdfPageProps = {
  ref: Ref<HTMLDivElement>;
  root: RefObject<HTMLElement | null>;
  pdf: PDFDocumentProxy;
  pageNumber: number;
  size: PageSize;
  width: number;
  onDoubleClickPoint?: (point: PdfPoint) => void;
};

function PdfPage({ ref, root, pdf, pageNumber, size, width, onDoubleClickPoint }: PdfPageProps) {
  const canvasHolder = useRef<HTMLDivElement>(null);
  const nearViewport = useNearViewport(canvasHolder, root);

  useEffect(() => {
    const holder = canvasHolder.current;
    if (!holder) return;
    if (!nearViewport) {
      holder.replaceChildren();
      void pdf.getPage(pageNumber).then((page) => page.cleanup());
      return;
    }

    let cancelled = false;
    let task: RenderTask | null = null;

    async function render(holder: HTMLDivElement) {
      const page = await pdf.getPage(pageNumber);
      if (cancelled) return;
      const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
      const ratio = window.devicePixelRatio || 1;
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      canvas.className = "block size-full";
      task = page.render({
        canvas,
        viewport,
        transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined,
      });
      await task.promise;
      if (!cancelled) holder.replaceChildren(canvas);
    }

    render(holder).catch((err: unknown) => {
      if (!cancelled && !(err instanceof RenderingCancelledException)) console.error(err);
    });

    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, pageNumber, width, nearViewport]);

  return (
    <div
      ref={ref}
      style={{ width, height: Math.floor((width * size.height) / size.width) }}
      className="mx-auto mb-4 bg-white shadow-md select-none"
      onDoubleClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const [x, y] = size.viewport.convertToPdfPoint(
          ((e.clientX - rect.left) * size.width) / rect.width,
          ((e.clientY - rect.top) * size.height) / rect.height,
        );
        onDoubleClickPoint?.({ page: pageNumber, x, y: size.top - y });
      }}
    >
      <div ref={canvasHolder} className="size-full" />
    </div>
  );
}

function useNearViewport(ref: RefObject<HTMLElement | null>, root: RefObject<HTMLElement | null>) {
  const [near, setNear] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1);
        if (entry) setNear(entry.isIntersecting);
      },
      {
        root: root.current,
        rootMargin: RENDER_MARGIN,
      },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, root]);

  return near;
}

function useStableLayout(
  ref: RefObject<HTMLElement | null>,
  onShown: () => void,
  onMoved: (el: HTMLElement) => void,
) {
  const [width, setWidth] = useState(0);
  const shown = useEffectEvent(onShown);
  const moved = useEffectEvent(onMoved);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let top: number | null = null;
    const observer = new ResizeObserver(([entry]) => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) {
        top = null;
        return;
      }
      setWidth(Math.floor(entry.contentRect.width));
      if (top === null) shown();
      else if (rect.top !== top) {
        el.scrollTop += rect.top - top;
        moved(el);
      }
      top = rect.top;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  return width;
}
