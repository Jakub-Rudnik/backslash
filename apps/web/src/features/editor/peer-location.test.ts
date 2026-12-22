import { createFile, deleteFile, listFiles, upsertFile } from "@backslash/shared/doc";
import { describe, expect, test } from "vite-plus/test";
import * as Y from "yjs";
import {
  offsetToLine,
  resolvePeerLocation,
  selectPeers,
  type PeerCandidate,
} from "./peer-location";

function cursorAt(ytext: Y.Text, head: number, anchor = head) {
  return JSON.parse(
    JSON.stringify({
      anchor: Y.createRelativePositionFromTypeIndex(ytext, anchor),
      head: Y.createRelativePositionFromTypeIndex(ytext, head),
    }),
  );
}

function makePeer(
  overrides: Partial<PeerCandidate> & { clientId: number; userId: string; name?: string },
): PeerCandidate {
  const { userId, name = userId, ...rest } = overrides;
  return {
    user: { id: userId, name, color: "#4cc9df", colorLight: "#4cc9df33" },
    compiling: false,
    fileId: null,
    cursor: null,
    ...rest,
  };
}

describe("offsetToLine", () => {
  test("converts offsets in multi-line text to 1-based line numbers", () => {
    const text = "first\nsecond\nthird";
    expect(offsetToLine(text, 0)).toBe(1);
    expect(offsetToLine(text, 5)).toBe(1);
    expect(offsetToLine(text, 6)).toBe(2);
    expect(offsetToLine(text, 12)).toBe(2);
    expect(offsetToLine(text, 13)).toBe(3);
    expect(offsetToLine(text, text.length)).toBe(3);
  });

  test("handles empty text, trailing newlines, CRLF, and out-of-range offsets", () => {
    expect(offsetToLine("", 0)).toBe(1);
    expect(offsetToLine("a\nb\n", 4)).toBe(3);
    expect(offsetToLine("a\r\nb\r\nc", 6)).toBe(3);
    expect(offsetToLine("one\ntwo", -5)).toBe(1);
    expect(offsetToLine("one\ntwo", 999)).toBe(2);
  });
});

