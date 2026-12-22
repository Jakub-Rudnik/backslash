import { accessTokens, user, type Db } from "@backslash/db";
import type { SessionUser } from "@backslash/db/auth";
import { AccessTokenScope } from "@backslash/shared";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { createHash } from "node:crypto";

export interface McpPrincipal {
  user: SessionUser;
  tokenId: string;
  scopes: Set<AccessTokenScope>;
  projectIds: Set<string> | null;
}

const BEARER = /^Bearer\s+(\S+)$/i;

export async function authenticateMcp(
  db: Db,
  authHeader: string | undefined,
): Promise<McpPrincipal | null> {
  if (!authHeader) return null;
  const match = BEARER.exec(authHeader.trim());
  if (!match) return null;
  const token = match[1];
  if (!token) return null;

  const tokenHash = createHash("sha256").update(token).digest("hex");
  const now = new Date();

  const [row] = await db
    .select({
      tokenId: accessTokens.id,
      scopes: accessTokens.scopes,
      projectIds: accessTokens.projectIds,
      userId: user.id,
      userName: user.name,
      userEmail: user.email,
      userImage: user.image,
      userRole: user.role,
      banned: user.banned,
    })
    .from(accessTokens)
    .innerJoin(user, eq(user.id, accessTokens.userId))
    .where(
      and(
        eq(accessTokens.tokenHash, tokenHash),
        isNull(accessTokens.revokedAt),
        or(isNull(accessTokens.expiresAt), gt(accessTokens.expiresAt, now)),
      ),
    )
    .limit(1);

  if (!row || row.banned) return null;

  void db
    .update(accessTokens)
    .set({ lastUsedAt: now })
    .where(eq(accessTokens.id, row.tokenId))
    .catch(() => {});

  const scopes = new Set<AccessTokenScope>();
  for (const raw of row.scopes) {
    const parsed = AccessTokenScope.safeParse(raw);
    if (parsed.success) scopes.add(parsed.data);
  }

  return {
    user: {
      id: row.userId,
      name: row.userName,
      email: row.userEmail,
      image: row.userImage,
      role: row.userRole === "admin" ? "admin" : "user",
    },
    tokenId: row.tokenId,
    scopes,
    projectIds: row.projectIds === null ? null : new Set(row.projectIds),
  };
}
