import { DrizzleQueryError, eq } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { createAuth, getSessionUser } from "../src/auth.ts";
import {
  accessTokens,
  createDb,
  getProjectRole,
  hasRole,
  projectMembers,
  projects,
  runMigrations,
  user as users,
} from "../src/index.ts";

const URL =
  process.env.TEST_DATABASE_URL ?? "postgres://backslash:backslash@127.0.0.1:5432/backslash_test";
const { db, pool } = createDb(URL);
const auth = createAuth({
  db,
  secret: "test-secret-test-secret-test-secret",
  baseURL: "http://localhost:5173",
  trustedOrigins: [],
});

beforeAll(async () => {
  await Promise.all([runMigrations(pool), runMigrations(pool)]);
});

afterAll(() => pool.end());

test("sign up, session from cookie, project role", async () => {
  const email = `u${Date.now()}@example.com`;
  const res = await auth.api.signUpEmail({
    body: { email, password: "correct horse battery", name: "Ada" },
    asResponse: true,
  });
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;

  const user = await getSessionUser(auth, new Headers({ cookie }));
  expect(user?.email).toBe(email);
  expect(await getSessionUser(auth, new Headers({ cookie: "x=y" }))).toBeNull();

  const id = `p${Date.now()}`;
  await db.insert(projects).values({ id, name: "Thesis", ownerId: user!.id });
  expect(await getProjectRole(db, id, user!.id)).toBeNull();
  await db.insert(projectMembers).values({ projectId: id, userId: user!.id, role: "editor" });
  expect(await getProjectRole(db, id, user!.id)).toBe("editor");
  expect(hasRole("editor", "viewer")).toBe(true);
  expect(hasRole("editor", "owner")).toBe(false);
  expect(hasRole(null, "viewer")).toBe(false);
  await db.delete(projects).where(eq(projects.id, id));
});

test("accessTokens insert, unique tokenHash, nullable fields, cascade delete", async () => {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const userId = `u-${suffix}`;
  await db.insert(users).values({
    id: userId,
    name: "Grace",
    email: `grace-${suffix}@example.com`,
  });

  const tokenId1 = `tok-1-${suffix}`;
  const hash1 = `hash-1-${suffix}`;
  await db.insert(accessTokens).values({
    id: tokenId1,
    userId,
    name: "CLI token",
    tokenHash: hash1,
    prefix: "bs_live_1234",
    scopes: ["projects:read", "projects:write"],
  });

  const [row1] = await db.select().from(accessTokens).where(eq(accessTokens.id, tokenId1));
  expect(row1).toBeDefined();
  expect(row1?.userId).toBe(userId);
  expect(row1?.name).toBe("CLI token");
  expect(row1?.tokenHash).toBe(hash1);
  expect(row1?.prefix).toBe("bs_live_1234");
  expect(row1?.scopes).toEqual(["projects:read", "projects:write"]);
  expect(row1?.projectIds).toBeNull();
  expect(row1?.expiresAt).toBeNull();
  expect(row1?.lastUsedAt).toBeNull();
  expect(row1?.revokedAt).toBeNull();
  expect(row1?.createdAt).toBeInstanceOf(Date);

  const expiresAt = new Date("2027-01-01T00:00:00.000Z");
  const lastUsedAt = new Date("2026-06-01T12:00:00.000Z");
  const revokedAt = new Date("2026-07-01T12:00:00.000Z");
  const tokenId2 = `tok-2-${suffix}`;
  await db.insert(accessTokens).values({
    id: tokenId2,
    userId,
    name: "Scoped token",
    tokenHash: `hash-2-${suffix}`,
    prefix: "bs_live_5678",
    scopes: ["projects:read"],
    projectIds: ["proj-a", "proj-b"],
    expiresAt,
    lastUsedAt,
    revokedAt,
  });

  const [row2] = await db.select().from(accessTokens).where(eq(accessTokens.id, tokenId2));
  expect(row2?.projectIds).toEqual(["proj-a", "proj-b"]);
  expect(row2?.expiresAt?.toISOString()).toBe(expiresAt.toISOString());
  expect(row2?.lastUsedAt?.toISOString()).toBe(lastUsedAt.toISOString());
  expect(row2?.revokedAt?.toISOString()).toBe(revokedAt.toISOString());

  let duplicateError: unknown;
  try {
    await db.insert(accessTokens).values({
      id: `tok-dup-${suffix}`,
      userId,
      name: "Duplicate hash",
      tokenHash: hash1,
      prefix: "bs_live_9999",
      scopes: ["projects:read"],
    });
  } catch (err) {
    duplicateError = err;
  }
  const cause = duplicateError instanceof DrizzleQueryError ? duplicateError.cause : duplicateError;
  expect(cause).toBeInstanceOf(pg.DatabaseError);
  if (cause instanceof pg.DatabaseError) {
    expect(cause.code).toBe("23505");
  }

  await db.delete(users).where(eq(users.id, userId));
  const remaining = await db.select().from(accessTokens).where(eq(accessTokens.userId, userId));
  expect(remaining).toEqual([]);
});
