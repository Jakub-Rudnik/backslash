import { projectMembers, projects, user, type Db } from "@backslash/db";
import type { CreatedProject, ProjectSummary, ProjectType } from "@backslash/shared";
import { and, desc, eq, inArray } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { ownedProjectCount, quotasOf, type Quotas } from "../../lib/usage.ts";

export class ProjectQuotaError extends Error {}

export async function assertProjectQuota(db: Db, quotas: Quotas, userId: string): Promise<void> {
  const { projectsPerUser } = await quotasOf(db, userId, quotas);
  if ((await ownedProjectCount(db, userId)) >= projectsPerUser) {
    throw new ProjectQuotaError(
      `You can own at most ${projectsPerUser} projects, delete one first`,
    );
  }
}

export async function listUserProjects(
  db: Db,
  userId: string,
  allowlist?: Set<string> | null,
): Promise<ProjectSummary[]> {
  if (allowlist !== undefined && allowlist !== null && allowlist.size === 0) return [];
  const condition =
    allowlist !== undefined && allowlist !== null
      ? and(eq(projectMembers.userId, userId), inArray(projects.id, [...allowlist]))
      : eq(projectMembers.userId, userId);

  const rows = await db
    .select({
      id: projects.id,
      name: projects.name,
      type: projects.kind,
      role: projectMembers.role,
      ownerName: user.name,
      updatedAt: projects.updatedAt,
    })
    .from(projectMembers)
    .innerJoin(projects, eq(projects.id, projectMembers.projectId))
    .innerJoin(user, eq(user.id, projects.ownerId))
    .where(condition)
    .orderBy(desc(projects.updatedAt));

  return rows.map((r): ProjectSummary => ({ ...r, updatedAt: r.updatedAt.toISOString() }));
}

export async function getUserProject(
  db: Db,
  userId: string,
  projectId: string,
): Promise<ProjectSummary | null> {
  const [row] = await db
    .select({
      id: projects.id,
      name: projects.name,
      type: projects.kind,
      role: projectMembers.role,
      ownerName: user.name,
      updatedAt: projects.updatedAt,
    })
    .from(projectMembers)
    .innerJoin(projects, eq(projects.id, projectMembers.projectId))
    .innerJoin(user, eq(user.id, projects.ownerId))
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)))
    .limit(1);

  if (!row) return null;
  return { ...row, updatedAt: row.updatedAt.toISOString() };
}

export interface CreateProjectInput {
  name: string;
  type: ProjectType;
}

export async function createUserProject(
  db: Db,
  quotas: Quotas,
  userId: string,
  input: CreateProjectInput,
): Promise<CreatedProject> {
  await assertProjectQuota(db, quotas, userId);
  const id = randomBytes(12).toString("base64url");
  await db.transaction(async (tx) => {
    await tx.insert(projects).values({ id, name: input.name, kind: input.type, ownerId: userId });
    await tx.insert(projectMembers).values({ projectId: id, userId, role: "owner" });
  });
  return { id };
}
