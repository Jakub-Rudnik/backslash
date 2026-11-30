import { CompileRequest, type ProjectFile } from "@backslash/shared";
import { getMainFile, listFiles } from "@backslash/shared/doc";
import { compiles, isForeignKeyViolation, projectBlobs, projects, type Db } from "@backslash/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createReadStream } from "node:fs";
import * as Y from "yjs";
import { MB } from "../../lib/usage.ts";
import { lockBlob } from "../blobs/blob.gc.ts";
import { blobExists, BlobTooLargeError, storeBlob } from "../blobs/blob.store.ts";
import type { SnapshotSource } from "./collab.client.ts";
import type { CompileRecord } from "./compile.scheduler.ts";

export class CompileInputError extends Error {}

const MAX_PDF_SIZE = 100 * MB;

/**
 * Builds the compile input from the server's copy of the project, never from the client:
 * a client could otherwise reference files (blob hashes) of projects it can't access.
 */
export async function buildCompileRequest(
  db: Db,
  snapshots: SnapshotSource,
  blobDir: string,
  projectId: string,
): Promise<CompileRequest> {
  const state = await snapshots(projectId);
  if (!state) throw new CompileInputError("Project not found");

  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const docFiles = listFiles(doc);
  const main = getMainFile(doc, docFiles);
  const files = docFiles.map((f): ProjectFile =>
    f.kind === "text" ? { path: f.path, content: f.text.toJSON() } : { path: f.path, hash: f.hash },
  );
  doc.destroy();
  if (!main) throw new CompileInputError("Add a .tex file to compile");

  const hashes = [...new Set(files.flatMap((f) => ("hash" in f ? [f.hash] : [])))];
  const registered = new Set(
    hashes.length === 0
      ? []
      : (
          await db
            .select({ hash: projectBlobs.hash })
            .from(projectBlobs)
            .where(and(eq(projectBlobs.projectId, projectId), inArray(projectBlobs.hash, hashes)))
        ).map((r) => r.hash),
  );
  for (const f of files) {
    if ("hash" in f && (!registered.has(f.hash) || !(await blobExists(blobDir, f.hash)))) {
      throw new CompileInputError(`Uploaded file missing on server: ${f.path}`);
    }
  }

  const parsed = CompileRequest.safeParse({ files, mainFile: main.path });
  if (!parsed.success) {
    throw new CompileInputError(parsed.error.issues.map((i) => i.message).join(", "));
  }
  return parsed.data;
}

/**
 * Moves a compiled PDF into the blob store and makes it the project's PDF, which keeps it until a
 * newer one replaces it. Returns its hash.
 */
export async function savePdf(db: Db, blobDir: string, projectId: string, path: string) {
  let hash: string;
  try {
    ({ hash } = await storeBlob(blobDir, createReadStream(path), MAX_PDF_SIZE));
  } catch (err) {
    if (err instanceof BlobTooLargeError) {
      throw new CompileInputError(`The PDF is larger than ${MAX_PDF_SIZE / MB} MB`);
    }
    throw err;
  }
  await db.transaction(async (tx) => {
    await lockBlob(tx, hash);
    if (!(await blobExists(blobDir, hash))) throw new Error("PDF collected while saving");
    await tx.update(projects).set({ pdfHash: hash }).where(eq(projects.id, projectId));
  });
  return hash;
}

/** Skips compiles of projects (or by users) deleted while they ran. */
export async function recordCompile(db: Db, record: CompileRecord) {
  try {
    await db.insert(compiles).values(record);
  } catch (err) {
    if (!isForeignKeyViolation(err)) throw err;
  }
}

export async function nextCompileSeq(db: Db, projectId: string): Promise<number | null> {
  const [row] = await db
    .update(projects)
    .set({ compileSeq: sql`${projects.compileSeq} + 1` })
    .where(eq(projects.id, projectId))
    .returning({ seq: projects.compileSeq });
  return row?.seq ?? null;
}
