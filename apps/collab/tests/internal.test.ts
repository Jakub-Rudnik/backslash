import {
  createBlobFile,
  createFile,
  getMainFile,
  listFiles,
  setMainFile,
} from "@backslash/shared/doc";
import { DocOpResult, fileVersion } from "@backslash/shared/doc-ops";
import { Database } from "@hocuspocus/extension-database";
import { Hocuspocus } from "@hocuspocus/server";
import { afterEach, describe, expect, test } from "vite-plus/test";
import * as Y from "yjs";
import { internalServer, ProjectNotFoundError } from "../src/internal.ts";

const SECRET = "test-internal-secret";
const PROJECT_ID = "proj_12345678";

interface Harness {
  baseUrl: string;
  states: Map<string, Uint8Array>;
  oversized: Set<string>;
  getDoc: (id: string) => Y.Doc;
  close: () => Promise<void>;
}

const activeHarnesses: Harness[] = [];

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    await activeHarnesses.pop()!.close();
  }
});

async function createHarness(initialDocs: Record<string, Y.Doc> = {}): Promise<Harness> {
  const states = new Map<string, Uint8Array>();
  for (const [id, doc] of Object.entries(initialDocs)) {
    states.set(id, Y.encodeStateAsUpdate(doc));
  }
  const oversized = new Set<string>();

  const hocuspocus = new Hocuspocus({
    debounce: 0,
    maxDebounce: 0,
    extensions: [
      new Database({
        fetch: async ({ documentName }) => {
          const state = states.get(documentName);
          if (!state) throw new ProjectNotFoundError(documentName);
          return state;
        },
        store: async ({ documentName, state }) => {
          states.set(documentName, state);
        },
      }),
    ],
  });

  const server = internalServer(
    hocuspocus,
    SECRET,
    async (id) => states.has(id),
    (id) => oversized.has(id),
  );

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  const { port } = address;

  const harness: Harness = {
    baseUrl: `http://127.0.0.1:${port}`,
    states,
    oversized,
    getDoc(id) {
      const state = states.get(id);
      if (!state) throw new Error(`Missing state for ${id}`);
      const doc = new Y.Doc();
      Y.applyUpdate(doc, state);
      return doc;
    },
    async close() {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
      hocuspocus.closeConnections();
    },
  };
  activeHarnesses.push(harness);
  return harness;
}

function makeLatexDoc(
  mainContent = "\\documentclass{article}\n\\begin{document}\nHello\n\\end{document}\n",
) {
  const doc = new Y.Doc();
  const mainId = createFile(doc, "main.tex", mainContent);
  setMainFile(doc, mainId);
  return doc;
}

