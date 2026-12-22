import { BlobHash, MAX_BLOB_SIZE, type UploadedBlob } from "@backslash/shared";
import { projectBlobs, type Db } from "@backslash/db";
import type { RateLimitStore } from "@backslash/db/auth";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import * as z from "zod";
import { requireProject } from "../../lib/access.ts";
import { rateLimit } from "../../lib/rate-limit.ts";
import { MB, type Quotas } from "../../lib/usage.ts";
import { registerBlob } from "./blob.service.ts";
import { blobExists, blobPath, BlobTooLargeError, storeBlob } from "./blob.store.ts";

export type BlobRoutesOptions = {
  db: Db;
  dir: string;
  limits: RateLimitStore;
  quotas: Quotas;
};

const BlobParams = z.object({ hash: BlobHash });

export async function blobRoutes(
  app: FastifyInstance,
  { db, dir, limits, quotas }: BlobRoutesOptions,
) {
  app.addContentTypeParser("application/octet-stream", (_req, payload, done) =>
    done(null, payload),
  );

  app.post("/projects/:id/blobs", async (req, reply) => {
    const access = await requireProject(db, req, reply, "editor");
    if (!access) return reply;
    const body = req.body;
    if (req.headers["content-type"] !== "application/octet-stream" || !(body instanceof Readable)) {
      return reply.code(415).send({ error: "Expected application/octet-stream" });
    }
    if (!(await rateLimit(limits, req, reply, "upload"))) return reply;

    if (Number(req.headers["content-length"]) > MAX_BLOB_SIZE) {
      return reply.code(413).send({ error: "File too large" });
    }
    let blob: UploadedBlob;
    try {
      blob = await storeBlob(dir, body, MAX_BLOB_SIZE);
    } catch (err) {
      if (err instanceof BlobTooLargeError) {
        return reply.code(413).header("Connection", "close").send({ error: "File too large" });
      }
      throw err;
    }

    const registration = await registerBlob(db, dir, access.projectId, blob, quotas);
    if (registration.status === "over-quota") {
      const limit = Math.round(registration.limit / MB);
      return reply.code(413).send({ error: `The project owner's storage is full (${limit} MB)` });
    }
    if (registration.status === "gone") {
      return reply.code(503).send({ error: "Upload interrupted, please try again" });
    }
    return blob;
  });

  app.get("/projects/:id/blobs/:hash", async (req, reply) => {
    const access = await requireProject(db, req, reply, "viewer");
    if (!access) return reply;
    const params = BlobParams.safeParse(req.params);
    if (!params.success) return reply.code(400).send({ error: "Invalid hash" });
    const { hash } = params.data;
    const [registered] = await db
      .select({ hash: projectBlobs.hash })
      .from(projectBlobs)
      .where(and(eq(projectBlobs.projectId, access.projectId), eq(projectBlobs.hash, hash)));
    if (!registered || !(await blobExists(dir, hash))) {
      return reply.code(404).send({ error: "Not found" });
    }

    return reply
      .type("application/octet-stream")
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Security-Policy", "default-src 'none'; sandbox")
      .header("Content-Disposition", "attachment")
      .header("Cache-Control", "private, no-store")
      .send(createReadStream(blobPath(dir, hash)));
  });
}
