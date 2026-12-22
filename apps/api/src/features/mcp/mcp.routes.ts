import { getProjectType } from "@backslash/db";
import { FilePath, MAX_BLOB_SIZE, ProjectId, type UploadedBlob } from "@backslash/shared";
import { DocOpError } from "@backslash/shared/doc-ops";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { FastifyInstance } from "fastify";
import { Readable } from "node:stream";
import * as z from "zod";
import { authorizeProject } from "../../lib/access.ts";
import { consumeRateLimit, rateLimit } from "../../lib/rate-limit.ts";
import { MB } from "../../lib/usage.ts";
import { registerBlob } from "../blobs/blob.service.ts";
import { BlobTooLargeError, storeBlob } from "../blobs/blob.store.ts";
import { authenticateMcp } from "./mcp.auth.ts";
import { ALL_TOOLS, buildMcpServer } from "./mcp.registry.ts";
import { renderMcpSetupMarkdown } from "./mcp.setup.ts";
import type { McpDeps } from "./mcp.tool.ts";

const MCP_BODY_LIMIT = 2 * 1024 * 1024;

export type McpRoutesOptions = McpDeps;

const UploadParams = z.object({
  id: ProjectId,
  "*": z.string().min(1),
});

function decodeFilePath(raw: string): string | null {
  const segments = raw.split("/");
  const decoded: string[] = [];
  for (const segment of segments) {
    try {
      const part = decodeURIComponent(segment);
      if (part.includes("/") || part.includes("\\")) return null;
      decoded.push(part);
    } catch {
      return null;
    }
  }
  const parsed = FilePath.safeParse(decoded.join("/"));
  return parsed.success ? parsed.data : null;
}

export async function mcpRoutes(app: FastifyInstance, deps: McpRoutesOptions) {
  const setupMarkdown = renderMcpSetupMarkdown(deps.publicUrl, ALL_TOOLS);

  app.addContentTypeParser("application/octet-stream", (_req, payload, done) =>
    done(null, payload),
  );

  app.get("/mcp/setup.md", async (req, reply) => {
    if (!(await rateLimit(deps.rateLimits, req, reply, "api"))) return reply;
    return reply
      .code(200)
      .header("cache-control", "public, max-age=300")
      .type("text/markdown; charset=utf-8")
      .send(setupMarkdown);
  });

  app.post("/mcp", { bodyLimit: MCP_BODY_LIMIT }, async (req, reply) => {
    if (!(await rateLimit(deps.rateLimits, req, reply, "api"))) return reply;
    const principal = await authenticateMcp(deps.db, req.headers.authorization);
    if (!principal) {
      return reply
        .code(401)
        .header("WWW-Authenticate", "Bearer")
        .send({ error: "Invalid or missing access token" });
    }
    const mcpDecision = await consumeRateLimit(
      deps.rateLimits,
      `mcp-ingress:${principal.user.id}`,
      "mcp",
    );
    if (!mcpDecision.allowed) {
      return reply
        .code(429)
        .header("Retry-After", String(mcpDecision.retryAfter))
        .send({ error: "Rate limit exceeded" });
    }

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    const server = buildMcpServer(principal, deps);
    await server.connect(transport);

    reply.hijack();
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      void transport.close().catch(() => {});
      void server.close().catch(() => {});
    };
    reply.raw.once("close", cleanup);

    try {
      await transport.handleRequest(req.raw, reply.raw, req.body);
    } catch (err) {
      req.log.error({ err }, "mcp request failed");
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { "content-type": "application/json" });
        reply.raw.end(
          JSON.stringify({
            jsonrpc: "2.0",
            error: { code: -32603, message: "Internal server error" },
            id: null,
          }),
        );
      }
      cleanup();
    }
  });

  app.put("/mcp/projects/:id/files/*", async (req, reply) => {
    if (!(await rateLimit(deps.rateLimits, req, reply, "api"))) return reply;
    const principal = await authenticateMcp(deps.db, req.headers.authorization);
    if (!principal) {
      return reply
        .code(401)
        .header("WWW-Authenticate", "Bearer")
        .send({ error: "Invalid or missing access token" });
    }
    if (!principal.scopes.has("files:write")) {
      return reply.code(403).send({ error: "Token requires files:write scope" });
    }

    const params = UploadParams.safeParse(req.params);
    if (!params.success) {
      return reply.code(400).send({ error: "Invalid project ID or file path" });
    }
    const projectId = params.data.id;
    const path = decodeFilePath(params.data["*"]);
    if (!path) {
      return reply.code(400).send({ error: "Invalid file path" });
    }

    if (principal.projectIds !== null && !principal.projectIds.has(projectId)) {
      return reply.code(404).send({ error: "Project not found" });
    }
    const auth = await authorizeProject(deps.db, principal.user.id, projectId, "editor");
    if ("error" in auth) {
      return reply.code(auth.error === "not-found" ? 404 : 403).send({
        error: auth.error === "not-found" ? "Project not found" : "Requires editor access",
      });
    }

    const who = `user:${principal.user.id}`;
    for (const limitName of ["mcp", "upload"] as const) {
      const decision = await consumeRateLimit(deps.rateLimits, who, limitName);
      if (!decision.allowed) {
        return reply
          .code(429)
          .header("retry-after", String(decision.retryAfter))
          .send({ error: `Too many requests, try again in ${decision.retryAfter}s` });
      }
    }

    const body = req.body;
    if (req.headers["content-type"] !== "application/octet-stream" || !(body instanceof Readable)) {
      return reply.code(415).send({ error: "Expected application/octet-stream" });
    }
    if (Number(req.headers["content-length"]) > MAX_BLOB_SIZE) {
      return reply.code(413).send({ error: "File too large" });
    }

    let blob: UploadedBlob;
    try {
      blob = await storeBlob(deps.blobDir, body, MAX_BLOB_SIZE);
    } catch (err) {
      if (err instanceof BlobTooLargeError) {
        return reply.code(413).header("Connection", "close").send({ error: "File too large" });
      }
      throw err;
    }

    const registration = await registerBlob(deps.db, deps.blobDir, projectId, blob, deps.quotas);
    if (registration.status === "over-quota") {
      const limit = Math.round(registration.limit / MB);
      return reply.code(413).send({ error: `The project owner's storage is full (${limit} MB)` });
    }
    if (registration.status === "gone") {
      return reply.code(503).send({ error: "Upload interrupted, please try again" });
    }

    const type = await getProjectType(deps.db, projectId);
    if (!type) return reply.code(404).send({ error: "Project not found" });

    try {
      await deps.ops(projectId, {
        type,
        ops: [{ op: "putBlob", path, hash: blob.hash, size: blob.size }],
      });
    } catch (err) {
      if (err instanceof DocOpError) {
        const status =
          err.code === "conflict"
            ? 409
            : err.code === "too_large"
              ? 413
              : err.code === "not_found"
                ? 404
                : 400;
        return reply.code(status).send({ error: err.message });
      }
      throw err;
    }

    return reply.code(200).send({ ok: true, path, hash: blob.hash, size: blob.size });
  });

  app.get("/mcp", async (_req, reply) =>
    reply
      .code(405)
      .header("Allow", "POST")
      .send({ error: "Method not allowed; use POST /api/mcp" }),
  );

  app.delete("/mcp", async (_req, reply) =>
    reply
      .code(405)
      .header("Allow", "POST")
      .send({ error: "Method not allowed; use POST /api/mcp" }),
  );
}
