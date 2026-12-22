import { accessTokens, createDb, runMigrations, user } from "@backslash/db";
import { createAuth } from "@backslash/db/auth";
import type {
  AccessTokenScope,
  AccessTokenSummary,
  CompileRequest,
  CompileResult,
  CreatedAccessToken,
  ProjectType,
} from "@backslash/shared";
import {
  createBlobFile,
  createFile,
  createFolder,
  seedProject,
  writeBuild,
} from "@backslash/shared/doc";
import { applyOps, DocOpError } from "@backslash/shared/doc-ops";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { eq } from "drizzle-orm";
import type { FastifyInstance, InjectOptions } from "fastify";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vite-plus/test";
import * as Y from "yjs";
import { buildApp } from "../src/app.ts";
import type { CompileBackend } from "../src/features/compile/compile.backend.ts";
import { memoryCompileLogs } from "../src/features/compile/compile.logs.ts";
import { compileScheduler } from "../src/features/compile/compile.scheduler.ts";
import {
  buildCompileRequest,
  nextCompileSeq,
  recordCompile,
  saveBuild,
} from "../src/features/compile/compile.service.ts";
import { authenticateMcp, type McpPrincipal } from "../src/features/mcp/mcp.auth.ts";
import { buildMcpServer } from "../src/features/mcp/mcp.registry.ts";
import type { McpDeps } from "../src/features/mcp/mcp.tool.ts";
import { memoryRateLimits } from "../src/lib/rate-limit.ts";

const DB_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://backslash:backslash@127.0.0.1:5432/backslash_test";
const { db, pool } = createDb(DB_URL);

const docs = new Map<string, Y.Doc>();
const compileLogs = memoryCompileLogs();
const rateLimits = memoryRateLimits();
let blobDir: string;
let app: FastifyInstance;
let mcpDeps: McpDeps;

let nextCompileOutcome: (
  projectId: string,
  request: CompileRequest,
) => Promise<CompileResult> = async () => ({
  status: "success",
  log: "This is pdfTeX\nLine 2\nOutput written on output.pdf (1 page).\n",
  errors: [],
});

const compileBackend: CompileBackend = {
  async run(projectId, request) {
    const jobId = crypto.randomUUID();
    const res = await nextCompileOutcome(projectId, request);
    return { jobId, ...res };
  },
  outputPath: () => join(import.meta.dirname, "mcp-access.test.ts"),
};

type User = { cookie: string; id: string; name: string; email: string };
const users: Record<"owner" | "editor" | "viewer" | "stranger" | "banned", User> = {} as never;

let latexProjectId: string;
let secondProjectId: string;
let markdownProjectId: string;

let signUps = 0;

async function signUp(name: string): Promise<User> {
  signUps += 1;
  const email = `mcp-${name}-${crypto.randomUUID()}@example.com`;
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    remoteAddress: `10.50.${signUps}.1`,
    payload: { name, email, password: "password123" },
  });
  expect(res.statusCode, res.body).toBe(200);
  const cookie = [res.headers["set-cookie"]].flat()[0]!.split(";")[0]!;
  return { cookie, id: res.json<{ user: { id: string } }>().user.id, name, email };
}

async function reqAs(who: User | null, opts: InjectOptions) {
  return app.inject({
    ...opts,
    headers: { ...opts.headers, ...(who ? { cookie: who.cookie } : {}) },
  });
}

async function createProject(owner: User, name: string, type: ProjectType = "latex") {
  const res = await reqAs(owner, {
    method: "POST",
    url: "/api/projects",
    payload: { name, type },
  });
  expect(res.statusCode, res.body).toBe(201);
  const { id } = res.json<{ id: string }>();
  const doc = new Y.Doc();
  if (type === "markdown") {
    seedProject(doc, "markdown", "# Intro\nHello markdown.\n## Details\nBody text.\n");
  } else {
    seedProject(
      doc,
      "latex",
      [
        "\\documentclass{article}",
        "\\begin{document}",
        "\\section{Introduction}",
        "Hello world.",
        "\\input{chapters/ch1}",
        "\\end{document}",
      ].join("\n"),
    );
  }
  docs.set(id, doc);
  return id;
}