describe("resolvePeerLocation", () => {
  test("resolves a peer cursor head to the 1-based line in the active text file", () => {
    const doc = new Y.Doc();
    const id = createFile(doc, "main.tex", "line 1\nline 2\nline 3\nline 4");
    const files = listFiles(doc);
    const file = files.find((f) => f.id === id);
    if (!file || file.kind !== "text") throw new Error("Expected text file");

    const headOffset = "line 1\nline 2\nli".length;
    const anchorOffset = "li".length;
    const location = resolvePeerLocation(
      { fileId: id, cursor: cursorAt(file.text, headOffset, anchorOffset) },
      doc,
      files,
    );

    expect(location).toEqual({ fileId: id, path: "main.tex", line: 3 });

    file.text.insert(0, "prepended\nline\n");
    const shifted = resolvePeerLocation(
      { fileId: id, cursor: cursorAt(file.text, headOffset + "prepended\nline\n".length) },
      doc,
      files,
    );
    expect(shifted).toEqual({ fileId: id, path: "main.tex", line: 5 });
  });

  test("tracks edits inserted before a saved relative cursor position", () => {
    const doc = new Y.Doc();
    const id = createFile(doc, "main.tex", "alpha\nbeta\ngamma");
    const files = listFiles(doc);
    const file = files.find((f) => f.id === id);
    if (!file || file.kind !== "text") throw new Error("Expected text file");

    const savedCursor = cursorAt(file.text, "alpha\nbe".length);
    expect(resolvePeerLocation({ fileId: id, cursor: savedCursor }, doc, files)).toEqual({
      fileId: id,
      path: "main.tex",
      line: 2,
    });

    file.text.insert(0, "one\ntwo\n");
    expect(resolvePeerLocation({ fileId: id, cursor: savedCursor }, doc, files)).toEqual({
      fileId: id,
      path: "main.tex",
      line: 4,
    });
  });

  test("ignores a cursor that belongs to a different file than the peer's active fileId", () => {
    const doc = new Y.Doc();
    const firstId = createFile(doc, "main.tex", "a\nb\nc");
    const secondId = createFile(doc, "chapter.tex", "x\ny\nz");
    const files = listFiles(doc);
    const first = files.find((f) => f.id === firstId);
    if (!first || first.kind !== "text") throw new Error("Expected text file");

    const location = resolvePeerLocation(
      { fileId: secondId, cursor: cursorAt(first.text, 4) },
      doc,
      files,
    );

    expect(location).toEqual({ fileId: secondId, path: "chapter.tex", line: null });
  });

  test("returns line null for invalid awareness cursors without mutating the doc", () => {
    const doc = new Y.Doc();
    const id = createFile(doc, "main.tex", "hello\nworld");
    const files = listFiles(doc);

    const invalidCursors: unknown[] = [
      null,
      undefined,
      "bad",
      {},
      { anchor: {}, head: {} },
      { anchor: { item: { client: -1, clock: 0 } }, head: { item: { client: -1, clock: 0 } } },
      {
        anchor: { item: { client: 999, clock: 999 } },
        head: { item: { client: 999, clock: 999 } },
      },
      { anchor: { tname: "nonexistent" }, head: { tname: "nonexistent" } },
    ];

    for (const cursor of invalidCursors) {
      expect(resolvePeerLocation({ fileId: id, cursor }, doc, files)).toEqual({
        fileId: id,
        path: "main.tex",
        line: null,
      });
    }
    expect(doc.share.has("nonexistent")).toBe(false);
  });

  test("returns line null for uploaded files and null for missing or deleted files", () => {
    const doc = new Y.Doc();
    const textId = createFile(doc, "main.tex", "hello\nworld");
    const blobId = upsertFile(doc, "fig.png", { hash: "a".repeat(64), size: 128 });
    const files = listFiles(doc);
    const textFile = files.find((f) => f.id === textId);
    if (!textFile || textFile.kind !== "text") throw new Error("Expected text file");

    expect(
      resolvePeerLocation({ fileId: blobId, cursor: cursorAt(textFile.text, 3) }, doc, files),
    ).toEqual({
      fileId: blobId,
      path: "fig.png",
      line: null,
    });

    expect(resolvePeerLocation({ fileId: null, cursor: null }, doc, files)).toBeNull();
    expect(resolvePeerLocation({ fileId: "missing", cursor: null }, doc, files)).toBeNull();

    deleteFile(doc, textId);
    const afterDelete = listFiles(doc);
    expect(
      resolvePeerLocation({ fileId: textId, cursor: cursorAt(textFile.text, 3) }, doc, afterDelete),
    ).toBeNull();
  });
});

describe("selectPeers", () => {
  test("deduplicates tabs per user, preferring an active cursor over a bare file over no file", () => {
    const doc = new Y.Doc();
    const mainId = createFile(doc, "main.tex", "line 1\nline 2\nline 3");
    const chapId = createFile(doc, "chap.tex", "a\nb\nc\nd");
    const files = listFiles(doc);
    const chap = files.find((f) => f.id === chapId);
    if (!chap || chap.kind !== "text") throw new Error("Expected text file");

    const peers: PeerCandidate[] = [
      makePeer({ clientId: 1, userId: "me", fileId: mainId }),
      makePeer({ clientId: 2, userId: "alice", fileId: null, compiling: true }),
      makePeer({ clientId: 3, userId: "alice", fileId: mainId }),
      makePeer({
        clientId: 4,
        userId: "alice",
        fileId: chapId,
        cursor: cursorAt(chap.text, 4),
      }),
      makePeer({ clientId: 5, userId: "bob", fileId: "deleted-id" }),
      makePeer({ clientId: 6, userId: "bob", fileId: mainId }),
      makePeer({ clientId: 7, userId: "carol", fileId: null }),
    ];

    const selected = selectPeers(peers, "me", doc, files);

    expect(selected.map((s) => s.peer.user.id)).toEqual(["alice", "bob", "carol"]);
    expect(selected[0]).toMatchObject({
      compiling: true,
      location: { fileId: chapId, path: "chap.tex", line: 3 },
    });
    expect(selected[1]).toMatchObject({
      compiling: false,
      location: { fileId: mainId, path: "main.tex", line: null },
    });
    expect(selected[2]).toMatchObject({
      compiling: false,
      location: null,
    });
  });
});
