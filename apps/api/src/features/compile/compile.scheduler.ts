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
  saveLog?: (projectId: string, seq: number, log: string) => Promise<void>;
  publish: (projectId: string, build: SharedBuild) => Promise<void>;
  record: (compile: CompileRecord) => Promise<void>;
  log: FastifyBaseLogger;
};

type Pending = { seq: Promise<number | null>; by: Requester };
type ProjectQueue = { pending: Pending | null };
type Waiter = {
  seq: number;
  resolve: (build: SharedBuild | null) => void;
  timer: ReturnType<typeof setTimeout>;
};

export function compileScheduler({
  nextSeq,
  prepare,
  backend,
  saveBuild,
  saveLog,
  publish,
  record,
  log,
}: SchedulerDeps) {
  const queues = new Map<string, ProjectQueue>();
  const latestBuilds = new Map<string, SharedBuild>();
  const waiters = new Map<string, Set<Waiter>>();
  const userTurns = new Map<string, Promise<void>>();

  async function inUserTurn(userId: string, task: () => Promise<void>) {
    const turn = (userTurns.get(userId) ?? Promise.resolve()).then(task);
    userTurns.set(userId, turn);
    try {
      await turn;
    } finally {
      if (userTurns.get(userId) === turn) userTurns.delete(userId);
    }
  }

  function notifyWaiters(projectId: string, build: SharedBuild) {
    const prev = latestBuilds.get(projectId);
    if (!prev || build.seq >= prev.seq) latestBuilds.set(projectId, build);
    const set = waiters.get(projectId);
    if (!set) return;
    for (const waiter of set) {
      if (build.seq >= waiter.seq) {
        clearTimeout(waiter.timer);
        set.delete(waiter);
        waiter.resolve(build);
      }
    }
    if (set.size === 0) waiters.delete(projectId);
  }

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
    let compileLog: string | null = null;
    try {
      const result = await backend.run(projectId, await prepare(projectId));
      compileLog = result.log;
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

    if (saveLog && compileLog !== null) {
      try {
        await saveLog(projectId, seq, compileLog);
      } catch (err) {
        log.error({ err, projectId }, "saving compile log failed");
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
    notifyWaiters(projectId, build);
  }

  async function drain(projectId: string, queue: ProjectQueue) {
    while (queue.pending) {
      const { seq, by } = queue.pending;
      queue.pending = null;
      const number = await seq.catch((err: unknown) => {
        log.error({ err, projectId }, "compile number failed");
        return null;
      });
      if (number !== null) await inUserTurn(by.id, () => compile(projectId, number, by));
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

    waitFor(projectId: string, seq: number, timeoutMs: number): Promise<SharedBuild | null> {
      const latest = latestBuilds.get(projectId);
      if (latest && latest.seq >= seq) return Promise.resolve(latest);
      return new Promise((resolve) => {
        const set = waiters.get(projectId) ?? new Set<Waiter>();
        waiters.set(projectId, set);
        const timer = setTimeout(() => {
          set.delete(waiter);
          if (set.size === 0) waiters.delete(projectId);
          resolve(null);
        }, timeoutMs);
        const waiter: Waiter = { seq, resolve, timer };
        set.add(waiter);
      });
    },

    isRunning(projectId: string): boolean {
      return queues.has(projectId);
    },
  };
}

export type CompileScheduler = ReturnType<typeof compileScheduler>;
