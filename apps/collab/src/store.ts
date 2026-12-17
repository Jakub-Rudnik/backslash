import { collabDocuments, isForeignKeyViolation, projects, type Db } from "@backslash/db";
import { eq } from "drizzle-orm";

export function documentStore(db: Db) {
  return {
    async load(projectId: string) {
      const [row] = await db
        .select({ type: projects.kind, data: collabDocuments.data })
        .from(projects)
        .leftJoin(collabDocuments, eq(collabDocuments.projectId, projects.id))
        .where(eq(projects.id, projectId));
      return row ?? null;
    },

    async projectExists(projectId: string) {
      const [row] = await db
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, projectId));
      return !!row;
    },

    async save(projectId: string, data: Uint8Array) {
      const now = new Date();
      try {
        await db.transaction(async (tx) => {
          await tx
            .insert(collabDocuments)
            .values({ projectId, data, updatedAt: now })
            .onConflictDoUpdate({
              target: collabDocuments.projectId,
              set: { data, updatedAt: now },
            });
          await tx.update(projects).set({ updatedAt: now }).where(eq(projects.id, projectId));
        });
      } catch (err) {
        if (isForeignKeyViolation(err)) return;
        throw err;
      }
    },
  };
}

export type DocumentStore = ReturnType<typeof documentStore>;
