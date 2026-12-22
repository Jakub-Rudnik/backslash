import { expect, test } from "vite-plus/test";
import * as Y from "yjs";
import {
  createBlobFile,
  createFile,
  createFolder,
  getBuiltInStyle,
  getMainFile,
  getStyleSheet,
  listFiles,
  listFolders,
  type DocFile,
} from "../src/doc.ts";
import {
  applyOps,
  DocOpError,
  DocOpsRequest,
  fileVersion,
  normalizeText,
  type DocOp,
} from "../src/doc-ops.ts";
import { MAX_FILE_SIZE, MAX_PROJECT_SIZE } from "../src/index.ts";

const HASH = "a".repeat(64);

function textOf(doc: Y.Doc, path: string): string | null {
  const file = listFiles(doc).find(
    (f): f is Extract<DocFile, { kind: "text" }> => f.path === path && f.kind === "text",
  );
  return file ? file.text.toJSON() : null;
}

function expectDocOpError(fn: () => unknown, code: DocOpError["code"], messageMatch?: RegExp) {
  try {
    fn();
    expect.unreachable(`Expected DocOpError(${code})`);
  } catch (err) {
    expect(err).toBeInstanceOf(DocOpError);
    if (err instanceof DocOpError) {
      expect(err.code).toBe(code);
      if (messageMatch) expect(err.message).toMatch(messageMatch);
    }
  }
}

test("normalizeText strips leading BOM and normalizes line endings", () => {
  expect(normalizeText("\uFEFFa\r\nb\rc\n")).toBe("a\nb\nc\n");
  expect(normalizeText("a\r\n\r\nb")).toBe("a\n\nb");
  expect(normalizeText("\uFEFF")).toBe("");
  expect(normalizeText("keep\uFEFFmiddle")).toBe("keep\uFEFFmiddle");
  expect(fileVersion("hello")).toMatch(/^[a-f0-9]{12}$/);
  expect(fileVersion("hello")).toBe(fileVersion("hello"));
  expect(fileVersion("hello")).not.toBe(fileVersion("world"));
});

test("editText handles exact-once matching, sequential edits, replace_all, and line-numbered conflicts", () => {
  const doc = new Y.Doc();
  createFile(doc, "main.tex", "alpha\nbeta\nalpha\ngamma\n");
  createBlobFile(doc, "fig.png", HASH, 16);

  expectDocOpError(
    () =>
      applyOps(doc, "latex", [
        { op: "editText", path: "missing.tex", edits: [{ old_string: "a", new_string: "b" }] },
      ]),
    "not_found",
  );

  expectDocOpError(
    () =>
      applyOps(doc, "latex", [
        { op: "editText", path: "fig.png", edits: [{ old_string: "a", new_string: "b" }] },
      ]),
    "not_text",
  );

  expectDocOpError(
    () =>
      applyOps(doc, "latex", [
        { op: "editText", path: "main.tex", edits: [{ old_string: "delta", new_string: "x" }] },
      ]),
    "conflict",
    /not found/i,
  );

  expectDocOpError(
    () =>
      applyOps(doc, "latex", [
        { op: "editText", path: "main.tex", edits: [{ old_string: "alpha", new_string: "ALPHA" }] },
      ]),
    "conflict",
    /old_string matches 2 times at lines 1, 3; add surrounding context or set replace_all: true/,
  );

  const res = applyOps(doc, "latex", [
    {
      op: "editText",
      path: "main.tex",
      edits: [
        { old_string: "\uFEFFalpha", new_string: "ALPHA", replace_all: true },
        { old_string: "beta\r\nALPHA", new_string: "BETA\r\nOMEGA" },
      ],
    },
  ]);

  expect(res).toEqual({
    ok: true,
    versions: { "main.tex": fileVersion("ALPHA\nBETA\nOMEGA\ngamma\n") },
    applied: 1,
  });
  expect(textOf(doc, "main.tex")).toBe("ALPHA\nBETA\nOMEGA\ngamma\n");
});

