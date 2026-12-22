import { accessTokens, createDb, projects, runMigrations, user } from "@backslash/db";
import { createAuth } from "@backslash/db/auth";
import type {
  AccessTokenScope,
  AccessTokenSummary,
  CompileRequest,
  CompileResult,
  CreatedAccessToken,
  PdfInspectRequest,
  PdfInspectResult,
  ProjectType,
} from "@backslash/shared";
import {
  createBlobFile,
  createFile,
  createFolder,
  listFiles,
  seedProject,
  writeBuild,
} from "@backslash/shared/doc";
import { applyOps, DocOpError } from "@backslash/shared/doc-ops";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { eq } from "drizzle-orm";
import type { FastifyInstance, InjectOptions } from "fastify";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, test, vi } from "vite-plus/test";
import * as Y from "yjs";
import * as z from "zod";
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
import { queuePdfBackend, type PdfInspectBackend } from "../src/features/compile/pdf.backend.ts";
import { authenticateMcp, type McpPrincipal } from "../src/features/mcp/mcp.auth.ts";
import { ALL_TOOLS, buildMcpServer } from "../src/features/mcp/mcp.registry.ts";
import { renderMcpSetupMarkdown } from "../src/features/mcp/mcp.setup.ts";
import type { McpDeps } from "../src/features/mcp/mcp.tool.ts";
import { memoryRateLimits } from "../src/lib/rate-limit.ts";

const DB_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://backslash:backslash@127.0.0.1:5432/backslash_test";
const { db, pool } = createDb(DB_URL);

const docs = new Map<string, Y.Doc>();
const compileLogs = memoryCompileLogs();
const rateLimits = memoryRateLimits();
let blobDir: string;
let pdfCacheDir: string;
let app: FastifyInstance;
let mcpDeps: McpDeps;

let nextPdfInspect: (request: PdfInspectRequest) => Promise<PdfInspectResult> = async () => ({
  kind: "error",
  message: "PDF inspection not configured",
});

const pdfBackend: PdfInspectBackend = {
  inspect: (request) => nextPdfInspect(request),
  cachePath: (cacheFile) => join(pdfCacheDir, cacheFile),
};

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

const ToolContentBlock = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("image"), data: z.string(), mimeType: z.string() }),
]);

const ToolResultShape = z.object({
  isError: z.boolean().optional(),
  content: z.array(ToolContentBlock).default([]),
});

function callContent(result: Awaited<ReturnType<Client["callTool"]>>) {
  return ToolResultShape.parse(result).content;
}

function callText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  return callContent(result)
    .flatMap((item) => (item.type === "text" ? [item.text] : []))
    .join("\n");
}

function isToolError(result: Awaited<ReturnType<Client["callTool"]>>): boolean {
  return Boolean(ToolResultShape.parse(result).isError);
}

