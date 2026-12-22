import type { Hocuspocus } from "@hocuspocus/server";
import { ProjectId, SharedBuild } from "@backslash/shared";
import { writeBuild } from "@backslash/shared/doc";
import {
  applyOps,
  DocOpError,
  DocOpsRequest,
  type DocOpErrorCode,
  type DocOpResult,
} from "@backslash/shared/doc-ops";
import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import * as Y from "yjs";

function authorized(header: string | undefined, secret: string) {
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(header ?? "");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const ROUTE = /^\/(snapshot|build|ops)\/([^/]+)$/;
const MAX_BODY = 1_000_000;
const MAX_OPS_BODY = 2_000_000;

const DOC_OP_STATUS: Record<DocOpErrorCode, number> = {
  not_found: 404,
  conflict: 409,
  invalid: 400,
  not_text: 400,
  too_large: 413,
};

class BodyTooLargeError extends Error {}

async function readJson(req: IncomingMessage, maxBody: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBody) throw new BodyTooLargeError("body too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

export function internalServer(
  hocuspocus: Hocuspocus,
  secret: string,
  projectExists: (id: string) => Promise<boolean>,
  isOversized: (id: string) => boolean = () => false,
) {
  return createServer(async (req, res) => {
    const match = ROUTE.exec(req.url ?? "");
    const route = match?.[1];
    const method = route === "snapshot" ? "GET" : "POST";
    if (!match || req.method !== method) return res.writeHead(404).end();
    if (!authorized(req.headers.authorization, secret)) return res.writeHead(401).end();
    let raw: string;
    try {
      raw = decodeURIComponent(match[2]!);
    } catch {
      return route === "ops"
        ? sendJson(res, 404, { code: "not_found", error: "Project not found" })
        : res.writeHead(404).end();
    }
    const id = ProjectId.safeParse(raw);
    if (!id.success) {
      return route === "ops"
        ? sendJson(res, 404, { code: "not_found", error: "Project not found" })
        : res.writeHead(404).end();
    }

    if (route === "ops") {
      if (isOversized(id.data)) {
        return sendJson(res, 413, {
          code: "too_large",
          error: "Project is over the size limit and read-only",
        });
      }
      let body: unknown;
      try {
        body = await readJson(req, MAX_OPS_BODY);
      } catch (err) {
        if (err instanceof BodyTooLargeError) {
          return sendJson(res, 413, { code: "too_large", error: "Request body too large" });
        }
        return sendJson(res, 400, { code: "invalid", error: "Invalid JSON body" });
      }
      const parsed = DocOpsRequest.safeParse(body);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const path = issue?.path.join(".");
        const error = issue
          ? path
            ? `${path}: ${issue.message}`
            : issue.message
          : "Invalid ops request";
        return sendJson(res, 400, { code: "invalid", error });
      }
      try {
        if (!(await projectExists(id.data))) {
          return sendJson(res, 404, { code: "not_found", error: "Project not found" });
        }
        let result: DocOpResult | undefined;
        const connection = await hocuspocus.openDirectConnection(id.data);
        try {
          if (isOversized(id.data)) {
            return sendJson(res, 413, {
              code: "too_large",
              error: "Project is over the size limit and read-only",
            });
          }
          await connection.transact((doc) => {
            result = applyOps(doc, parsed.data.type, parsed.data.ops);
          });
        } finally {
          await connection.disconnect();
        }
        sendJson(res, 200, result);
      } catch (err) {
        if (err instanceof DocOpError) {
          sendJson(res, DOC_OP_STATUS[err.code], { code: err.code, error: err.message });
          return;
        }
        if (err instanceof ProjectNotFoundError) {
          sendJson(res, 404, { code: "not_found", error: "Project not found" });
          return;
        }
        console.error("ops failed:", err);
        res.writeHead(500).end();
      }
      return;
    }

    let build: SharedBuild | null = null;
    if (route === "build") {
      const parsed = SharedBuild.safeParse(await readJson(req, MAX_BODY).catch(() => null));
      if (!parsed.success) return res.writeHead(400).end();
      build = parsed.data;
    }

    try {
      if (!(await projectExists(id.data))) return res.writeHead(404).end();
      const connection = await hocuspocus.openDirectConnection(id.data);
      try {
        if (build) {
          const next = build;
          await connection.transact((doc) => writeBuild(doc, next));
          res.writeHead(204).end();
        } else {
          const state = Y.encodeStateAsUpdate(connection.document!);
          res.writeHead(200, { "content-type": "application/octet-stream" }).end(state);
        }
      } finally {
        await connection.disconnect();
      }
    } catch (err) {
      if (err instanceof ProjectNotFoundError) return res.writeHead(404).end();
      console.error(`${route} failed:`, err);
      res.writeHead(500).end();
    }
  });
}

export class ProjectNotFoundError extends Error {}