test("writeText creates, enforces optimistic versioning on overwrite, and protects blobs", () => {
  const doc = new Y.Doc();
  createBlobFile(doc, "logo.png", HASH, 42);

  expectDocOpError(
    () =>
      applyOps(doc, "latex", [
        { op: "writeText", path: "new.tex", content: "hi", expectedVersion: "deadbeef1234" },
      ]),
    "not_found",
  );

  const created = applyOps(doc, "latex", [
    { op: "writeText", path: "main.tex", content: "\uFEFFline 1\r\nline 2\r" },
  ]);
  const v1 = fileVersion("line 1\nline 2\n");
  expect(created).toEqual({ ok: true, versions: { "main.tex": v1 }, applied: 1 });
  expect(textOf(doc, "main.tex")).toBe("line 1\nline 2\n");

  expectDocOpError(
    () => applyOps(doc, "latex", [{ op: "writeText", path: "main.tex", content: "overwrite" }]),
    "conflict",
    new RegExp(
      `File already exists \\(version ${v1}\\); use edit_file or pass expected_version to overwrite`,
    ),
  );

  expectDocOpError(
    () =>
      applyOps(doc, "latex", [
        {
          op: "writeText",
          path: "main.tex",
          content: "overwrite",
          expectedVersion: "000000000000",
        },
      ]),
    "conflict",
    new RegExp(`Version mismatch: expected 000000000000, current is ${v1}; re-read file first`),
  );

  expectDocOpError(
    () => applyOps(doc, "latex", [{ op: "writeText", path: "logo.png", content: "nope" }]),
    "not_text",
  );

  const updated = applyOps(doc, "latex", [
    {
      op: "writeText",
      path: "main.tex",
      content: "line 1\r\nline 2 edited\n",
      expectedVersion: v1,
    },
  ]);
  const v2 = fileVersion("line 1\nline 2 edited\n");
  expect(updated).toEqual({ ok: true, versions: { "main.tex": v2 }, applied: 1 });
  expect(textOf(doc, "main.tex")).toBe("line 1\nline 2 edited\n");
});

test("concurrent Y.Doc typing and MCP editText/writeText preserve both edits", () => {
  const browserDoc = new Y.Doc();
  createFile(browserDoc, "main.tex", "Header\nMiddle\nFooter\n");

  const serverDoc = new Y.Doc();
  Y.applyUpdate(serverDoc, Y.encodeStateAsUpdate(browserDoc));

  const browserText = listFiles(browserDoc)[0];
  expect(browserText?.kind).toBe("text");
  if (browserText?.kind === "text") {
    browserText.text.insert(6, " [human]");
  }

  const origins: unknown[] = [];
  serverDoc.on("update", (_update: Uint8Array, origin: unknown) => {
    origins.push(origin);
  });

  applyOps(serverDoc, "latex", [
    {
      op: "editText",
      path: "main.tex",
      edits: [{ old_string: "Footer", new_string: "Footer [mcp]" }],
    },
  ]);
  expect(origins).toEqual(["mcp"]);

  Y.applyUpdate(browserDoc, Y.encodeStateAsUpdate(serverDoc));
  Y.applyUpdate(serverDoc, Y.encodeStateAsUpdate(browserDoc));
  expect(textOf(browserDoc, "main.tex")).toBe("Header [human]\nMiddle\nFooter [mcp]\n");
  expect(textOf(serverDoc, "main.tex")).toBe("Header [human]\nMiddle\nFooter [mcp]\n");

  const syncedVersion = fileVersion(textOf(serverDoc, "main.tex")!);
  const browserText2 = listFiles(browserDoc)[0];
  if (browserText2?.kind === "text") {
    browserText2.text.insert(0, "% ");
  }

  applyOps(serverDoc, "latex", [
    {
      op: "writeText",
      path: "main.tex",
      content: "Header [human]\nMiddle [rewritten]\nFooter [mcp]\n",
      expectedVersion: syncedVersion,
    },
  ]);

  Y.applyUpdate(browserDoc, Y.encodeStateAsUpdate(serverDoc));
  Y.applyUpdate(serverDoc, Y.encodeStateAsUpdate(browserDoc));
  expect(textOf(browserDoc, "main.tex")).toBe(
    "% Header [human]\nMiddle [rewritten]\nFooter [mcp]\n",
  );
  expect(textOf(serverDoc, "main.tex")).toBe(
    "% Header [human]\nMiddle [rewritten]\nFooter [mcp]\n",
  );
});

test("atomicity rolls back all earlier ops when a later op fails", () => {
  const doc = new Y.Doc();
  createFile(doc, "a.tex", "original");
  let updateCount = 0;
  doc.on("update", () => {
    updateCount++;
  });

  const batch: DocOp[] = [
    { op: "editText", path: "a.tex", edits: [{ old_string: "original", new_string: "mutated" }] },
    { op: "writeText", path: "b.tex", content: "new file" },
    { op: "deleteFile", path: "does-not-exist.tex" },
  ];

  expectDocOpError(() => applyOps(doc, "latex", batch), "not_found");
  expect(updateCount).toBe(0);
  expect(textOf(doc, "a.tex")).toBe("original");
  expect(textOf(doc, "b.tex")).toBeNull();
});

