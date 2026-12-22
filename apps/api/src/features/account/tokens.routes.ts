import { accessTokens, projectMembers, type Db } from "@backslash/db";
import {
  AccessTokenScope,
  CreateAccessToken,
  type AccessTokenSummary,
  type CreatedAccessToken,
} from "@backslash/shared";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createHash, randomBytes } from "node:crypto";
import * as z from "zod";
import { requireUser } from "../../lib/access.ts";

export type TokenRoutesOptions = { db: Db };

const TokenIdParams = z.object({ id: z.string().min(1).max(64) });

function parseScopes(raw: string[]): AccessTokenScope[] {
  return raw.flatMap((value) => {
    const parsed = AccessTokenScope.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  });
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function toSummary(row: {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  projectIds: string[] | null;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
}): AccessTokenSummary {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes: parseScopes(row.scopes),
    projectIds: row.projectIds ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function tokenRoutes(app: FastifyInstance, { db }: TokenRoutesOptions) {
  app.get("/account/tokens", async (req, reply) => {
    const me = requireUser(req, reply);
    if (!me) return reply;
    const rows = await db
      .select({
        id: accessTokens.id,
        name: accessTokens.name,
        prefix: accessTokens.prefix,
        scopes: accessTokens.scopes,
        projectIds: accessTokens.projectIds,
        expiresAt: accessTokens.expiresAt,
        lastUsedAt: accessTokens.lastUsedAt,
        createdAt: accessTokens.createdAt,
      })
      .from(accessTokens)
      .where(and(eq(accessTokens.userId, me.id), isNull(accessTokens.revokedAt)))
      .orderBy(desc(accessTokens.createdAt));
    return rows.map(toSummary);
  });

  app.post("/account/tokens", async (req, reply) => {
    const me = requireUser(req, reply);
    if (!me) return reply;
    const parsed = CreateAccessToken.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues.map((i) => i.message).join(", ") });
    }
    const scopes = [...new Set(parsed.data.scopes)];
    const projectIds =
      parsed.data.projectIds !== undefined && parsed.data.projectIds !== null
        ? [...new Set(parsed.data.projectIds)]
        : null;

    if (projectIds !== null && scopes.includes("projects:write")) {
      return reply.code(400).send({ error: "Project-scoped tokens cannot include projects:write" });
    }

    if (projectIds !== null) {
      const memberships = await db
        .select({ projectId: projectMembers.projectId })
        .from(projectMembers)
        .where(
          and(eq(projectMembers.userId, me.id), inArray(projectMembers.projectId, projectIds)),
        );
      if (memberships.length !== projectIds.length) {
        return reply.code(404).send({ error: "Project not found" });
      }
    }

    const id = randomBytes(12).toString("base64url");
    const token = `bsl_${randomBytes(32).toString("base64url")}`;
    const prefix = token.slice(0, 12);
    const expiresAt =
      parsed.data.expiresInDays !== undefined && parsed.data.expiresInDays !== null
        ? new Date(Date.now() + parsed.data.expiresInDays * 24 * 3600_000)
        : null;

    const [created] = await db
      .insert(accessTokens)
      .values({
        id,
        userId: me.id,
        name: parsed.data.name,
        tokenHash: hashToken(token),
        prefix,
        scopes,
        projectIds,
        expiresAt,
      })
      .returning({
        id: accessTokens.id,
        name: accessTokens.name,
        prefix: accessTokens.prefix,
        scopes: accessTokens.scopes,
        projectIds: accessTokens.projectIds,
        expiresAt: accessTokens.expiresAt,
        lastUsedAt: accessTokens.lastUsedAt,
        createdAt: accessTokens.createdAt,
      });

    if (!created) return reply.code(500).send({ error: "Failed to create access token" });
    return reply.code(201).send({ ...toSummary(created), token } satisfies CreatedAccessToken);
  });

  app.delete("/account/tokens/:id", async (req, reply) => {
    const me = requireUser(req, reply);
    if (!me) return reply;
    const params = TokenIdParams.safeParse(req.params);
    if (!params.success) {
      return reply.code(400).send({ error: params.error.issues.map((i) => i.message).join(", ") });
    }
    await db
      .update(accessTokens)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(accessTokens.id, params.data.id),
          eq(accessTokens.userId, me.id),
          isNull(accessTokens.revokedAt),
        ),
      );
    return reply.code(204).send();
  });
}
