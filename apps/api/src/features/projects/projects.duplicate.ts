import { collabDocuments, projectBlobs, projectMembers, projects, type Db } from "@backslash/db";
import type { ProjectType } from "@backslash/shared";
import {
  createBlobFile,
  createFile,
  foldersMap,
  getMainFile,
  listFiles,
  listFolders,
  setMainFile,
} from "@backslash/shared/doc";
import { and, eq, inArray } from "drizzle-orm";
import * as Y from "yjs";
import { quotasOf, storageUsedBy, type Quotas } from "../../lib/usage.ts";
import { lockBlob } from "../blobs/blob.gc.ts";

export class StorageFullError extends Error {
  readonly limit: number;

  constructor(limit: number) {
    super("Storage full");
    this.limit = limit;
  }
}

function copyProjectDoc(state: Uint8Array, type: ProjectType) {
  const source = new Y.Doc();
  Y.applyUpdate(source, state);
  const files = listFiles(source);
  const main = getMainFile(source, type, files);
  const copy = new Y.Doc();
  copy.transact(() => {
    for (const folder of listFolders(source, files)) foldersMap(copy).set(folder, true);
    for (const file of files) {
      const id =
        file.kind === "text"
          ? createFile(copy, file.path, file.text.toJSON())
          : createBlobFile(copy, file.path, file.hash, file.size);
      if (file.id === main?.id) setMainFile(copy, id);
    }
  });
  const blobs = [...new Set(files.flatMap((f) => (f.kind === "blob" ? [f.hash] : [])))];
  const copied = { state: Y.encodeStateAsUpdate(copy), blobs };
  source.destroy();
  copy.destroy();
  return copied;
}

export type DuplicateProject = {
  id: string;
  type: ProjectType;
  sourceId: string;
  ownerId: string;
  name: string;
  state: Uint8Array | null;
};

export async function duplicateProject(
  db: Db,
  quotas: Quotas,
  { id, type, sourceId, ownerId, name, state }: DuplicateProject,
) {
  const doc = state ? copyProjectDoc(state, type) : null;
  const hashes = (doc?.blobs ?? []).toSorted();
  await db.transaction(async (tx) => {
    for (const hash of hashes) await lockBlob(tx, hash);
    const blobs =
      hashes.length === 0
        ? []
        : await tx
            .select({ hash: projectBlobs.hash, size: projectBlobs.size })
            .from(projectBlobs)
            .where(and(eq(projectBlobs.projectId, sourceId), inArray(projectBlobs.hash, hashes)));
    const usedBefore = await storageUsedBy(tx, ownerId);

    await tx.insert(projects).values({ id, name, kind: type, ownerId });
    await tx.insert(projectMembers).values({ projectId: id, userId: ownerId, role: "owner" });
    if (blobs.length > 0) {
      await tx.insert(projectBlobs).values(blobs.map((b) => ({ ...b, projectId: id })));
    }
    if (doc) await tx.insert(collabDocuments).values({ projectId: id, data: doc.state });

    const usedAfter = await storageUsedBy(tx, ownerId);
    const { storagePerUser } = await quotasOf(tx, ownerId, quotas);
    if (usedAfter > usedBefore && usedAfter > storagePerUser) {
      throw new StorageFullError(storagePerUser);
    }
  });
}