test("growth-only size limits allow shrinking oversized files and projects, reject growing them", () => {
  const doc = new Y.Doc();
  createFile(doc, "huge.tex", `${"x".repeat(MAX_FILE_SIZE + 500)}END`);

  expectDocOpError(
    () =>
      applyOps(doc, "latex", [
        { op: "editText", path: "huge.tex", edits: [{ old_string: "END", new_string: "LONGER" }] },
      ]),
    "too_large",
  );
  expect(textOf(doc, "huge.tex")?.length).toBe(MAX_FILE_SIZE + 503);

  const shrunk = applyOps(doc, "latex", [
    {
      op: "editText",
      path: "huge.tex",
      edits: [{ old_string: `${"x".repeat(100)}END`, new_string: "END" }],
    },
  ]);
  expect(shrunk.ok).toBe(true);
  expect(textOf(doc, "huge.tex")?.length).toBe(MAX_FILE_SIZE + 403);

  expectDocOpError(
    () =>
      applyOps(doc, "latex", [
        { op: "writeText", path: "too-big.tex", content: "a".repeat(MAX_FILE_SIZE + 1) },
      ]),
    "too_large",
  );

  const bigProject = new Y.Doc();
  const chunk = Math.ceil((MAX_PROJECT_SIZE + 1000) / 6);
  for (let i = 0; i < 6; i++) {
    createFile(bigProject, `f${i}.tex`, `${"z".repeat(chunk)}TAIL`);
  }

  expectDocOpError(
    () => applyOps(bigProject, "latex", [{ op: "writeText", path: "extra.tex", content: "tiny" }]),
    "too_large",
  );

  const reduced = applyOps(bigProject, "latex", [
    {
      op: "editText",
      path: "f0.tex",
      edits: [{ old_string: `${"z".repeat(200)}TAIL`, new_string: "TAIL" }],
    },
  ]);
  expect(reduced.ok).toBe(true);
  expect(textOf(bigProject, "f0.tex")?.length).toBe(chunk + 4 - 200);
});

test("movePath handles files, folders, empty folders, and path conflicts", () => {
  const doc = new Y.Doc();
  createFile(doc, "ch/a.tex", "chapter a");
  createFile(doc, "ch/sub/b.tex", "chapter b");
  createBlobFile(doc, "ch/fig.png", HASH, 10);
  createFolder(doc, "empty/nested");
  createFile(doc, "taken.tex", "taken");

  const movedFile = applyOps(doc, "latex", [
    { op: "movePath", from: "ch/a.tex", to: "ch/intro.tex" },
  ]);
  expect(movedFile.versions).toEqual({ "ch/intro.tex": fileVersion("chapter a") });
  expect(textOf(doc, "ch/intro.tex")).toBe("chapter a");
  expect(textOf(doc, "ch/a.tex")).toBeNull();

  const movedFolder = applyOps(doc, "latex", [{ op: "movePath", from: "ch", to: "sections" }]);
  expect(movedFolder.versions).toEqual({
    "sections/intro.tex": fileVersion("chapter a"),
    "sections/sub/b.tex": fileVersion("chapter b"),
  });
  expect(
    listFiles(doc)
      .map((f) => f.path)
      .toSorted(),
  ).toEqual(["sections/fig.png", "sections/intro.tex", "sections/sub/b.tex", "taken.tex"]);

  applyOps(doc, "latex", [{ op: "movePath", from: "empty", to: "archive" }]);
  expect(listFolders(doc)).toContain("archive/nested");

  expectDocOpError(
    () => applyOps(doc, "latex", [{ op: "movePath", from: "nope", to: "dest" }]),
    "not_found",
  );
  expectDocOpError(
    () => applyOps(doc, "latex", [{ op: "movePath", from: "sections/intro.tex", to: "taken.tex" }]),
    "conflict",
  );
  expectDocOpError(
    () => applyOps(doc, "latex", [{ op: "movePath", from: "sections", to: "sections/deeper" }]),
    "invalid",
  );
});

test("deleteFile and setMainFile validate file existence, kind, and project type", () => {
  const doc = new Y.Doc();
  createFile(doc, "main.tex", "main");
  const altId = createFile(doc, "alt.tex", "alt");
  createFile(doc, "notes.md", "# Notes");
  createBlobFile(doc, "pic.tex", HASH, 5);

  expectDocOpError(
    () => applyOps(doc, "latex", [{ op: "setMainFile", path: "missing.tex" }]),
    "not_found",
  );
  expectDocOpError(
    () => applyOps(doc, "latex", [{ op: "setMainFile", path: "pic.tex" }]),
    "not_text",
  );
  expectDocOpError(
    () => applyOps(doc, "latex", [{ op: "setMainFile", path: "notes.md" }]),
    "invalid",
  );

  applyOps(doc, "latex", [{ op: "setMainFile", path: "alt.tex" }]);
  expect(getMainFile(doc, "latex")?.id).toBe(altId);

  applyOps(doc, "markdown", [{ op: "setMainFile", path: "notes.md" }]);
  expect(getMainFile(doc, "markdown")?.path).toBe("notes.md");

  applyOps(doc, "latex", [{ op: "deleteFile", path: "pic.tex" }]);
  expect(listFiles(doc).some((f) => f.path === "pic.tex")).toBe(false);

  expectDocOpError(
    () => applyOps(doc, "latex", [{ op: "deleteFile", path: "pic.tex" }]),
    "not_found",
  );
});