function postOps(
  baseUrl: string,
  projectId: string,
  body: unknown,
  headers: Record<string, string> = { authorization: `Bearer ${SECRET}` },
) {
  return fetch(`${baseUrl}/ops/${encodeURIComponent(projectId)}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("POST /ops/:projectId", () => {
  test("rejects unauthorized requests with 401", async () => {
    const h = await createHarness({ [PROJECT_ID]: makeLatexDoc() });
    const payload = {
      type: "latex",
      ops: [{ op: "writeText", path: "notes.tex", content: "hi" }],
    };

    const noAuth = await postOps(h.baseUrl, PROJECT_ID, payload, {});
    expect(noAuth.status).toBe(401);

    const wrongAuth = await postOps(h.baseUrl, PROJECT_ID, payload, {
      authorization: "Bearer wrong-secret",
    });
    expect(wrongAuth.status).toBe(401);
  });

  test("returns 404 for invalid projectId or missing project", async () => {
    const h = await createHarness({ [PROJECT_ID]: makeLatexDoc() });
    const payload = {
      type: "latex",
      ops: [{ op: "writeText", path: "notes.tex", content: "hi" }],
    };

    const invalidId = await postOps(h.baseUrl, "short", payload);
    expect(invalidId.status).toBe(404);
    expect(await invalidId.json()).toEqual({ code: "not_found", error: "Project not found" });

    const missing = await postOps(h.baseUrl, "missing_12345", payload);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ code: "not_found", error: "Project not found" });
  });

  test("returns 413 when project is oversized", async () => {
    const h = await createHarness({ [PROJECT_ID]: makeLatexDoc() });
    h.oversized.add(PROJECT_ID);

    const res = await postOps(h.baseUrl, PROJECT_ID, {
      type: "latex",
      ops: [{ op: "writeText", path: "notes.tex", content: "hi" }],
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({
      code: "too_large",
      error: "Project is over the size limit and read-only",
    });
  });

  test("returns 400 for malformed JSON, invalid schema, invalid main file, and binary edits", async () => {
    const doc = makeLatexDoc();
    createBlobFile(doc, "img/logo.png", "a".repeat(64), 1024);
    const h = await createHarness({ [PROJECT_ID]: doc });

    const badJson = await postOps(h.baseUrl, PROJECT_ID, "{not json");
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toMatchObject({ code: "invalid" });

    const emptyOps = await postOps(h.baseUrl, PROJECT_ID, { type: "latex", ops: [] });
    expect(emptyOps.status).toBe(400);
    expect(await emptyOps.json()).toMatchObject({ code: "invalid" });

    const badMain = await postOps(h.baseUrl, PROJECT_ID, {
      type: "latex",
      ops: [
        { op: "writeText", path: "notes.txt", content: "plain" },
        { op: "setMainFile", path: "notes.txt" },
      ],
    });
    expect(badMain.status).toBe(400);
    expect(await badMain.json()).toMatchObject({ code: "invalid" });

    const editBlob = await postOps(h.baseUrl, PROJECT_ID, {
      type: "latex",
      ops: [
        {
          op: "editText",
          path: "img/logo.png",
          edits: [{ old_string: "a", new_string: "b" }],
        },
      ],
    });
    expect(editBlob.status).toBe(400);
    expect(await editBlob.json()).toMatchObject({ code: "not_text" });
  });

  test("returns 409 on edit conflict and writeText version mismatch", async () => {
    const h = await createHarness({ [PROJECT_ID]: makeLatexDoc() });

    const editConflict = await postOps(h.baseUrl, PROJECT_ID, {
      type: "latex",
      ops: [
        {
          op: "editText",
          path: "main.tex",
          edits: [{ old_string: "NotPresent", new_string: "Replaced" }],
        },
      ],
    });
    expect(editConflict.status).toBe(409);
    expect(await editConflict.json()).toMatchObject({ code: "conflict" });

    const missingVersion = await postOps(h.baseUrl, PROJECT_ID, {
      type: "latex",
      ops: [{ op: "writeText", path: "main.tex", content: "overwrite" }],
    });
    expect(missingVersion.status).toBe(409);
    expect(await missingVersion.json()).toMatchObject({ code: "conflict" });

    const wrongVersion = await postOps(h.baseUrl, PROJECT_ID, {
      type: "latex",
      ops: [
        {
          op: "writeText",
          path: "main.tex",
          content: "overwrite",
          expectedVersion: "000000000000",
        },
      ],
    });
    expect(wrongVersion.status).toBe(409);
    expect(await wrongVersion.json()).toMatchObject({ code: "conflict" });
  });

  test("applies editText, writeText, movePath, deleteFile, and setMainFile and persists updates", async () => {
    const initial = "\\documentclass{article}\n\\begin{document}\nHello\n\\end{document}\n";
    const h = await createHarness({ [PROJECT_ID]: makeLatexDoc(initial) });

    const createAndEdit = await postOps(h.baseUrl, PROJECT_ID, {
      type: "latex",
      ops: [
        {
          op: "editText",
          path: "main.tex",
          edits: [{ old_string: "Hello", new_string: "World" }],
        },
        { op: "writeText", path: "draft.tex", content: "\\section{Draft}\n" },
        { op: "writeText", path: "temp.tex", content: "temporary" },
      ],
    });
    expect(createAndEdit.status).toBe(200);
    expect(createAndEdit.headers.get("content-type")).toBe("application/json");
    const firstResult = DocOpResult.parse(await createAndEdit.json());
    const updatedMain = "\\documentclass{article}\n\\begin{document}\nWorld\n\\end{document}\n";
    expect(firstResult).toEqual({
      ok: true,
      applied: 3,
      versions: {
        "main.tex": fileVersion(updatedMain),
        "draft.tex": fileVersion("\\section{Draft}\n"),
        "temp.tex": fileVersion("temporary"),
      },
    });

    const batch2 = await postOps(h.baseUrl, PROJECT_ID, {
      type: "latex",
      ops: [
        {
          op: "writeText",
          path: "draft.tex",
          content: "\\section{Final}\n",
          expectedVersion: firstResult.versions["draft.tex"],
        },
        { op: "movePath", from: "draft.tex", to: "chapters/final.tex" },
        { op: "deleteFile", path: "temp.tex" },
        { op: "setMainFile", path: "chapters/final.tex" },
      ],
    });
    expect(batch2.status).toBe(200);
    const secondResult = DocOpResult.parse(await batch2.json());
    expect(secondResult).toEqual({
      ok: true,
      applied: 4,
      versions: {
        "chapters/final.tex": fileVersion("\\section{Final}\n"),
      },
    });

    const persisted = h.getDoc(PROJECT_ID);
    const files = listFiles(persisted);
    expect(files.map((f) => f.path).toSorted()).toEqual(["chapters/final.tex", "main.tex"]);
    const main = getMainFile(persisted, "latex");
    expect(main?.path).toBe("chapters/final.tex");
    expect(main?.text.toJSON()).toBe("\\section{Final}\n");
    const origMain = files.find((f) => f.path === "main.tex");
    expect(origMain?.kind === "text" && origMain.text.toJSON()).toBe(updatedMain);
  });

  test("preserves atomicity when a mid-batch op fails", async () => {
    const initial = "\\documentclass{article}\n\\begin{document}\nOriginal\n\\end{document}\n";
    const h = await createHarness({ [PROJECT_ID]: makeLatexDoc(initial) });

    const res = await postOps(h.baseUrl, PROJECT_ID, {
      type: "latex",
      ops: [
        {
          op: "editText",
          path: "main.tex",
          edits: [{ old_string: "Original", new_string: "Mutated" }],
        },
        { op: "writeText", path: "created.tex", content: "should not exist" },
        { op: "deleteFile", path: "nonexistent.tex" },
      ],
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "not_found" });

    const doc = h.getDoc(PROJECT_ID);
    const files = listFiles(doc);
    expect(files.map((f) => f.path)).toEqual(["main.tex"]);
    expect(files[0]?.kind === "text" && files[0].text.toJSON()).toBe(initial);
  });

  test("allows request bodies up to 2_000_000 bytes and rejects larger ones with 413", async () => {
    const h = await createHarness({ [PROJECT_ID]: makeLatexDoc() });
    const halfMeg = "a".repeat(600_000);

    const accepted = await postOps(h.baseUrl, PROJECT_ID, {
      type: "latex",
      ops: [
        { op: "writeText", path: "part1.tex", content: halfMeg },
        { op: "writeText", path: "part2.tex", content: halfMeg },
      ],
    });
    expect(accepted.status).toBe(200);
    const parsed = DocOpResult.parse(await accepted.json());
    expect(parsed.applied).toBe(2);

    const fileTooLarge = await postOps(h.baseUrl, PROJECT_ID, {
      type: "latex",
      ops: [{ op: "writeText", path: "big.tex", content: "c".repeat(1_100_000) }],
    });
    expect(fileTooLarge.status).toBe(413);
    expect(await fileTooLarge.json()).toMatchObject({ code: "too_large" });

    const tooLargeBody = JSON.stringify({
      type: "latex",
      ops: [{ op: "writeText", path: "huge.tex", content: "b".repeat(2_000_100) }],
    });
    const rejected = await postOps(h.baseUrl, PROJECT_ID, tooLargeBody);
    expect(rejected.status).toBe(413);
    expect(await rejected.json()).toMatchObject({ code: "too_large" });
  });
});
