import type { Db } from "@backslash/db";
import { getSessionUser, type Auth, type RateLimitStore } from "@backslash/db/auth";
import type { ServerConfig } from "@backslash/shared";
import Fastify, { type FastifyServerOptions } from "fastify";
import { isTrustedOrigin, toHeaders } from "./lib/access.ts";
import type { BuildPublisher, OpsExecutor, SnapshotSource } from "./lib/collab.client.ts";
import type { ProjectEvents } from "./lib/events.ts";
import { rateLimit } from "./lib/rate-limit.ts";
import type { Quotas } from "./lib/usage.ts";
import { accountRoutes } from "./features/account/account.routes.ts";
import { tokenRoutes } from "./features/account/tokens.routes.ts";
import { adminRoutes } from "./features/admin/admin.routes.ts";
import { authRoutes } from "./features/auth/auth.routes.ts";
import { blobRoutes } from "./features/blobs/blob.routes.ts";
import type { CompileBackend } from "./features/compile/compile.backend.ts";
import type { CompileLogStore } from "./features/compile/compile.logs.ts";
import { compileRoutes } from "./features/compile/compile.routes.ts";
import { compileScheduler } from "./features/compile/compile.scheduler.ts";
import {
  buildCompileRequest,
  nextCompileSeq,
  recordCompile,
  saveBuild,
} from "./features/compile/compile.service.ts";
import type { PdfInspectBackend } from "./features/compile/pdf.backend.ts";
import { healthRoutes } from "./features/health/health.routes.ts";
import { mcpRoutes } from "./features/mcp/mcp.routes.ts";
import { projectRoutes } from "./features/projects/projects.routes.ts";

export type AppDeps = {
  db: Db;
  auth: Auth;
  events: ProjectEvents;
  compile: CompileBackend;
  compileLogs: CompileLogStore;
  pdf: PdfInspectBackend;
  snapshots: SnapshotSource;
  ops: OpsExecutor;
  publishBuild: BuildPublisher;
  blobDir: string;
  publicUrl: string;
  trustedOrigins: string[];
  config: ServerConfig;
  rateLimits: RateLimitStore;
  quotas: Quotas;
  logger?: FastifyServerOptions["logger"];
  trustProxy?: FastifyServerOptions["trustProxy"];
};

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function isMcpPath(url: string): boolean {
  return url === "/api/mcp" || url.startsWith("/api/mcp?") || url.startsWith("/api/mcp/");
}

export function buildApp(deps: AppDeps) {
  const app = Fastify({ logger: deps.logger ?? false, trustProxy: deps.trustProxy ?? "loopback" });
  const { db } = deps;

  const scheduler = compileScheduler({
    nextSeq: (projectId) => nextCompileSeq(db, projectId),
    prepare: (projectId) => buildCompileRequest(db, deps.snapshots, deps.blobDir, projectId),
    backend: deps.compile,
    saveBuild: (projectId, jobId) =>
      saveBuild(db, deps.blobDir, projectId, {
        pdf: deps.compile.outputPath(jobId, "output.pdf"),
        synctex: deps.compile.outputPath(jobId, "output.synctex.gz"),
      }),
    saveLog: (projectId, seq, log) => deps.compileLogs.save(projectId, seq, log),
    publish: deps.publishBuild,
    record: (compile) => recordCompile(db, compile),
    log: app.log,
  });

  app.decorateRequest("user", null);

  app.addHook("onRequest", async (req, reply) => {
    if (req.url.startsWith("/api/auth/")) return;

    const origin = req.headers.origin;
    if (!SAFE_METHODS.has(req.method) && origin) {
      const request = { host: req.headers.host, protocol: req.protocol };
      if (!isTrustedOrigin(origin, request, deps.trustedOrigins)) {
        return reply.code(403).send({ error: "Origin not allowed" });
      }
    }

    if (isMcpPath(req.url)) return;

    req.user = await getSessionUser(deps.auth, toHeaders(req.headers));
    if (!(await rateLimit(deps.rateLimits, req, reply, "api"))) return reply;
  });

  app.register(
    async (api) => {
      api.register(healthRoutes);
      api.get("/config", async () => deps.config);
      api.register(authRoutes, { prefix: "/auth", auth: deps.auth });
      api.register(accountRoutes, { db, quotas: deps.quotas });
      api.register(tokenRoutes, { db });
      api.register(projectRoutes, {
        db,
        events: deps.events,
        limits: deps.rateLimits,
        quotas: deps.quotas,
        snapshots: deps.snapshots,
      });
      api.register(blobRoutes, {
        db,
        dir: deps.blobDir,
        limits: deps.rateLimits,
        quotas: deps.quotas,
      });
      api.register(adminRoutes, { db, events: deps.events, quotas: deps.quotas });
      api.register(compileRoutes, {
        db,
        scheduler,
        limits: deps.rateLimits,
        blobDir: deps.blobDir,
      });
      api.register(mcpRoutes, {
        db,
        snapshots: deps.snapshots,
        ops: deps.ops,
        scheduler,
        compileLogs: deps.compileLogs,
        pdf: deps.pdf,
        rateLimits: deps.rateLimits,
        quotas: deps.quotas,
        blobDir: deps.blobDir,
        publicUrl: deps.publicUrl,
      });
    },
    { prefix: "/api" },
  );

  return app;
}
