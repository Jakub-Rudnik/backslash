import { projects, type Db } from "@backslash/db";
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
import { blobPath } from "../blobs/blob.store.ts";
import { parseByteRange } from "./byte-range.ts";
import { compileScheduler } from "./compile.scheduler.ts";
import { buildCompileRequest, nextCompileSeq, recordCompile, savePdf } from "./compile.service.ts";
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
    savePdf: (projectId, jobId) => savePdf(db, blobDir, projectId, backend.pdfPath(jobId)),
    publish,
    record: (compile) => recordCompile(db, compile),
    log: app.log,
  });

  app.post("/projects/:id/compile", async (req, reply) => {
    const access = await requireProject(db, req, reply, "viewer");
    if (!access) return reply;
    if (!(await rateLimit(limits, req, reply, "compile"))) return reply;
    const { id, name } = access.user;
    const seq = await scheduler.request(access.projectId, { id, name });
    if (seq === null) return reply.code(404).send({ error: "Project not found" });
    return reply.code(202).send({ seq } satisfies CompileStarted);
  });

  app.get("/projects/:id/pdf/:hash", async (req, reply) => {
    const access = await requireProject(db, req, reply, "viewer");
    if (!access) return reply;
    const params = PdfParams.safeParse(req.params);
    if (!params.success) return reply.code(400).send({ error: "Invalid hash" });
    const { hash } = params.data;
    const [project] = await db
      .select({ pdfHash: projects.pdfHash })
      .from(projects)
      .where(eq(projects.id, access.projectId));
    const path = blobPath(blobDir, hash);
    const file = project?.pdfHash === hash ? await stat(path).catch(() => null) : null;
    if (!file?.isFile()) return reply.code(404).send({ error: "PDF not found" });
    const { size } = file;
    const range = parseByteRange(req.headers.range, size);
    reply
      .type("application/pdf")
      .header("Cache-Control", "private, max-age=31536000, immutable")
      .header("Accept-Ranges", "bytes");
    if (range === "unsatisfiable") {
      return reply.code(416).header("Content-Range", `bytes */${size}`).send();
    }
    if (!range) return reply.header("Content-Length", size).send(createReadStream(path));
    const { start, end } = range;
    return reply
      .code(206)
      .header("Content-Range", `bytes ${start}-${end}/${size}`)
      .header("Content-Length", end - start + 1)
      .send(createReadStream(path, { start, end }));
  });
}
