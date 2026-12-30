import type { PdfRect, PdfSpot } from "@backslash/shared/synctex";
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
  RenderingCancelledException,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
  type PageViewport,
  type RenderTask,
} from "pdfjs-dist";
import { openPdf } from "@/features/compile/open-pdf";

const RENDER_MARGIN = "100% 0px";
const HIGHLIGHT_PADDING = 1;

type PageSize = { width: number; height: number; viewport: PageViewport; top: number };

type LoadedPdf = {
  url: string;
  task: PDFDocumentLoadingTask;
  pdf: PDFDocumentProxy;
  sizes: PageSize[];
};

type Anchor = { page: number; offset: number };

type Box = { left: number; top: number; width: number; height: number };

export type PdfPoint = { page: number; x: number; y: number };

export type PdfHighlight = PdfSpot & { key: number };

type PdfViewerProps = {
  url: string | null;
  zoom?: number;
  className?: string;
  highlight?: PdfHighlight | null;
  onDoubleClickPoint?: (point: PdfPoint) => void;
};

export function PdfViewer({
  url,
  zoom = 1,
  className,
  highlight = null,
  onDoubleClickPoint,
}: PdfViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef<(HTMLDivElement | null)[]>([]);
  const anchor = useRef<Anchor | null>(null);
  const pendingHighlight = useRef<PdfHighlight | null>(null);
  const [loaded, setLoaded] = useState<LoadedPdf | null>(null);
  const revealHighlight = () => {
    const container = containerRef.current;
    const pending = pendingHighlight.current;
    const page = pending && pageRefs.current[pending.page - 1];
    const size = pending && loaded?.sizes[pending.page - 1];
    if (!container || !pending || !page || !size || container.clientHeight === 0) return;
    pendingHighlight.current = null;
    scrollIntoView(container, page, pageBox(size, page.clientWidth, pending.rects));
  };
  const keepPlace = () => {
    if (containerRef.current && anchor.current) {
      restoreAnchor(containerRef.current, mountedPages(pageRefs), anchor.current);
    }
    revealHighlight();
  };
  const recordPlace = (container: HTMLElement) => {
    if (container.clientHeight > 0) anchor.current = readAnchor(container, mountedPages(pageRefs));
  };
  const width = useStableLayout(containerRef, keepPlace, recordPlace);
  const pageWidth = Math.floor(width * zoom);
  const [error, setError] = useState<string | null>(null);
  const shownTask = useRef<PDFDocumentLoadingTask | null>(null);

  useLayoutEffect(() => {
    shownTask.current = loaded?.task ?? null;
  }, [loaded]);

  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    let task: PDFDocumentLoadingTask | null = null;
    const controller = new AbortController();
    const discard = () => {
      cancelled = true;
      if (task && shownTask.current === task) return;
      controller.abort();
      void task?.destroy();
    };
    const fail = (err: unknown) => {
      if (cancelled) return;
      discard();
      setError(err instanceof Error ? err.message : String(err));
    };
    async function load(url: string) {
      const opened = await openPdf(url, controller, fail);
      if (cancelled) return opened.destroy();
      task = opened;
      const pdf = await opened.promise;
      const sizes = await pageSizes(pdf);
      if (cancelled) return;
      setError(null);
      setLoaded({ url, task: opened, pdf, sizes });
    }
    load(url).catch(fail);
    return discard;
  }, [url]);

  useEffect(() => {
    return () => {
      void loaded?.task.destroy();
    };
  }, [loaded]);

  const keepPlaceOnLayout = useEffectEvent(keepPlace);
  useLayoutEffect(() => keepPlaceOnLayout(), [loaded, pageWidth]);

  const revealOnChange = useEffectEvent(revealHighlight);
  useLayoutEffect(() => {
    pendingHighlight.current = highlight;
    revealOnChange();
  }, [highlight]);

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
            highlight={highlight?.page === i + 1 ? highlight : null}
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

function pageBox(size: PageSize, width: number, rects: PdfRect[]) {
  const scale = width / size.width;
  return rects.map((rect) => {
    const [x1, y1] = size.viewport.convertToViewportPoint(rect.left, size.top - rect.bottom);
    const [x2, y2] = size.viewport.convertToViewportPoint(rect.right, size.top - rect.top);
    const left = Math.min(x1, x2) * scale - HIGHLIGHT_PADDING;
    const top = Math.min(y1, y2) * scale - HIGHLIGHT_PADDING;
    const right = Math.max(x1, x2) * scale + HIGHLIGHT_PADDING;
    const bottom = Math.max(y1, y2) * scale + HIGHLIGHT_PADDING;
    return { left, top, width: right - left, height: bottom - top };
  });
}

function scrollIntoView(container: HTMLElement, page: HTMLElement, boxes: Box[]) {
  if (boxes.length === 0) return;
  const view = container.getBoundingClientRect();
  const pageRect = page.getBoundingClientRect();
  const top = pageRect.top + Math.min(...boxes.map((b) => b.top));
  const bottom = pageRect.top + Math.max(...boxes.map((b) => b.top + b.height));
  const left = pageRect.left + Math.min(...boxes.map((b) => b.left));
  const right = pageRect.left + Math.max(...boxes.map((b) => b.left + b.width));
  if (top < view.top || bottom > view.bottom) {
    container.scrollTop += (top + bottom) / 2 - (view.top + view.bottom) / 2;
  }
  if (left < view.left || right > view.right) {
    container.scrollLeft += (left + right) / 2 - (view.left + view.right) / 2;
  }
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
  highlight: PdfHighlight | null;
  onDoubleClickPoint?: (point: PdfPoint) => void;
};

function PdfPage({
  ref,
  root,
  pdf,
  pageNumber,
  size,
  width,
  highlight,
  onDoubleClickPoint,
}: PdfPageProps) {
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
      className="relative mx-auto mb-4 bg-white shadow-md select-none"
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
      {highlight &&
        pageBox(size, width, highlight.rects).map((box, i) => (
          <div
            key={`${highlight.key}-${i}`}
            style={box}
            className="pointer-events-none absolute rounded-sm bg-yellow-400/40 fill-mode-forwards animate-out fade-out-0 delay-1000 duration-500"
          />
        ))}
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
