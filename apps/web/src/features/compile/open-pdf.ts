import {
  getDocument,
  GlobalWorkerOptions,
  PDFDataRangeTransport,
  PDFWorker,
  type PDFDocumentLoadingTask,
} from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerUrl;

const MIN_PROGRESSIVE_SIZE = 512 * 1024;

let sharedWorker: PDFWorker | null = null;

export function resetPdfWorker() {
  sharedWorker = null;
}

class PdfDownload extends PDFDataRangeTransport {
  readonly #url: string;
  readonly #controller: AbortController;

  constructor(url: string, length: number, controller: AbortController) {
    super(length, null);
    this.#url = url;
    this.#controller = controller;
  }

  async stream(body: ReadableStream<Uint8Array>) {
    const reader = body.getReader();
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      this.onDataProgressiveRead(chunk.value);
    }
    this.onDataProgressiveDone();
  }

  override requestDataRange(begin: number, end: number) {
    void fetch(this.#url, {
      cache: "no-store",
      headers: { Range: `bytes=${begin}-${end - 1}` },
      signal: this.#controller.signal,
    })
      .then(async (res) => {
        if (res.status === 206) this.onDataRange(begin, new Uint8Array(await res.arrayBuffer()));
      })
      .catch(() => {});
  }

  override abort() {
    this.#controller.abort();
  }
}

export async function openPdf(
  url: string,
  controller: AbortController,
  onError: (err: unknown) => void,
): Promise<PDFDocumentLoadingTask> {
  sharedWorker ??= new PDFWorker();
  const worker = sharedWorker;
  const res = await fetch(url, { signal: controller.signal });
  if (!res.ok || !res.body) throw new Error(`Couldn't load the PDF (${res.status})`);
  const length = Number(res.headers.get("Content-Length"));
  if (res.headers.has("Content-Encoding") || length < MIN_PROGRESSIVE_SIZE) {
    return getDocument({ data: await res.arrayBuffer(), worker });
  }
  const range = new PdfDownload(url, length, controller);
  range.stream(res.body).catch(onError);
  return getDocument({ range, worker });
}