async function inviteAndJoin(
  owner: User,
  member: User,
  projectId: string,
  role: "editor" | "viewer",
) {
  const inv = await reqAs(owner, {
    method: "POST",
    url: `/api/projects/${projectId}/invites`,
    payload: { role },
  });
  expect(inv.statusCode).toBe(201);
  const { token } = inv.json<{ token: string }>();
  const acc = await reqAs(member, { method: "POST", url: `/api/invites/${token}/accept` });
  expect(acc.statusCode).toBe(200);
}

async function createToken(
  owner: User,
  body: {
    name: string;
    scopes: AccessTokenScope[];
    projectIds?: string[] | null;
    expiresInDays?: number | null;
  },
) {
  return reqAs(owner, {
    method: "POST",
    url: "/api/account/tokens",
    payload: body,
  });
}

async function connectClient(principal: McpPrincipal) {
  const server = buildMcpServer(principal, mcpDeps);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

async function connectAsToken(rawToken: string) {
  const principal = await authenticateMcp(db, `Bearer ${rawToken}`);
  expect(principal).not.toBeNull();
  return connectClient(principal!);
}

function callText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  return content.map((item) => item.text ?? "").join("\n");
}

function isToolError(result: Awaited<ReturnType<Client["callTool"]>>): boolean {
  return Boolean((result as { isError?: boolean }).isError);
}

beforeAll(async () => {
  await runMigrations(pool);
  blobDir = await mkdtemp(join(tmpdir(), "blobs-mcp-"));

  const snapshots = async (id: string) => {
    const doc = docs.get(id);
    return doc ? Y.encodeStateAsUpdate(doc) : null;
  };
  const ops = async (
    id: string,
    request: Parameters<McpDeps["ops"]>[1],
  ): ReturnType<McpDeps["ops"]> => {
    const doc = docs.get(id);
    if (!doc) throw new DocOpError("not_found", "Project not found");
    return applyOps(doc, request.type, request.ops);
  };
  const publishBuild = async (projectId: string, build: Parameters<typeof writeBuild>[1]) => {
    const doc = docs.get(projectId);
    if (doc) writeBuild(doc, build);
  };

  app = buildApp({
    db,
    auth: createAuth({
      db,
      secret: "test-secret-test-secret-test-secret",
      baseURL: "http://localhost:5173",
      trustedOrigins: [],
      rateLimits,
    }),
    events: { accessChanged: async () => {} },
    compile: compileBackend,
    compileLogs,
    snapshots,
    ops,
    publishBuild,
    blobDir,
    publicUrl: "http://localhost:5173",
    trustedOrigins: ["http://localhost:5173"],
    config: { github: false, passwordReset: false },
    rateLimits,
    quotas: { projectsPerUser: 10, storagePerUser: 1024 * 1024 },
  });
  await app.ready();

  const scheduler = compileScheduler({
    nextSeq: (projectId) => nextCompileSeq(db, projectId),
    prepare: (projectId) => buildCompileRequest(db, snapshots, blobDir, projectId),
    backend: compileBackend,
    saveBuild: (projectId, jobId) =>
      saveBuild(db, blobDir, projectId, {
        pdf: compileBackend.outputPath(jobId, "output.pdf"),
        synctex: compileBackend.outputPath(jobId, "output.synctex.gz"),
      }),
    saveLog: (projectId, seq, log) => compileLogs.save(projectId, seq, log),
    publish: publishBuild,
    record: (compile) => recordCompile(db, compile),
    log: app.log,
  });

  mcpDeps = {
    db,
    snapshots,
    ops,
    scheduler,
    compileLogs,
    rateLimits,
    quotas: { projectsPerUser: 10, storagePerUser: 1024 * 1024 },
    blobDir,
    publicUrl: "http://localhost:5173",
  };

  for (const name of ["owner", "editor", "viewer", "stranger", "banned"] as const) {
    users[name] = await signUp(name);
  }

  latexProjectId = await createProject(users.owner, "Thesis", "latex");
  secondProjectId = await createProject(users.owner, "Second Paper", "latex");
  markdownProjectId = await createProject(users.owner, "Notes", "markdown");

  const latexDoc = docs.get(latexProjectId)!;
  createFile(
    latexDoc,
    "chapters/ch1.tex",
    "\\subsection{Background}\nFirst line.\nSecond line.\nThird line.\nFourth line.\n",
  );
  createFolder(latexDoc, "empty-dir");
  const uploadRes = await reqAs(users.owner, {
    method: "POST",
    url: `/api/projects/${latexProjectId}/blobs`,
    headers: { "content-type": "application/octet-stream" },
    payload: Buffer.from("fake-png-bytes"),
  });
  expect(uploadRes.statusCode).toBe(200);
  const { hash } = uploadRes.json<{ hash: string }>();
  createBlobFile(latexDoc, "img/fig.png", hash, 14);

  await inviteAndJoin(users.owner, users.editor, latexProjectId, "editor");
  await inviteAndJoin(users.owner, users.viewer, latexProjectId, "viewer");
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await rm(blobDir, { recursive: true, force: true });
});

