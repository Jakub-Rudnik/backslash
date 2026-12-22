import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { FastifyInstance } from "fastify";
import { authenticateMcp } from "./mcp.auth.ts";
import { buildMcpServer } from "./mcp.registry.ts";
import type { McpDeps } from "./mcp.tool.ts";

const MCP_BODY_LIMIT = 2 * 1024 * 1024;

export type McpRoutesOptions = McpDeps;

export async function mcpRoutes(app: FastifyInstance, deps: McpRoutesOptions) {
  app.post("/mcp", { bodyLimit: MCP_BODY_LIMIT }, async (req, reply) => {
    const principal = await authenticateMcp(deps.db, req.headers.authorization);
    if (!principal) {
      return reply
        .code(401)
        .header("WWW-Authenticate", "Bearer")
        .send({ error: "Invalid or missing access token" });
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