test("DocOpsRequest schema validates batches and rejects empty or malformed ops", () => {
  expect(
    DocOpsRequest.safeParse({
      type: "latex",
      ops: [{ op: "writeText", path: "main.tex", content: "hi" }],
    }).success,
  ).toBe(true);
  expect(DocOpsRequest.safeParse({ type: "latex", ops: [] }).success).toBe(false);
  expect(
    DocOpsRequest.safeParse({
      type: "latex",
      ops: [{ op: "editText", path: "../evil.tex", edits: [{ old_string: "a", new_string: "b" }] }],
    }).success,
  ).toBe(false);
});

test("putBlob creates and replaces uploaded files while rejecting text-file overwrites", () => {
  const doc = new Y.Doc();
  createFile(doc, "main.tex", "hello");
  const hashA = "a".repeat(64);
  const hashB = "b".repeat(64);

  applyOps(doc, "latex", [{ op: "putBlob", path: "img/plot.png", hash: hashA, size: 120 }]);
  const first = listFiles(doc).find((f) => f.path === "img/plot.png");
  expect(first).toMatchObject({ kind: "blob", hash: hashA, size: 120 });

  applyOps(doc, "latex", [{ op: "putBlob", path: "img/plot.png", hash: hashB, size: 240 }]);
  const replaced = listFiles(doc).find((f) => f.path === "img/plot.png");
  expect(replaced).toMatchObject({ kind: "blob", hash: hashB, size: 240 });

  expectDocOpError(
    () => applyOps(doc, "latex", [{ op: "putBlob", path: "main.tex", hash: hashA, size: 10 }]),
    "conflict",
  );
});

test("setStyle updates built-in style and style sheet on Markdown projects only", () => {
  const doc = new Y.Doc();
  createFile(doc, "README.md", "# Hi");
  createFile(doc, "theme.css", "body { color: red; }");
  createBlobFile(doc, "bad.css", "c".repeat(64), 4);

  expectDocOpError(() => applyOps(doc, "latex", [{ op: "setStyle", style: "serif" }]), "invalid");
  expectDocOpError(
    () => applyOps(doc, "markdown", [{ op: "setStyle", styleSheet: "README.md" }]),
    "invalid",
  );
  expectDocOpError(
    () => applyOps(doc, "markdown", [{ op: "setStyle", styleSheet: "missing.css" }]),
    "not_found",
  );
  expectDocOpError(
    () => applyOps(doc, "markdown", [{ op: "setStyle", styleSheet: "bad.css" }]),
    "not_text",
  );

  applyOps(doc, "markdown", [{ op: "setStyle", style: "serif", styleSheet: "theme.css" }]);
  expect(getBuiltInStyle(doc)).toBe("serif");
  expect(getStyleSheet(doc)?.path).toBe("theme.css");

  applyOps(doc, "markdown", [{ op: "setStyle", styleSheet: null }]);
  expect(getBuiltInStyle(doc)).toBe("serif");
  expect(getStyleSheet(doc)).toBeNull();
});

test("replace_all preflights projected size before mutating and __proto__ path records version", () => {
  const doc = new Y.Doc();
  createFile(doc, "dense.tex", "a".repeat(MAX_FILE_SIZE));

  const start = performance.now();
  expectDocOpError(
    () =>
      applyOps(doc, "latex", [
        {
          op: "editText",
          path: "dense.tex",
          edits: [{ old_string: "a", new_string: "a".repeat(1000), replace_all: true }],
        },
      ]),
    "too_large",
  );
  expect(performance.now() - start).toBeLessThan(500);
  expect(textOf(doc, "dense.tex")?.length).toBe(MAX_FILE_SIZE);

  const protoDoc = new Y.Doc();
  const created = applyOps(protoDoc, "latex", [
    { op: "writeText", path: "__proto__", content: "safe" },
  ]);
  expect(Object.getPrototypeOf(created.versions)).toBeNull();
  expect(Object.prototype.hasOwnProperty.call(created.versions, "__proto__")).toBe(true);
  expect(created.versions["__proto__"]).toBe(fileVersion("safe"));

  const deepDoc = new Y.Doc();
  const longName = `${"x".repeat(249)}.tex`;
  createFile(deepDoc, `a/${longName}`, "keep");
  expectDocOpError(
    () => applyOps(deepDoc, "latex", [{ op: "movePath", from: "a", to: "bb" }]),
    "invalid",
    /too long/,
  );
  expect(textOf(deepDoc, `a/${longName}`)).toBe("keep");
});