describe("access tokens REST API", () => {
  test("anonymous requests are rejected", async () => {
    expect((await reqAs(null, { method: "GET", url: "/api/account/tokens" })).statusCode).toBe(401);
    expect(
      (
        await reqAs(null, {
          method: "POST",
          url: "/api/account/tokens",
          payload: { name: "x", scopes: ["projects:read"] },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (await reqAs(null, { method: "DELETE", url: "/api/account/tokens/abc" })).statusCode,
    ).toBe(401);
  });

  test("creates, lists newest first without raw token, validates constraints, and revokes", async () => {
    const badScopeCombo = await createToken(users.owner, {
      name: "Bad",
      scopes: ["projects:read", "projects:write"],
      projectIds: [latexProjectId],
    });
    expect(badScopeCombo.statusCode).toBe(400);

    const foreignProject = await createToken(users.stranger, {
      name: "Foreign",
      scopes: ["projects:read"],
      projectIds: [latexProjectId],
    });
    expect(foreignProject.statusCode).toBe(404);

    const first = await createToken(users.owner, {
      name: "First token",
      scopes: ["projects:read"],
      expiresInDays: 7,
    });
    expect(first.statusCode, first.body).toBe(201);
    const created1 = first.json<CreatedAccessToken>();
    expect(created1.token.startsWith("bsl_")).toBe(true);
    expect(created1.prefix).toBe(created1.token.slice(0, 12));
    expect(created1.expiresAt).not.toBeNull();
    expect(created1.projectIds).toBeNull();

    const second = await createToken(users.owner, {
      name: "Second token",
      scopes: ["projects:read", "files:write"],
      projectIds: [latexProjectId],
    });
    expect(second.statusCode, second.body).toBe(201);
    const created2 = second.json<CreatedAccessToken>();
    expect(created2.projectIds).toEqual([latexProjectId]);

    const listRes = await reqAs(users.owner, { method: "GET", url: "/api/account/tokens" });
    expect(listRes.statusCode).toBe(200);
    const listed = listRes.json<AccessTokenSummary[]>();
    expect(listed.map((t) => t.id).slice(0, 2)).toEqual([created2.id, created1.id]);
    expect("token" in listed[0]!).toBe(false);

    const strangerRevoke = await reqAs(users.stranger, {
      method: "DELETE",
      url: `/api/account/tokens/${created1.id}`,
    });
    expect(strangerRevoke.statusCode).toBe(204);
    expect(await authenticateMcp(db, `Bearer ${created1.token}`)).not.toBeNull();

    const revoke = await reqAs(users.owner, {
      method: "DELETE",
      url: `/api/account/tokens/${created1.id}`,
    });
    expect(revoke.statusCode).toBe(204);
    const afterRevoke = (
      await reqAs(users.owner, { method: "GET", url: "/api/account/tokens" })
    ).json<AccessTokenSummary[]>();
    expect(afterRevoke.some((t) => t.id === created1.id)).toBe(false);
    expect(await authenticateMcp(db, `Bearer ${created1.token}`)).toBeNull();
  });
});

describe("HTTP /api/mcp endpoint", () => {
  test("enforces Bearer auth, rejects cookies, rejects foreign origin, returns 405 on GET/DELETE", async () => {
    const missing = await app.inject({
      method: "POST",
      url: "/api/mcp",
      payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    });
    expect(missing.statusCode).toBe(401);
    expect(missing.headers["www-authenticate"]).toBe("Bearer");

    const cookieOnly = await reqAs(users.owner, {
      method: "POST",
      url: "/api/mcp",
      payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    });
    expect(cookieOnly.statusCode).toBe(401);
    expect(cookieOnly.headers["www-authenticate"]).toBe("Bearer");

    const badOrigin = await app.inject({
      method: "POST",
      url: "/api/mcp",
      headers: { origin: "https://evil.example" },
      payload: {},
    });
    expect(badOrigin.statusCode).toBe(403);

    const getRes = await app.inject({ method: "GET", url: "/api/mcp" });
    expect(getRes.statusCode).toBe(405);
    expect(getRes.json<{ error: string }>().error).toContain("POST /api/mcp");

    const delRes = await app.inject({ method: "DELETE", url: "/api/mcp" });
    expect(delRes.statusCode).toBe(405);
  });

  test("rejects expired and banned user tokens, accepts valid token and updates lastUsedAt", async () => {
    const validRes = await createToken(users.owner, {
      name: "HTTP test",
      scopes: ["projects:read"],
    });
    const valid = validRes.json<CreatedAccessToken>();

    const initRes = await app.inject({
      method: "POST",
      url: "/api/mcp",
      headers: {
        authorization: `Bearer ${valid.token}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      payload: {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "http-test", version: "1.0.0" },
        },
      },
    });
    expect(initRes.statusCode, initRes.body).toBe(200);
    expect(initRes.body).toContain("backslash");
    expect(initRes.body).toContain("edit_file");

    await vi.waitFor(async () => {
      const [row] = await db
        .select({ lastUsedAt: accessTokens.lastUsedAt })
        .from(accessTokens)
        .where(eq(accessTokens.id, valid.id));
      expect(row?.lastUsedAt).not.toBeNull();
    });

    await db
      .update(accessTokens)
      .set({ expiresAt: new Date(Date.now() - 10_000) })
      .where(eq(accessTokens.id, valid.id));
    const expiredRes = await app.inject({
      method: "POST",
      url: "/api/mcp",
      headers: { authorization: `Bearer ${valid.token}` },
      payload: {},
    });
    expect(expiredRes.statusCode).toBe(401);

    const bannedTok = (
      await createToken(users.banned, { name: "Banned", scopes: ["projects:read"] })
    ).json<CreatedAccessToken>();
    await db.update(user).set({ banned: true }).where(eq(user.id, users.banned.id));
    const bannedRes = await app.inject({
      method: "POST",
      url: "/api/mcp",
      headers: { authorization: `Bearer ${bannedTok.token}` },
      payload: {},
    });
    expect(bannedRes.statusCode).toBe(401);
  });
});

describe("MCP scope, role, and allowlist matrix", () => {
  test("registers only tools, resources, and prompts permitted by token scopes and allowlist", async () => {
    const readOnly = (
      await createToken(users.owner, { name: "RO", scopes: ["projects:read"] })
    ).json<CreatedAccessToken>();
    const ro = await connectAsToken(readOnly.token);
    const roTools = (await ro.client.listTools()).tools.map((t) => t.name).toSorted();
    expect(roTools).toEqual([
      "get_outline",
      "get_project",
      "list_files",
      "list_projects",
      "read_file",
      "search_project",
    ]);
    expect((await ro.client.listResourceTemplates()).resourceTemplates.map((r) => r.name)).toEqual([
      "project-file",
    ]);
    expect(ro.client.getServerCapabilities()?.prompts).toBeUndefined();
    await expect(ro.client.listPrompts()).rejects.toThrow(/Method not found/);
    await ro.close();

    const fullAll = (
      await createToken(users.owner, {
        name: "Full",
        scopes: ["projects:read", "projects:write", "files:write", "compile"],
      })
    ).json<CreatedAccessToken>();
    const full = await connectAsToken(fullAll.token);
    expect((await full.client.listTools()).tools).toHaveLength(14);
    expect(
      (await full.client.listResourceTemplates()).resourceTemplates.map((r) => r.name).toSorted(),
    ).toEqual(["compile-log", "project-file"]);
    expect((await full.client.listPrompts()).prompts.map((p) => p.name)).toEqual([
      "fix-compile-errors",
    ]);
    await full.close();

    const scopedPrincipal: McpPrincipal = {
      user: {
        id: users.owner.id,
        name: users.owner.name,
        email: users.owner.email,
        role: "user",
      },
      tokenId: "synthetic",
      scopes: new Set<AccessTokenScope>(["projects:read", "projects:write", "files:write"]),
      projectIds: new Set([latexProjectId]),
    };
    const scoped = await connectClient(scopedPrincipal);
    const scopedNames = (await scoped.client.listTools()).tools.map((t) => t.name);
    expect(scopedNames).not.toContain("create_project");
    await scoped.close();
  });

  test("enforces viewer vs editor vs stranger roles across read, write, and compile tools", async () => {
    const allScopes: AccessTokenScope[] = ["projects:read", "files:write", "compile"];
    const viewerTok = (
      await createToken(users.viewer, { name: "V", scopes: allScopes })
    ).json<CreatedAccessToken>();
    const editorTok = (
      await createToken(users.editor, { name: "E", scopes: allScopes })
    ).json<CreatedAccessToken>();
    const strangerTok = (
      await createToken(users.stranger, { name: "S", scopes: allScopes })
    ).json<CreatedAccessToken>();

    const viewer = await connectAsToken(viewerTok.token);
    expect(
      isToolError(
        await viewer.client.callTool({
          name: "get_project",
          arguments: { project_id: latexProjectId },
        }),
      ),
    ).toBe(false);
    expect(
      isToolError(
        await viewer.client.callTool({
          name: "read_file",
          arguments: { project_id: latexProjectId, path: "main.tex" },
        }),
      ),
    ).toBe(false);
    const viewerWrite = await viewer.client.callTool({
      name: "edit_file",
      arguments: {
        project_id: latexProjectId,
        path: "main.tex",
        edits: [{ old_string: "Hello world.", new_string: "Hacked." }],
      },
    });
    expect(isToolError(viewerWrite)).toBe(true);
    expect(callText(viewerWrite)).toMatch(/editor access/);
    expect(
      isToolError(
        await viewer.client.callTool({
          name: "compile",
          arguments: { project_id: latexProjectId },
        }),
      ),
    ).toBe(false);
    await viewer.close();

    const stranger = await connectAsToken(strangerTok.token);
    const strangerGet = await stranger.client.callTool({
      name: "get_project",
      arguments: { project_id: latexProjectId },
    });
    expect(isToolError(strangerGet)).toBe(true);
    expect(callText(strangerGet)).toMatch(/not found/i);
    await expect(
      stranger.client.readResource({
        uri: `backslash://projects/${latexProjectId}/files/main.tex`,
      }),
    ).rejects.toThrow();
    await stranger.close();

    const editor = await connectAsToken(editorTok.token);
    const editRes = await editor.client.callTool({
      name: "edit_file",
      arguments: {
        project_id: latexProjectId,
        path: "main.tex",
        edits: [{ old_string: "Hello world.", new_string: "Hello editor." }],
      },
    });
    expect(isToolError(editRes)).toBe(false);
    expect(callText(editRes)).toMatch(/^ok \| main\.tex \| v:[a-f0-9]{12} \| applied:1$/);
    await editor.close();
  });

  test("projectIds allowlist restricts listing, tools, and resources to allowed projects only", async () => {
    const scopedTok = (
      await createToken(users.owner, {
        name: "Only Thesis",
        scopes: ["projects:read", "files:write", "compile"],
        projectIds: [latexProjectId],
      })
    ).json<CreatedAccessToken>();
    const conn = await connectAsToken(scopedTok.token);

    const listed = callText(await conn.client.callTool({ name: "list_projects", arguments: {} }));
    expect(listed).toContain(latexProjectId);
    expect(listed).not.toContain(secondProjectId);

    const denied = await conn.client.callTool({
      name: "get_project",
      arguments: { project_id: secondProjectId },
    });
    expect(isToolError(denied)).toBe(true);
    expect(callText(denied)).toMatch(/not allowed|not found/i);

    const resources = (await conn.client.listResources()).resources.map((r) => r.uri);
    expect(resources.some((u) => u.includes(latexProjectId))).toBe(true);
    expect(resources.some((u) => u.includes(secondProjectId))).toBe(false);
    await expect(
      conn.client.readResource({
        uri: `backslash://projects/${secondProjectId}/files/main.tex`,
      }),
    ).rejects.toThrow();
    await conn.close();
  });
});

describe("MCP tools, resources, and prompt flows", () => {
  test("full file, project, outline, search, compile, resource, and prompt workflows", async () => {
    const tok = (
      await createToken(users.owner, {
        name: "Full Flow",
        scopes: ["projects:read", "projects:write", "files:write", "compile"],
      })
    ).json<CreatedAccessToken>();
    const { client, close } = await connectAsToken(tok.token);

    try {
      const created = await client.callTool({
        name: "create_project",
        arguments: { name: "MCP Created", type: "markdown" },
      });
      expect(isToolError(created)).toBe(false);
      expect(callText(created)).toContain("type:markdown");

      const mdInfo = callText(
        await client.callTool({
          name: "get_project",
          arguments: { project_id: markdownProjectId },
        }),
      );
      expect(mdInfo).toContain("type: markdown");
      expect(mdInfo).toContain("style: default");
      expect(mdInfo).toContain("mainFile: README.md");

      const filesText = callText(
        await client.callTool({
          name: "list_files",
          arguments: { project_id: latexProjectId },
        }),
      );
      expect(filesText).toContain("main.tex | text");
      expect(filesText).toContain("| main");
      expect(filesText).toContain("chapters/ch1.tex | text");
      expect(filesText).toContain("img/fig.png | uploaded | 14B");
      expect(filesText).toContain("empty-dir/ | folder");

      const prefixed = callText(
        await client.callTool({
          name: "list_files",
          arguments: { project_id: latexProjectId, prefix: "chapters/" },
        }),
      );
      expect(prefixed).toContain("chapters/ch1.tex");
      expect(prefixed).not.toContain("main.tex");

      const readSlice = callText(
        await client.callTool({
          name: "read_file",
          arguments: { project_id: latexProjectId, path: "chapters/ch1.tex", offset: 2, limit: 2 },
        }),
      );
      expect(readSlice).toMatch(/^chapters\/ch1\.tex \| lines 2-3\/6 \| v:[a-f0-9]{12}/);
      expect(readSlice).toContain("2: First line.");
      expect(readSlice).toContain("3: Second line.");
      expect(readSlice).toContain("offset: 4");

      const readBlob = await client.callTool({
        name: "read_file",
        arguments: { project_id: latexProjectId, path: "img/fig.png" },
      });
      expect(isToolError(readBlob)).toBe(false);
      expect(callText(readBlob)).toContain("img/fig.png | uploaded | 14B");

      const searchText = callText(
        await client.callTool({
          name: "search_project",
          arguments: {
            project_id: latexProjectId,
            query: "Second|Third",
            regex: true,
            glob: "chapters/*.tex",
            context_lines: 1,
          },
        }),
      );
      expect(searchText).toContain("chapters/ch1.tex:");
      expect(searchText).toContain("2- First line.");
      expect(searchText).toContain("3: Second line.");
      expect(searchText).toContain("4: Third line.");

      const badRegex = await client.callTool({
        name: "search_project",
        arguments: { project_id: latexProjectId, query: "[unclosed", regex: true },
      });
      expect(isToolError(badRegex)).toBe(true);
      expect(callText(badRegex)).toMatch(/Invalid regex/);

      const latexOutline = callText(
        await client.callTool({
          name: "get_outline",
          arguments: { project_id: latexProjectId },
        }),
      );
      expect(latexOutline).toContain("Introduction (main.tex:3)");
      expect(latexOutline).toContain("  Background (chapters/ch1.tex:1)");

      const mdOutline = callText(
        await client.callTool({
          name: "get_outline",
          arguments: { project_id: markdownProjectId },
        }),
      );
      expect(mdOutline).toContain("Intro (README.md:1)");
      expect(mdOutline).toContain("  Details (README.md:3)");

      const writeNew = await client.callTool({
        name: "write_file",
        arguments: {
          project_id: latexProjectId,
          path: "chapters/ch2.tex",
          content: "\\section{Two}\nAlpha beta alpha.\n",
        },
      });
      expect(isToolError(writeNew)).toBe(false);
      const vMatch = /v:([a-f0-9]{12})/.exec(callText(writeNew));
      expect(vMatch).not.toBeNull();
      const ch2Ver = vMatch![1]!;

      const overwriteBlocked = await client.callTool({
        name: "write_file",
        arguments: { project_id: latexProjectId, path: "chapters/ch2.tex", content: "new" },
      });
      expect(isToolError(overwriteBlocked)).toBe(true);
      expect(callText(overwriteBlocked)).toMatch(/expected_version/);

      const overwriteOk = await client.callTool({
        name: "write_file",
        arguments: {
          project_id: latexProjectId,
          path: "chapters/ch2.tex",
          content: "\\section{Two}\nfoo and foo\n",
          expected_version: ch2Ver,
        },
      });
      expect(isToolError(overwriteOk)).toBe(false);

      const editAll = await client.callTool({
        name: "edit_file",
        arguments: {
          project_id: latexProjectId,
          path: "chapters/ch2.tex",
          edits: [{ old_string: "foo", new_string: "bar", replace_all: true }],
        },
      });
      expect(isToolError(editAll)).toBe(false);
      expect(
        callText(
          await client.callTool({
            name: "read_file",
            arguments: { project_id: latexProjectId, path: "chapters/ch2.tex" },
          }),
        ),
      ).toContain("2: bar and bar");

      expect(
        callText(
          await client.callTool({
            name: "move_path",
            arguments: {
              project_id: latexProjectId,
              from: "chapters/ch2.tex",
              to: "chapters/renamed.tex",
            },
          }),
        ),
      ).toBe("ok | moved chapters/ch2.tex -> chapters/renamed.tex");

      expect(
        callText(
          await client.callTool({
            name: "set_main_file",
            arguments: { project_id: latexProjectId, path: "chapters/renamed.tex" },
          }),
        ),
      ).toBe("ok | mainFile: chapters/renamed.tex");

      const badMain = await client.callTool({
        name: "set_main_file",
        arguments: { project_id: latexProjectId, path: "img/fig.png" },
      });
      expect(isToolError(badMain)).toBe(true);

      await client.callTool({
        name: "set_main_file",
        arguments: { project_id: latexProjectId, path: "main.tex" },
      });
      expect(
        callText(
          await client.callTool({
            name: "delete_file",
            arguments: { project_id: latexProjectId, path: "chapters/renamed.tex" },
          }),
        ),
      ).toBe("ok | deleted chapters/renamed.tex");

      const mdCompile = await client.callTool({
        name: "compile",
        arguments: { project_id: markdownProjectId },
      });
      expect(isToolError(mdCompile)).toBe(true);
      expect(callText(mdCompile)).toMatch(/Markdown/);

      const progressEvents: number[] = [];
      const compileOk = await client.callTool(
        { name: "compile", arguments: { project_id: latexProjectId } },
        undefined,
        {
          onprogress: (p) => void progressEvents.push(p.progress),
        },
      );
      expect(isToolError(compileOk)).toBe(false);
      const compileOkText = callText(compileOk);
      expect(compileOkText).toContain("outcome: success");
      expect(compileOkText).toContain(`open:http://localhost:5173/projects/${latexProjectId}`);
      expect(progressEvents.length).toBeGreaterThan(0);

      const noLogResult = callText(
        await client.callTool({
          name: "get_compile_result",
          arguments: { project_id: latexProjectId },
        }),
      );
      expect(noLogResult).toContain("outcome: success");
      expect(noLogResult).not.toContain("This is pdfTeX");

      const withLogResult = callText(
        await client.callTool({
          name: "get_compile_result",
          arguments: { project_id: latexProjectId, log: { grep: "pdfTeX" } },
        }),
      );
      expect(withLogResult).toContain("1: This is pdfTeX");

      const fileRes = await client.readResource({
        uri: `backslash://projects/${latexProjectId}/files/chapters/ch1.tex`,
      });
      expect(
        fileRes.contents[0] && "text" in fileRes.contents[0] ? fileRes.contents[0].text : "",
      ).toContain("Second line.");

      const logRes = await client.readResource({
        uri: `backslash://projects/${latexProjectId}/compile-log`,
      });
      expect(
        logRes.contents[0] && "text" in logRes.contents[0] ? logRes.contents[0].text : "",
      ).toContain("Output written on output.pdf");

      nextCompileOutcome = async () => ({
        status: "error",
        log: "! Undefined control sequence.\nl.3 Second line.\n",
        errors: [
          {
            file: "chapters/ch1.tex",
            line: 3,
            message: "Undefined control sequence",
          },
        ],
      });

      const compileErr = await client.callTool({
        name: "compile",
        arguments: { project_id: latexProjectId },
      });
      expect(isToolError(compileErr)).toBe(false);
      const errText = callText(compileErr);
      expect(errText).toContain("outcome: error");
      expect(errText).toContain("chapters/ch1.tex:3: Undefined control sequence");
      expect(errText).toContain("> 3: Second line.");

      const prompt = await client.getPrompt({
        name: "fix-compile-errors",
        arguments: { project_id: latexProjectId },
      });
      const promptContent = prompt.messages[0]?.content;
      const promptText = promptContent && promptContent.type === "text" ? promptContent.text : "";
      expect(promptText).toContain("chapters/ch1.tex:3: Undefined control sequence");
      expect(promptText).toContain("> 3: Second line.");
      expect(promptText).toContain("1: \\subsection{Background}");
      expect(promptText).toContain("5: Fourth line.");
    } finally {
      await close();
    }
  });

  test("enforces project quota on create_project and returns actionable isError", async () => {
    const capped = await signUp("capped");
    const cappedTok = (
      await createToken(capped, { name: "Create", scopes: ["projects:write"] })
    ).json<CreatedAccessToken>();
    const cappedServer = buildMcpServer((await authenticateMcp(db, `Bearer ${cappedTok.token}`))!, {
      ...mcpDeps,
      quotas: { projectsPerUser: 1, storagePerUser: 1024 * 1024 },
    });
    const client = new Client({ name: "quota-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([cappedServer.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const first = await client.callTool({ name: "create_project", arguments: { name: "One" } });
      expect(isToolError(first)).toBe(false);
      expect(callText(first)).toContain("main:main.tex");
      const second = await client.callTool({ name: "create_project", arguments: { name: "Two" } });
      expect(isToolError(second)).toBe(true);
      expect(callText(second)).toMatch(/at most 1 projects/);
    } finally {
      await client.close();
      await cappedServer.close();
    }
  });
});
