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
const RANGE_RETRY_DELAYS_MS = [500, 2000];

let sharedWorker: PDFWorker | null = null;

function pdfWorker() {
  if (sharedWorker) return sharedWorker;
  const worker = new PDFWorker();
  sharedWorker = worker;
  worker.promise.catch(() => {
    if (sharedWorker === worker) sharedWorker = null;
  });
  return worker;
}

class PdfDownload extends PDFDataRangeTransport {
  readonly #url: string;
  readonly #controller: AbortController;
  readonly #onError: (err: unknown) => void;
  #streamError: unknown = null;
  #rangeFailed = false;

  constructor(
    url: string,
    length: number,
    controller: AbortController,
    onError: (err: unknown) => void,
  ) {
    super(length, null);
    this.#url = url;
    this.#controller = controller;
    this.#onError = onError;
  }

  async stream(body: ReadableStream<Uint8Array>) {
    try {
      const reader = body.getReader();
      let received = 0;
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        received += chunk.value.byteLength;
        this.onDataProgressiveRead(chunk.value);
      }
      if (received < this.length) throw new Error("The PDF download ended early");
      this.onDataProgressiveDone();
    } catch (err) {
      this.#streamError = err;
      this.#reportMissingData();
    }
  }

  override requestDataRange(begin: number, end: number) {
    void this.#fetchRangeWithRetries(begin, end).catch(() => {
      this.#rangeFailed = true;
      this.#reportMissingData();
    });
  }

  override abort() {
    this.#controller.abort();
  }

  async #fetchRangeWithRetries(begin: number, end: number) {
    for (const delay of RANGE_RETRY_DELAYS_MS) {
      try {
        return await this.#fetchRange(begin, end);
      } catch {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
    return this.#fetchRange(begin, end);
  }

  async #fetchRange(begin: number, end: number) {
    const res = await fetch(this.#url, {
      cache: "no-store",
      headers: { Range: `bytes=${begin}-${end - 1}` },
      signal: this.#controller.signal,
    });
    if (res.status !== 206) {
      await res.body?.cancel();
      throw new Error(`Range request failed (${res.status})`);
    }
    this.onDataRange(begin, new Uint8Array(await res.arrayBuffer()));
  }

  #reportMissingData() {
    if (this.#streamError && this.#rangeFailed && !this.#controller.signal.aborted) {
      this.#onError(this.#streamError);
    }
  }
}

export async function openPdf(
  url: string,
  controller: AbortController,
  onError: (err: unknown) => void,
): Promise<PDFDocumentLoadingTask> {
  const worker = pdfWorker();
  const res = await fetch(url, { signal: controller.signal });
  if (!res.ok || !res.body) throw new Error(`Couldn't load the PDF (${res.status})`);
  const length = Number(res.headers.get("Content-Length"));
  const ranged =
    res.headers.get("Accept-Ranges") === "bytes" && !res.headers.has("Content-Encoding");
  if (!ranged || !(length >= MIN_PROGRESSIVE_SIZE)) {
    return getDocument({ data: await res.arrayBuffer(), worker });
  }
  const range = new PdfDownload(url, length, controller, onError);
  void range.stream(res.body);
  return getDocument({ range, worker });
}
