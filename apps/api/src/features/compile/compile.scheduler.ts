import type { CompileRequest, SharedBuild } from "@backslash/shared";
import type { FastifyBaseLogger } from "fastify";
import { CompileTimeoutError, type CompileBackend } from "./compile.backend.ts";
import { CompileInputError } from "./compile.service.ts";

export type Requester = { id: string; name: string };

export type CompileOutcome = "success" | "error" | "timeout" | "failed";

export type CompileRecord = {
  projectId: string;
  userId: string;
  outcome: CompileOutcome;
  durationMs: number;
};

export type SchedulerDeps = {
  nextSeq: (projectId: string) => Promise<number | null>;
  prepare: (projectId: string) => Promise<CompileRequest>;
  backend: CompileBackend;
  saveBuild: (projectId: string, jobId: string) => Promise<string>;
  publish: (projectId: string, build: SharedBuild) => Promise<void>;
  record: (compile: CompileRecord) => Promise<void>;
  log: FastifyBaseLogger;
};

type Pending = { seq: Promise<number | null>; by: Requester };
type ProjectQueue = { pending: Pending | null };

export function compileScheduler({
  nextSeq,
  prepare,
  backend,
  saveBuild,
  publish,
  record,
  log,
}: SchedulerDeps) {
  const queues = new Map<string, ProjectQueue>();

  async function compile(projectId: string, seq: number, by: Requester) {
    const at = Date.now();
    const fail = (message: string): SharedBuild => ({
      seq,
      pdfHash: null,
      status: "error",
      errors: [{ file: null, line: null, message }],
      by: by.name,
      at,
    });

    let build: SharedBuild;
    let outcome: CompileOutcome;
    try {
      const result = await backend.run(projectId, await prepare(projectId));
      build = {
        seq,
        pdfHash: result.status === "success" ? await saveBuild(projectId, result.jobId) : null,
        status: result.status,
        errors: result.errors,
        by: by.name,
        at,
      };
      outcome = result.status;
    } catch (err) {
      if (err instanceof CompileInputError) {
        build = fail(err.message);
        outcome = "error";
      } else if (err instanceof CompileTimeoutError) {
        build = fail("Compilation timed out");
        outcome = "timeout";
      } else {
        log.error({ err, projectId }, "compile failed");
        build = fail("Compilation failed");
        outcome = "failed";
      }
    }

    try {
      await publish(projectId, build);
    } catch (err) {
      log.error({ err, projectId }, "publishing compile result failed");
    }
    try {
      await record({ projectId, userId: by.id, outcome, durationMs: Date.now() - at });
    } catch (err) {
      log.error({ err, projectId }, "recording compile failed");
    }
  }

  async function drain(projectId: string, queue: ProjectQueue) {
    while (queue.pending) {
      const { seq, by } = queue.pending;
      queue.pending = null;
      const number = await seq.catch((err: unknown) => {
        log.error({ err, projectId }, "compile number failed");
        return null;
      });
      if (number !== null) await compile(projectId, number, by);
    }
    queues.delete(projectId);
  }

  return {
    request(projectId: string, by: Requester): Promise<number | null> {
      let queue = queues.get(projectId);
      if (queue?.pending) return queue.pending.seq;

      const pending = { seq: nextSeq(projectId), by };
      if (queue) {
        queue.pending = pending;
      } else {
        queue = { pending };
        queues.set(projectId, queue);
        void drain(projectId, queue);
      }
      return pending.seq;
    },
  };
}
