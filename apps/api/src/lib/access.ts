import { ProjectId } from "@backslash/shared";
import { getProjectRole, hasRole, type Db, type ProjectRole } from "@backslash/db";
import type { SessionUser } from "@backslash/db/auth";
import type { FastifyReply, FastifyRequest } from "fastify";
import * as z from "zod";

declare module "fastify" {
  interface FastifyRequest {
    user: SessionUser | null;
  }
}

export function requireUser(req: FastifyRequest, reply: FastifyReply): SessionUser | null {
  if (req.user) return req.user;
  void reply.code(401).send({ error: "Not signed in" });
  return null;
}

export function requireAdmin(req: FastifyRequest, reply: FastifyReply): SessionUser | null {
  const user = requireUser(req, reply);
  if (!user) return null;
  if (user.role === "admin") return user;
  void reply.code(403).send({ error: "Requires admin access" });
  return null;
}

const ProjectParams = z.object({ id: ProjectId });

export type ProjectAccess = { user: SessionUser; projectId: string; role: ProjectRole };

export type ProjectAuthorization = { role: ProjectRole } | { error: "not-found" | "forbidden" };

export async function authorizeProject(
  db: Db,
  userId: string,
  projectId: string,
  min: ProjectRole,
): Promise<ProjectAuthorization> {
  const parsed = ProjectId.safeParse(projectId);
  if (!parsed.success) return { error: "not-found" };
  const role = await getProjectRole(db, parsed.data, userId);
  if (role === null) return { error: "not-found" };
  if (!hasRole(role, min)) return { error: "forbidden" };
  return { role };
}

export async function requireProject(
  db: Db,
  req: FastifyRequest,
  reply: FastifyReply,
  min: ProjectRole,
): Promise<ProjectAccess | null> {
  const user = requireUser(req, reply);
  if (!user) return null;
  const parsed = ProjectParams.safeParse(req.params);
  if (!parsed.success) {
    void reply.code(404).send({ error: "Project not found" });
    return null;
  }
  const auth = await authorizeProject(db, user.id, parsed.data.id, min);
  if ("error" in auth) {
    if (auth.error === "not-found") {
      void reply.code(404).send({ error: "Project not found" });
    } else {
      void reply.code(403).send({ error: `Requires ${min} access` });
    }
    return null;
  }
  return { user, projectId: parsed.data.id, role: auth.role };
}

export function toHeaders(raw: FastifyRequest["headers"]): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) headers.append(key, v);
  }
  return headers;
}

export function isTrustedOrigin(
  origin: string,
  request: { host: string | undefined; protocol: string },
  trusted: string[],
) {
  if (trusted.includes(origin)) return true;
  try {
    const url = new URL(origin);
    return (
      request.host !== undefined &&
      url.host === request.host &&
      url.protocol === `${request.protocol}:`
    );
  } catch {
    return false;
  }
}
