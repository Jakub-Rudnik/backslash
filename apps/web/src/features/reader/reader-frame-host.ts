import {
  FrameMessage,
  THEME_VARIABLES,
  type BlobRequest,
  type HostMessage,
  type ReaderRender,
  type ReaderTheme,
  type RenderMessage,
} from "@/features/reader/reader-messages";

export interface ReaderFrameHost {
  render: (render: ReaderRender) => void;
  print: (title: string) => Promise<void>;
  ready: Promise<void>;
  dispose: () => void;
}

interface HostOptions {
  fetchBlob: (request: BlobRequest) => Promise<Blob>;
  onOpenFile?: (fileId: string) => void;
}

export function readTheme(element: Element, dark: boolean): ReaderTheme {
  const style = getComputedStyle(element);
  const variables: Record<string, string> = {};
  for (const name of THEME_VARIABLES) {
    const value = style.getPropertyValue(name).trim();
    if (value) variables[name] = value;
  }
  return { dark, variables };
}

function forwardKey(message: Extract<FrameMessage, { type: "key" }>) {
  document.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: message.key,
      code: message.code,
      ctrlKey: message.ctrlKey,
      metaKey: message.metaKey,
      altKey: message.altKey,
      shiftKey: message.shiftKey,
      bubbles: true,
      cancelable: true,
    }),
  );
}

export function hostReaderFrame(frame: HTMLIFrameElement, options: HostOptions): ReaderFrameHost {
  let latest: RenderMessage | null = null;
  let isReady = false;
  let delivered = new Set<string>();
  let onPrinted: (() => void) | null = null;
  let markReady = () => {};
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });

  const send = (message: HostMessage) => frame.contentWindow?.postMessage(message, "*");

  const deliver = (requests: BlobRequest[]) => {
    const needed = new Set(requests.map((r) => r.key));
    delivered = new Set([...delivered].filter((key) => needed.has(key)));
    for (const request of requests) {
      if (delivered.has(request.key)) continue;
      delivered.add(request.key);
      options.fetchBlob(request).then(
        (blob) => send({ type: "blob", key: request.key, blob }),
        () => send({ type: "blob", key: request.key, blob: null }),
      );
    }
  };

  const onMessage = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow) return;
    const parsed = FrameMessage.safeParse(event.data);
    if (!parsed.success) return;
    const message = parsed.data;
    switch (message.type) {
      case "ready":
        isReady = true;
        delivered = new Set();
        if (latest) send(latest);
        markReady();
        break;
      case "need":
        deliver(message.blobs);
        break;
      case "open-file":
        options.onOpenFile?.(message.fileId);
        break;
      case "key":
        forwardKey(message);
        break;
      case "printed":
        onPrinted?.();
        break;
    }
  };
  window.addEventListener("message", onMessage);

  return {
    ready,
    render(render) {
      latest = { type: "render", appOrigin: window.location.origin, ...render };
      if (isReady) send(latest);
    },
    print(title) {
      return new Promise((resolve) => {
        onPrinted = resolve;
        send({ type: "print", title });
      });
    },
    dispose() {
      window.removeEventListener("message", onMessage);
      onPrinted?.();
    },
  };
}
