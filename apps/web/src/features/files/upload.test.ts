import { MAX_BLOB_SIZE } from "@backslash/shared";
import { listFiles, upsertFile } from "@backslash/shared/doc";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import * as Y from "yjs";
import { uploadFiles } from "./upload";

const { uploadBlob, fetchBlob } = vi.hoisted(() => ({
  uploadBlob: vi.fn(),
  fetchBlob: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  uploadBlob,
  fetchBlob,
}));

function makeProject() {
  const doc = new Y.Doc();
  return {
    doc,
    target: {
      upsert: (path: string, content: Parameters<typeof upsertFile>[2]) =>
        upsertFile(doc, path, content),
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("uploadFiles", () => {
  let loadingSpy: ReturnType<typeof vi.spyOn>;
  let successSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let nextToastId = 1;

  beforeEach(() => {
    nextToastId = 1;
    uploadBlob.mockReset();
    fetchBlob.mockReset();
    loadingSpy = vi
      .spyOn(toast, "loading")
      .mockImplementation((_msg, data) => data?.id ?? nextToastId++);
    successSpy = vi
      .spyOn(toast, "success")
      .mockImplementation((_msg, data) => data?.id ?? nextToastId++);
    errorSpy = vi
      .spyOn(toast, "error")
      .mockImplementation((_msg, data) => data?.id ?? nextToastId++);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("uploads text and binary files, preserves order, and updates progress toasts", async () => {
    const first = deferred<{ hash: string; size: number }>();
    const second = deferred<{ hash: string; size: number }>();
    uploadBlob.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const { doc, target } = makeProject();
    const run = uploadFiles("proj-1", target, [
      { path: "img/a.png", data: new Blob([new Uint8Array([1, 2, 3])]) },
      { path: "img/b.png", data: new Blob([new Uint8Array([4, 5, 6])]) },
      { path: "notes.tex", data: new Blob(["\\section{Hi}"]) },
    ]);

    expect(loadingSpy).toHaveBeenCalledWith("Uploading 0/3…");

    second.resolve({ hash: "b".repeat(64), size: 3 });
    await vi.waitFor(() => {
      expect(loadingSpy).toHaveBeenCalledWith("Uploading 2/3…", { id: 1 });
    });

    first.resolve({ hash: "a".repeat(64), size: 3 });
    const result = await run;

    expect(result.failed).toEqual([]);
    expect(result.uploaded.map((f) => f.path)).toEqual(["img/a.png", "img/b.png", "notes.tex"]);
    expect(
      listFiles(doc)
        .map((f) => f.path)
        .sort(),
    ).toEqual(["img/a.png", "img/b.png", "notes.tex"]);
    expect(successSpy).toHaveBeenCalledWith("Uploaded 3 files", { id: 1 });
    expect(errorSpy).not.toHaveBeenCalled();
  });

  test("reports partial failures and full failures without blocking other files", async () => {
    uploadBlob.mockRejectedValueOnce(new Error("Storage limit exceeded"));

    const { target } = makeProject();
    const partial = await uploadFiles("proj-1", target, [
      { path: "img/fail.png", data: new Blob([new Uint8Array([1])]) },
      { path: "ok.tex", data: new Blob(["hello"]) },
    ]);

    expect(partial.uploaded.map((f) => f.path)).toEqual(["ok.tex"]);
    expect(partial.failed).toEqual([{ path: "img/fail.png", error: "Storage limit exceeded" }]);
    expect(successSpy).toHaveBeenCalledWith("Uploaded 1 of 2 files", { id: 1 });
    expect(errorSpy).toHaveBeenCalledWith("img/fail.png: Storage limit exceeded", {});

    const oversized = {
      size: MAX_BLOB_SIZE + 1,
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
    } as Blob;
    uploadBlob.mockRejectedValueOnce(new Error("Upload failed"));

    const allFailed = await uploadFiles("proj-1", target, [
      { path: "img/huge.png", data: oversized },
      { path: "img/broken.png", data: new Blob([new Uint8Array([1])]) },
    ]);

    expect(allFailed.uploaded).toEqual([]);
    expect(allFailed.failed).toHaveLength(2);
    expect(errorSpy).toHaveBeenLastCalledWith(
      "Couldn't upload 2 files",
      expect.objectContaining({
        id: expect.any(Number),
        description: expect.stringContaining("img/huge.png: too large"),
      }),
    );
  });

  test("allows concurrent stateless uploads without a shared busy lock", async () => {
    const first = deferred<{ hash: string; size: number }>();
    const second = deferred<{ hash: string; size: number }>();
    uploadBlob.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const { target } = makeProject();
    const a = uploadFiles("proj-1", target, [
      { path: "img/one.png", data: new Blob([new Uint8Array([1])]) },
    ]);
    const b = uploadFiles("proj-1", target, [
      { path: "img/two.png", data: new Blob([new Uint8Array([2])]) },
    ]);

    expect(loadingSpy).toHaveBeenCalledWith("Uploading img/one.png…");
    expect(loadingSpy).toHaveBeenCalledWith("Uploading img/two.png…");

    second.resolve({ hash: "2".repeat(64), size: 1 });
    first.resolve({ hash: "1".repeat(64), size: 1 });
    const [resA, resB] = await Promise.all([a, b]);

    expect(resA.uploaded.map((f) => f.path)).toEqual(["img/one.png"]);
    expect(resB.uploaded.map((f) => f.path)).toEqual(["img/two.png"]);
    expect(successSpy).toHaveBeenCalledWith("Uploaded img/one.png", { id: 1 });
    expect(successSpy).toHaveBeenCalledWith("Uploaded img/two.png", { id: 2 });
  });

  test("stores uploaded source code and config files as editable text files", async () => {
    const { doc, target } = makeProject();
    const result = await uploadFiles("proj-1", target, [
      { path: "src/app.ts", data: new Blob(["export const x = 1;\n"]) },
      { path: "Makefile", data: new Blob(["all:\n\techo ok\n"]) },
    ]);

    expect(result.failed).toEqual([]);
    expect(uploadBlob).not.toHaveBeenCalled();
    expect(
      listFiles(doc)
        .map((f) => [f.path, f.kind])
        .toSorted(([a], [b]) => a!.localeCompare(b!)),
    ).toEqual([
      ["Makefile", "text"],
      ["src/app.ts", "text"],
    ]);
  });
});
