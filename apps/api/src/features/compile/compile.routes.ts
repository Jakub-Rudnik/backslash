import { getProjectType, projects, type Db } from "@backslash/db";
import { BlobHash, type CompileStarted } from "@backslash/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import * as z from "zod";
import { requireProject } from "../../lib/access.ts";
import { rateLimit } from "../../lib/rate-limit.ts";
import type { RateLimitStore } from "@backslash/db/auth";
import type { CompileBackend } from "./compile.backend.ts";
import { blobExists, blobPath } from "../blobs/blob.store.ts";
import { parseByteRange } from "./byte-range.ts";
import { compileScheduler } from "./compile.scheduler.ts";
import {
  buildCompileRequest,
  nextCompileSeq,
  recordCompile,
  saveBuild,
} from "./compile.service.ts";
import type { BuildPublisher, SnapshotSource } from "./collab.client.ts";

export type CompileRoutesOptions = {
  db: Db;
  backend: CompileBackend;
  snapshots: SnapshotSource;
  publish: BuildPublisher;
  blobDir: string;
  limits: RateLimitStore;
};

const PdfParams = z.object({ hash: BlobHash });

export async function compileRoutes(
  app: FastifyInstance,
  { db, backend, snapshots, publish, blobDir, limits }: CompileRoutesOptions,
) {
  const scheduler = compileScheduler({
    nextSeq: (projectId) => nextCompileSeq(db, projectId),
    prepare: (projectId) => buildCompileRequest(db, snapshots, blobDir, projectId),
    backend,
    saveBuild: (projectId, jobId) =>
      saveBuild(db, blobDir, projectId, {
        pdf: backend.outputPath(jobId, "output.pdf"),
        synctex: backend.outputPath(jobId, "output.synctex.gz"),
      }),
    publish,
    record: (compile) => recordCompile(db, compile),
    log: app.log,
  });

  app.post("/projects/:id/compile", async (req, reply) => {
    const access = await requireProject(db, req, reply, "viewer");
    if (!access) return reply;
    const type = await getProjectType(db, access.projectId);
    if (!type) return reply.code(404).send({ error: "Project not found" });
    if (type === "markdown") {
      return reply
        .code(409)
        .send({ error: "Markdown projects aren't compiled, export them instead" });
    }
    if (!(await rateLimit(limits, req, reply, "compile"))) return reply;
    const { id, name } = access.user;
    const seq = await scheduler.request(access.projectId, { id, name });
    if (seq === null) return reply.code(404).send({ error: "Project not found" });
    return reply.code(202).send({ seq } satisfies CompileStarted);
  });

  async function currentBuild(projectId: string, pdfHash: string) {
    const [project] = await db
      .select({ pdfHash: projects.pdfHash, synctexHash: projects.synctexHash })
      .from(projects)
      .where(eq(projects.id, projectId));
    return project?.pdfHash === pdfHash ? project : null;
  }

  app.route({
    method: ["GET", "HEAD"],
    url: "/projects/:id/pdf/:hash",
    handler: async (req, reply) => {
      const access = await requireProject(db, req, reply, "viewer");
      if (!access) return reply;
      const params = PdfParams.safeParse(req.params);
      if (!params.success) return reply.code(400).send({ error: "Invalid hash" });
      const { hash } = params.data;
      const path = blobPath(blobDir, hash);
      const build = await currentBuild(access.projectId, hash);
      const file = build ? await stat(path).catch(() => null) : null;
      if (!file?.isFile()) return reply.code(404).send({ error: "PDF not found" });
      const { size } = file;
      const range = parseByteRange(req.headers.range, size);
      reply.header("Accept-Ranges", "bytes");
      if (range === "unsatisfiable") {
        return reply.code(416).header("Content-Range", `bytes */${size}`).send();
      }
      reply.type("application/pdf").header("Cache-Control", "private, max-age=31536000, immutable");
      const { start, end } = range ?? { start: 0, end: size - 1 };
      if (range) reply.code(206).header("Content-Range", `bytes ${start}-${end}/${size}`);
      reply.header("Content-Length", end - start + 1);
      if (req.method === "HEAD") return reply.send();
      return reply.send(createReadStream(path, range ?? undefined));
    },
  });

  app.get("/projects/:id/pdf/:hash/synctex", async (req, reply) => {
    const access = await requireProject(db, req, reply, "viewer");
    if (!access) return reply;
    const params = PdfParams.safeParse(req.params);
    if (!params.success) return reply.code(400).send({ error: "Invalid hash" });
    const synctexHash = (await currentBuild(access.projectId, params.data.hash))?.synctexHash;
    if (!synctexHash || !(await blobExists(blobDir, synctexHash))) {
      return reply.code(404).send({ error: "SyncTeX not found" });
    }
    const etag = `"${synctexHash}"`;
    reply.header("Cache-Control", "private, no-cache").header("ETag", etag);
    if (req.headers["if-none-match"] === etag) return reply.code(304).send();
    return reply.type("application/gzip").send(createReadStream(blobPath(blobDir, synctexHash)));
  });
}
