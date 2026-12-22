import { projectBlobs, projects, type Db, type Executor } from "@backslash/db";
import type { UploadedBlob } from "@backslash/shared";
import { and, eq, sql } from "drizzle-orm";
import { rm } from "node:fs/promises";
import { quotasOf, storageUsedBy, type Quotas } from "../../lib/usage.ts";
import { isReferenced, lockBlob } from "./blob.gc.ts";
import { blobExists, blobPath } from "./blob.store.ts";

export type BlobRegistration =
  | { status: "registered" | "gone" }
  | { status: "over-quota"; limit: number };

async function ownerHasBlob(db: Executor, ownerId: string, hash: string) {
  const [row] = await db
    .select({ hash: projectBlobs.hash })
    .from(projectBlobs)
    .innerJoin(projects, eq(projects.id, projectBlobs.projectId))
    .where(and(eq(projects.ownerId, ownerId), eq(projectBlobs.hash, hash)))
    .limit(1);
  return !!row;
}

export async function registerBlob(
  db: Db,
  dir: string,
  projectId: string,
  blob: UploadedBlob,
  quotas: Quotas,
): Promise<BlobRegistration> {
  return db.transaction(async (tx) => {
    await lockBlob(tx, blob.hash);
    if (!(await blobExists(dir, blob.hash))) return { status: "gone" };

    const [project] = await tx
      .select({ ownerId: projects.ownerId })
      .from(projects)
      .where(eq(projects.id, projectId));
    if (project && !(await ownerHasBlob(tx, project.ownerId, blob.hash))) {
      const { storagePerUser } = await quotasOf(tx, project.ownerId, quotas);
      const free = storagePerUser - (await storageUsedBy(tx, project.ownerId));
      if (blob.size > free) {
        if (!(await isReferenced(tx, blob.hash)))
          await rm(blobPath(dir, blob.hash), { force: true });
        return { status: "over-quota", limit: storagePerUser };
      }
    }

    await tx
      .insert(projectBlobs)
      .values({ projectId, hash: blob.hash, size: blob.size })
      .onConflictDoUpdate({
        target: [projectBlobs.projectId, projectBlobs.hash],
        set: { registeredAt: sql`now()` },
      });
    return { status: "registered" };
  });
}
