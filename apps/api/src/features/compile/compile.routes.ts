import { getProjectType, projects, type Db } from "@backslash/db";
import type { RateLimitStore } from "@backslash/db/auth";
import { BlobHash, type CompileStarted } from "@backslash/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import * as z from "zod";
import { requireProject } from "../../lib/access.ts";
import { rateLimit } from "../../lib/rate-limit.ts";
import { blobExists, blobPath } from "../blobs/blob.store.ts";
import { parseByteRange } from "./byte-range.ts";
import type { CompileScheduler } from "./compile.scheduler.ts";
import { offeredDictionary, pdfDelta, servedPdfs } from "./pdf-delta.ts";

export type CompileRoutesOptions = {
  db: Db;
  scheduler: CompileScheduler;
  blobDir: string;
  limits: RateLimitStore;
};

const PdfParams = z.object({ hash: BlobHash });

export async function compileRoutes(
  app: FastifyInstance,
  { db, scheduler, blobDir, limits }: CompileRoutesOptions,
) {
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

  const served = servedPdfs();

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
      reply
        .type("application/pdf")
        .header("Cache-Control", "private, max-age=31536000, immutable")
        .header("Vary", "Accept-Encoding, Available-Dictionary")
        .header("Use-As-Dictionary", `match="/api/projects/${access.projectId}/pdf/*"`);
      if (req.method === "GET" && !range) {
        const { "available-dictionary": available, "accept-encoding": encodings } = req.headers;
        const known = offeredDictionary(available, encodings);
        const delta =
          known && served.has(access.projectId, known)
            ? await pdfDelta({ path: blobPath(blobDir, known), hash: known }, { path, size })
            : null;
        served.add(access.projectId, hash);
        if (delta) return reply.header("Content-Encoding", "dcz").send(delta);
      }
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