beforeAll(async () => {
  await runMigrations(pool);
  blobDir = await mkdtemp(join(tmpdir(), "blobs-mcp-"));
  pdfCacheDir = await mkdtemp(join(tmpdir(), "pdf-cache-mcp-"));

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
    pdf: pdfBackend,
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
    pdf: pdfBackend,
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
  await rm(pdfCacheDir, { recursive: true, force: true });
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
    expect((await full.client.listTools()).tools).toHaveLength(19);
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
    expect(scopedNames).not.toContain("duplicate_project");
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
      expect(searchText).toBe(
        [
          "chapters/ch1.tex:",
          "  2- First line.",
          "  3: Second line.",
          "  4: Third line.",
          "  5- Fourth line.",
        ].join("\n"),
      );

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

      const grepWithOffset = callText(
        await client.callTool({
          name: "get_compile_result",
          arguments: { project_id: latexProjectId, log: { grep: "output.pdf", offset: 2 } },
        }),
      );
      expect(grepWithOffset).toContain("3: Output written on output.pdf");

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

      const bigLogLines = Array.from({ length: 40 }, (_, i) => `L${i + 1} ${"x".repeat(1200)}`);
      nextCompileOutcome = async () => ({
        status: "success",
        log: bigLogLines.join("\n"),
        errors: [],
      });
      await client.callTool({
        name: "compile",
        arguments: { project_id: latexProjectId },
      });
      const truncatedLog = callText(
        await client.callTool({
          name: "get_compile_result",
          arguments: { project_id: latexProjectId, log: { offset: 1, limit: 40 } },
        }),
      );
      expect(truncatedLog).toContain("... [log output truncated at 32KB]");
      const headerMatch = /lines 1-(\d+)\/40/.exec(truncatedLog);
      expect(headerMatch).not.toBeNull();
      const reportedLast = Number(headerMatch![1]);
      expect(truncatedLog).toContain(`\n${reportedLast}: L${reportedLast} `);
      expect(truncatedLog).not.toContain(`\n${reportedLast + 1}: L${reportedLast + 1} `);

      nextCompileOutcome = async () => ({
        status: "success",
        log: `HUGE ${"y".repeat(40 * 1024)}`,
        errors: [],
      });
      await client.callTool({
        name: "compile",
        arguments: { project_id: latexProjectId },
      });
      const hugeSingleLine = callText(
        await client.callTool({
          name: "get_compile_result",
          arguments: { project_id: latexProjectId, log: { offset: 1, limit: 1 } },
        }),
      );
      expect(hugeSingleLine).toContain("... [log output truncated at 32KB]");
      expect(Buffer.byteLength(hugeSingleLine, "utf8")).toBeLessThan(34 * 1024);

      nextCompileOutcome = async () => {
        throw new Error("simulated backend failure");
      };
      await client.callTool({
        name: "compile",
        arguments: { project_id: latexProjectId },
      });
      const staleLogResult = callText(
        await client.callTool({
          name: "get_compile_result",
          arguments: { project_id: latexProjectId, log: {} },
        }),
      );
      expect(staleLogResult).toContain("log: unavailable");
      expect(staleLogResult).not.toContain("HUGE ");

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

describe("MCP v1.1 tools: PDF inspection, SyncTeX, duplicate_project, set_markdown_style", () => {
  test("render_pdf_page returns text + image blocks, rejects markdown and missing PDF", async () => {
    const tok = (
      await createToken(users.owner, { name: "PDF Render", scopes: ["compile"] })
    ).json<CreatedAccessToken>();
    const { client, close } = await connectAsToken(tok.token);

    try {
      const mdRes = await client.callTool({
        name: "render_pdf_page",
        arguments: { project_id: markdownProjectId },
      });
      expect(isToolError(mdRes)).toBe(true);
      expect(callText(mdRes)).toMatch(/Markdown/);

      const noPdfRes = await client.callTool({
        name: "render_pdf_page",
        arguments: { project_id: secondProjectId },
      });
      expect(isToolError(noPdfRes)).toBe(true);
      expect(callText(noPdfRes)).toMatch(/No compiled PDF/);

      const fakePdfHash = "a".repeat(64);
      const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
      const cacheFile = `pdf-${fakePdfHash}/p1-150.png`;
      await mkdir(join(pdfCacheDir, `pdf-${fakePdfHash}`), { recursive: true });
      await writeFile(join(pdfCacheDir, cacheFile), pngBytes);
      await db
        .update(projects)
        .set({ pdfHash: fakePdfHash })
        .where(eq(projects.id, latexProjectId));

      nextPdfInspect = async (req) => {
        expect(req).toEqual({ kind: "render", pdfHash: fakePdfHash, page: 1, dpi: 150 });
        return { kind: "render", page: 1, totalPages: 3, cacheFile, size: pngBytes.length };
      };

      const okRes = await client.callTool({
        name: "render_pdf_page",
        arguments: { project_id: latexProjectId, page: 1, dpi: 150 },
      });
      expect(isToolError(okRes)).toBe(false);
      const blocks = callContent(okRes);
      expect(blocks).toHaveLength(2);
      expect(blocks[0]).toEqual({
        type: "text",
        text: `pdf page 1/3 | dpi:150 | ${pngBytes.length}B`,
      });
      expect(blocks[1]).toEqual({
        type: "image",
        mimeType: "image/png",
        data: pngBytes.toString("base64"),
      });

      nextPdfInspect = async () => ({
        kind: "error",
        message: "Page 99 out of range (PDF has 3 pages)",
      });
      const errRes = await client.callTool({
        name: "render_pdf_page",
        arguments: { project_id: latexProjectId, page: 99 },
      });
      expect(isToolError(errRes)).toBe(true);
      expect(callText(errRes)).toContain("Page 99 out of range");
    } finally {
      await close();
    }
  });

  test("extract_pdf_text enforces page span cap, extracts text, and truncates past 32KB", async () => {
    const tok = (
      await createToken(users.owner, { name: "PDF Text", scopes: ["compile"] })
    ).json<CreatedAccessToken>();
    const { client, close } = await connectAsToken(tok.token);

    try {
      const mdRes = await client.callTool({
        name: "extract_pdf_text",
        arguments: { project_id: markdownProjectId },
      });
      expect(isToolError(mdRes)).toBe(true);
      expect(callText(mdRes)).toMatch(/Markdown/);

      const noPdfRes = await client.callTool({
        name: "extract_pdf_text",
        arguments: { project_id: secondProjectId },
      });
      expect(isToolError(noPdfRes)).toBe(true);
      expect(callText(noPdfRes)).toMatch(/No compiled PDF/);

      const fakePdfHash = "b".repeat(64);
      await db
        .update(projects)
        .set({ pdfHash: fakePdfHash })
        .where(eq(projects.id, latexProjectId));

      const inverted = await client.callTool({
        name: "extract_pdf_text",
        arguments: { project_id: latexProjectId, from_page: 5, to_page: 3 },
      });
      expect(isToolError(inverted)).toBe(true);
      expect(callText(inverted)).toMatch(/greater than or equal/);

      const tooWide = await client.callTool({
        name: "extract_pdf_text",
        arguments: { project_id: latexProjectId, from_page: 1, to_page: 21 },
      });
      expect(isToolError(tooWide)).toBe(true);
      expect(callText(tooWide)).toMatch(/20 pages/);

      nextPdfInspect = async (req) => {
        expect(req).toEqual({ kind: "text", pdfHash: fakePdfHash, fromPage: 2, toPage: 4 });
        return {
          kind: "text",
          totalPages: 10,
          fromPage: 2,
          toPage: 4,
          text: "Abstract\nSome extracted PDF text.",
          truncated: false,
        };
      };

      const extracted = await client.callTool({
        name: "extract_pdf_text",
        arguments: { project_id: latexProjectId, from_page: 2, to_page: 4 },
      });
      expect(isToolError(extracted)).toBe(false);
      expect(callText(extracted)).toBe(
        "pdf text | pages 2-4/10\nAbstract\nSome extracted PDF text.",
      );

      nextPdfInspect = async () => ({
        kind: "text",
        totalPages: 10,
        fromPage: 1,
        toPage: 5,
        text: "x".repeat(40 * 1024),
        truncated: false,
      });

      const big = await client.callTool({
        name: "extract_pdf_text",
        arguments: { project_id: latexProjectId },
      });
      expect(isToolError(big)).toBe(false);
      const bigText = callText(big);
      expect(bigText).toContain("pdf text | pages 1-5/10");
      expect(bigText).toContain("truncated at 32KB");
      expect(bigText).toContain("from_page: 6");
    } finally {
      await close();
    }
  });

  test("synctex_lookup supports forward and inverse lookups with real gzipped SyncTeX", async () => {
    const tok = (
      await createToken(users.owner, { name: "SyncTeX", scopes: ["compile"] })
    ).json<CreatedAccessToken>();
    const { client, close } = await connectAsToken(tok.token);

    try {
      const noSynctex = await client.callTool({
        name: "synctex_lookup",
        arguments: {
          project_id: secondProjectId,
          direction: "forward",
          path: "main.tex",
          line: 1,
        },
      });
      expect(isToolError(noSynctex)).toBe(true);
      expect(callText(noSynctex)).toMatch(/No SyncTeX/);

      const synctexText = [
        "SyncTeX Version:1",
        "Input:1:/work/main.tex",
        "Unit:1",
        "Magnification:1000",
        "{1",
        "(1,4:6578176,13156352:13156352,657818,131564",
        ")",
        "}",
        "Postamble:",
      ].join("\n");
      const gz = gzipSync(Buffer.from(synctexText, "utf8"));
      const synctexHash = createHash("sha256").update(gz).digest("hex");
      await writeFile(join(blobDir, synctexHash), gz);
      await db.update(projects).set({ synctexHash }).where(eq(projects.id, latexProjectId));

      const forward = await client.callTool({
        name: "synctex_lookup",
        arguments: {
          project_id: latexProjectId,
          direction: "forward",
          path: "main.tex",
          line: 4,
        },
      });
      expect(isToolError(forward)).toBe(false);
      expect(callText(forward)).toBe("page:1 | rects:100.0,190.0-300.0,202.0");

      const missingFile = await client.callTool({
        name: "synctex_lookup",
        arguments: {
          project_id: latexProjectId,
          direction: "forward",
          path: "unknown.tex",
          line: 1,
        },
      });
      expect(isToolError(missingFile)).toBe(true);
      expect(callText(missingFile)).toContain("No PDF location found");

      const inverse = await client.callTool({
        name: "synctex_lookup",
        arguments: {
          project_id: latexProjectId,
          direction: "inverse",
          page: 1,
          x: 150,
          y: 195,
        },
      });
      expect(isToolError(inverse)).toBe(false);
      const invText = callText(inverse);
      expect(invText).toContain("main.tex:4");
      expect(invText).toContain("  3: \\section{Introduction}");
      expect(invText).toContain("> 4: Hello editor.");
      expect(invText).toContain("  5: \\input{chapters/ch1}");
    } finally {
      await close();
    }
  });

  test("duplicate_project copies project, enforces project quota, and hides from allowlisted tokens", async () => {
    const dupUser = await signUp("duplicator");
    const srcProject = await createProject(dupUser, "Source Paper", "latex");
    const tok = (
      await createToken(dupUser, {
        name: "Dup All",
        scopes: ["projects:read", "projects:write"],
      })
    ).json<CreatedAccessToken>();
    const principal = (await authenticateMcp(db, `Bearer ${tok.token}`))!;

    const server = buildMcpServer(principal, {
      ...mcpDeps,
      quotas: { projectsPerUser: 2, storagePerUser: 1024 * 1024 },
    });
    const client = new Client({ name: "dup-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const ok = await client.callTool({
        name: "duplicate_project",
        arguments: { project_id: srcProject, name: "Copied Paper" },
      });
      expect(isToolError(ok)).toBe(false);
      const okText = callText(ok);
      expect(okText).toContain("type:latex");
      expect(okText).toContain("main:main.tex");
      expect(okText).toContain("name:Copied Paper");
      expect(okText).toContain("open:http://localhost:5173/projects/");

      const overQuota = await client.callTool({
        name: "duplicate_project",
        arguments: { project_id: srcProject, name: "Third Paper" },
      });
      expect(isToolError(overQuota)).toBe(true);
      expect(callText(overQuota)).toMatch(/at most 2 projects/);
    } finally {
      await client.close();
      await server.close();
    }
  });

  test("set_markdown_style updates style/sheet, clears style_sheet, and rejects LaTeX projects", async () => {
    const tok = (
      await createToken(users.owner, {
        name: "Style",
        scopes: ["projects:read", "files:write"],
      })
    ).json<CreatedAccessToken>();
    const { client, close } = await connectAsToken(tok.token);

    try {
      const emptyArgs = await client.callTool({
        name: "set_markdown_style",
        arguments: { project_id: markdownProjectId },
      });
      expect(isToolError(emptyArgs)).toBe(true);

      const onLatex = await client.callTool({
        name: "set_markdown_style",
        arguments: { project_id: latexProjectId, style: "serif" },
      });
      expect(isToolError(onLatex)).toBe(true);
      expect(callText(onLatex)).toMatch(/Markdown/);

      const cssWrite = await client.callTool({
        name: "write_file",
        arguments: {
          project_id: markdownProjectId,
          path: "theme.css",
          content: "body { color: navy; }\n",
        },
      });
      expect(isToolError(cssWrite)).toBe(false);

      const setBoth = await client.callTool({
        name: "set_markdown_style",
        arguments: { project_id: markdownProjectId, style: "serif", style_sheet: "theme.css" },
      });
      expect(isToolError(setBoth)).toBe(false);
      expect(callText(setBoth)).toBe("ok | style:serif | style_sheet:theme.css");

      const info1 = callText(
        await client.callTool({
          name: "get_project",
          arguments: { project_id: markdownProjectId },
        }),
      );
      expect(info1).toContain("style: serif | styleSheet: theme.css");

      const clearSheet = await client.callTool({
        name: "set_markdown_style",
        arguments: { project_id: markdownProjectId, style_sheet: null },
      });
      expect(isToolError(clearSheet)).toBe(false);
      expect(callText(clearSheet)).toBe("ok | style_sheet:none");

      const info2 = callText(
        await client.callTool({
          name: "get_project",
          arguments: { project_id: markdownProjectId },
        }),
      );
      expect(info2).toContain("style: serif");
      expect(info2).not.toContain("styleSheet:");
    } finally {
      await close();
    }
  });
});

describe("queuePdfBackend fast disk cache and timeout", () => {
  test("returns cached render without enqueueing a job, and handles timeout cleanly", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pdf-backend-cache-"));
    try {
      const pdfHash = "c".repeat(64);
      const cacheDir = join(dir, `pdf-${pdfHash}`);
      await mkdir(cacheDir, { recursive: true });
      const png = Buffer.from("cached-png");
      await writeFile(join(cacheDir, "p2-120.png"), png);
      await writeFile(join(cacheDir, "pages.txt"), "5\n");

      const remove = vi.fn(async () => {});
      const add = vi.fn(async () => ({
        waitUntilFinished: async () => {
          throw new Error("Job wait timed out before finishing");
        },
        getState: async () => "waiting",
        remove,
      }));
      const events: Parameters<typeof queuePdfBackend>[1] = Object.create(null);
      const backend = queuePdfBackend({ add }, events, dir);
      const cached = await backend.inspect({ kind: "render", pdfHash, page: 2, dpi: 120 });
      expect(cached).toEqual({
        kind: "render",
        page: 2,
        totalPages: 5,
        cacheFile: `pdf-${pdfHash}/p2-120.png`,
        size: png.length,
      });
      expect(add).not.toHaveBeenCalled();
      expect(backend.cachePath(`pdf-${pdfHash}/p2-120.png`)).toBe(join(cacheDir, "p2-120.png"));

      const timedOut = await backend.inspect({ kind: "render", pdfHash, page: 3, dpi: 120 });
      expect(timedOut).toEqual({ kind: "error", message: "PDF inspection timed out" });
      expect(add).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledTimes(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("HTTP PUT /api/mcp/projects/:id/files/*", () => {
  test("enforces auth, scope, role, allowlist, path validation, conflict, storage quota, and puts blob in doc", async () => {
    const readOnlyTok = (
      await createToken(users.owner, { name: "RO Upload", scopes: ["projects:read"] })
    ).json<CreatedAccessToken>();
    const viewerTok = (
      await createToken(users.viewer, { name: "Viewer Upload", scopes: ["files:write"] })
    ).json<CreatedAccessToken>();
    const scopedTok = (
      await createToken(users.owner, {
        name: "Scoped Upload",
        scopes: ["files:write"],
        projectIds: [latexProjectId],
      })
    ).json<CreatedAccessToken>();
    const ownerTok = (
      await createToken(users.owner, { name: "Owner Upload", scopes: ["files:write"] })
    ).json<CreatedAccessToken>();

    const noAuth = await app.inject({
      method: "PUT",
      url: `/api/mcp/projects/${latexProjectId}/files/img/new.png`,
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from("abc"),
    });
    expect(noAuth.statusCode).toBe(401);
    expect(noAuth.headers["www-authenticate"]).toBe("Bearer");

    const noScope = await app.inject({
      method: "PUT",
      url: `/api/mcp/projects/${latexProjectId}/files/img/new.png`,
      headers: {
        authorization: `Bearer ${readOnlyTok.token}`,
        "content-type": "application/octet-stream",
      },
      payload: Buffer.from("abc"),
    });
    expect(noScope.statusCode).toBe(403);

    const viewerRes = await app.inject({
      method: "PUT",
      url: `/api/mcp/projects/${latexProjectId}/files/img/new.png`,
      headers: {
        authorization: `Bearer ${viewerTok.token}`,
        "content-type": "application/octet-stream",
      },
      payload: Buffer.from("abc"),
    });
    expect(viewerRes.statusCode).toBe(403);

    const allowlistRes = await app.inject({
      method: "PUT",
      url: `/api/mcp/projects/${secondProjectId}/files/img/new.png`,
      headers: {
        authorization: `Bearer ${scopedTok.token}`,
        "content-type": "application/octet-stream",
      },
      payload: Buffer.from("abc"),
    });
    expect(allowlistRes.statusCode).toBe(404);

    const badPath = await app.inject({
      method: "PUT",
      url: `/api/mcp/projects/${latexProjectId}/files/img/.hidden.png`,
      headers: {
        authorization: `Bearer ${ownerTok.token}`,
        "content-type": "application/octet-stream",
      },
      payload: Buffer.from("abc"),
    });
    expect(badPath.statusCode).toBe(400);

    const badEncoded = await app.inject({
      method: "PUT",
      url: `/api/mcp/projects/${latexProjectId}/files/img/bad%20name.png`,
      headers: {
        authorization: `Bearer ${ownerTok.token}`,
        "content-type": "application/octet-stream",
      },
      payload: Buffer.from("abc"),
    });
    expect(badEncoded.statusCode).toBe(400);

    const wrongType = await app.inject({
      method: "PUT",
      url: `/api/mcp/projects/${latexProjectId}/files/img/new.png`,
      headers: {
        authorization: `Bearer ${ownerTok.token}`,
        "content-type": "application/json",
      },
      payload: { hello: "world" },
    });
    expect(wrongType.statusCode).toBe(415);

    const textConflict = await app.inject({
      method: "PUT",
      url: `/api/mcp/projects/${latexProjectId}/files/main.tex`,
      headers: {
        authorization: `Bearer ${ownerTok.token}`,
        "content-type": "application/octet-stream",
      },
      payload: Buffer.from("binary-bytes"),
    });
    expect(textConflict.statusCode).toBe(409);

    const overQuota = await app.inject({
      method: "PUT",
      url: `/api/mcp/projects/${latexProjectId}/files/img/huge.bin`,
      headers: {
        authorization: `Bearer ${ownerTok.token}`,
        "content-type": "application/octet-stream",
      },
      payload: Buffer.alloc(1024 * 1024 + 100, 7),
    });
    expect(overQuota.statusCode).toBe(413);

    const payload = Buffer.from("png-image-content-v1");
    const expectedHash = createHash("sha256").update(payload).digest("hex");
    const okRes = await app.inject({
      method: "PUT",
      url: `/api/mcp/projects/${latexProjectId}/files/figures/chart.png`,
      headers: {
        authorization: `Bearer ${ownerTok.token}`,
        "content-type": "application/octet-stream",
      },
      payload,
    });
    expect(okRes.statusCode, okRes.body).toBe(200);
    expect(okRes.json()).toEqual({
      ok: true,
      path: "figures/chart.png",
      hash: expectedHash,
      size: payload.length,
    });

    const docFiles = listFiles(docs.get(latexProjectId)!);
    const uploaded = docFiles.find((f) => f.path === "figures/chart.png");
    expect(uploaded).toBeDefined();
    expect(uploaded?.kind).toBe("blob");
    if (uploaded?.kind === "blob") {
      expect(uploaded.hash).toBe(expectedHash);
      expect(uploaded.size).toBe(payload.length);
    }
  });

  test("GET /api/mcp/setup.md serves public agent setup instructions without leaking tokens", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/mcp/setup.md",
      remoteAddress: "10.50.99.1",
    });

    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers["content-type"]).toContain("text/markdown");
    expect(res.headers["cache-control"]).toContain("max-age=");
    expect(res.body).toContain("# Backslash MCP Setup");
    expect(res.body).toContain("http://localhost:5173/api/mcp");
    expect(res.body).toContain(
      "PUT http://localhost:5173/api/mcp/projects/<project_id>/files/<path>",
    );
    expect(res.body).toContain("claude mcp add");
    expect(res.body).toContain("[mcp_servers.backslash]");
    expect(res.body).toContain("~/.cursor/mcp.json");
    expect(res.body).toContain(".vscode/mcp.json");
    expect(res.body).not.toMatch(/bsl_[0-9a-f]{16,}/);

    for (const tool of ALL_TOOLS) {
      expect(res.body).toContain(`\`${tool.name}\``);
    }

    const normalized = renderMcpSetupMarkdown("https://latex.example.com///", ALL_TOOLS);
    expect(normalized).toContain("https://latex.example.com/api/mcp");
    expect(normalized).not.toContain("com//api");
  });
});
