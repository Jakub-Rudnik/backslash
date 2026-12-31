import type { CompileRequest, SharedBuild } from "@backslash/shared";
import { expect, test } from "vite-plus/test";
import { CompileTimeoutError } from "../src/features/compile/compile.backend.ts";
import { compileScheduler, type CompileRecord } from "../src/features/compile/compile.scheduler.ts";
import { CompileInputError } from "../src/features/compile/compile.service.ts";

type Run = {
  state: string;
  finish: (outcome?: Error | { status: "success" | "error"; log: string }) => void;
};

const ann = { id: "u1", name: "Ann" };
const bob = { id: "u2", name: "Bob" };
const cid = { id: "u3", name: "Cid" };

function setup({
  onError = () => {},
  nextSeq,
}: {
  onError?: (context: unknown, message: string) => void;
  nextSeq?: () => Promise<number>;
} = {}) {
  let seq = 0;
  let state = "v1";
  const runs: Run[] = [];
  const published: SharedBuild[] = [];
  const savedLogs: Array<{ projectId: string; seq: number; log: string }> = [];
  const records: CompileRecord[] = [];
  const log = { error: onError } as never;

  const scheduler = compileScheduler({
    nextSeq: nextSeq ?? (async (projectId) => (projectId === "missing" ? null : ++seq)),
    prepare: async () => ({ files: [], mainFile: state }) as unknown as CompileRequest,
    backend: {
      run: (_projectId, request) =>
        new Promise((resolve, reject) => {
          runs.push({
            state: request.mainFile,
            finish: (outcome) => {
              if (outcome instanceof Error) {
                reject(outcome);
                return;
              }
              resolve({
                jobId: `job-${runs.length}`,
                status: outcome?.status ?? "success",
                log: outcome?.log ?? "",
                errors: [],
              });
            },
          });
        }),
      outputPath: () => "",
    },
    saveBuild: async (_projectId, jobId) => `pdf-of-${jobId}`,
    saveLog: async (projectId, seqNum, content) =>
      void savedLogs.push({ projectId, seq: seqNum, log: content }),
    publish: async (_projectId, build) => void published.push(build),
    record: async (compile) => void records.push(compile),
    log,
  });

  return {
    scheduler,
    runs,
    published,
    savedLogs,
    records,
    edit: (next: string) => {
      state = next;
    },
  };
}

test("requests during a compile collapse into one more compile of the latest state", async () => {
  const { scheduler, runs, published, edit } = setup();

  const first = scheduler.request("p1", ann);
  await expect.poll(() => runs.length).toBe(1);

  edit("v2");
  const second = scheduler.request("p1", bob);
  edit("v3");
  const third = scheduler.request("p1", cid);
  expect(await first).toBe(1);
  expect(await second).toBe(2);
  expect(await third).toBe(2);

  runs[0]!.finish();
  await expect.poll(() => runs.length).toBe(2);
  expect(runs[1]!.state).toBe("v3");
  runs[1]!.finish();

  await expect.poll(() => published.length).toBe(2);
  expect(published.map((b) => [b.seq, b.by, b.status, b.pdfHash])).toEqual([
    [1, "Ann", "success", "pdf-of-job-1"],
    [2, "Bob", "success", "pdf-of-job-2"],
  ]);
  expect(runs).toHaveLength(2);
});

test("different users' projects compile independently", async () => {
  const { scheduler, runs } = setup();
  void scheduler.request("p1", ann);
  void scheduler.request("p2", bob);
  await expect.poll(() => runs.length).toBe(2);
});

test("one user's projects compile one after another without holding up others", async () => {
  const { scheduler, runs, published } = setup();
  await scheduler.request("p1", ann);
  await scheduler.request("p2", ann);
  await scheduler.request("p3", ann);
  await scheduler.request("p4", bob);
  await expect.poll(() => runs.length).toBe(2);

  runs[1]!.finish();
  await expect.poll(() => published.map((b) => b.by)).toEqual(["Bob"]);
  expect(runs).toHaveLength(2);

  runs[0]!.finish(new CompileTimeoutError());
  await expect.poll(() => runs.length).toBe(3);
  runs[2]!.finish();
  await expect.poll(() => runs.length).toBe(4);
  runs[3]!.finish();
  await expect.poll(() => published.length).toBe(4);
});

test("a project waiting for its user's turn compiles once, with the latest state", async () => {
  const { scheduler, runs, published, edit } = setup();
  await scheduler.request("p1", ann);
  await expect.poll(() => runs.length).toBe(1);
  const first = scheduler.request("p2", ann);
  edit("v2");
  const second = scheduler.request("p2", ann);
  expect(await second).toBe(await first);

  runs[0]!.finish();
  await expect.poll(() => runs.length).toBe(2);
  expect(runs[1]!.state).toBe("v2");
  runs[1]!.finish();
  await expect.poll(() => published.length).toBe(2);
  await expect.poll(() => scheduler.isRunning("p2")).toBe(false);
  expect(runs).toHaveLength(2);
});

test("a collaborator doesn't wait for another user's projects", async () => {
  const { scheduler, runs, published } = setup();
  await scheduler.request("p1", ann);
  await scheduler.request("p2", ann);
  const seq = await scheduler.request("shared", ann);
  await expect.poll(() => runs.length).toBe(1);

  expect(await scheduler.request("shared", bob)).toBe(seq);
  await expect.poll(() => runs.length).toBe(2);
  runs[1]!.finish();
  await expect.poll(() => published.map((b) => [b.seq, b.by])).toEqual([[seq, "Bob"]]);
});

test("a crashed run doesn't block the user's other projects", async () => {
  const { scheduler, runs } = setup({
    onError: (_context, message) => {
      if (message === "compile failed") throw new Error("logger failed");
    },
  });
  await scheduler.request("p1", ann);
  await scheduler.request("p2", ann);
  await expect.poll(() => runs.length).toBe(1);
  runs[0]!.finish(new Error("worker crashed"));
  await expect.poll(() => runs.length).toBe(2);
  expect(scheduler.isRunning("p1")).toBe(false);
});

test("requests share one number until it arrives, so numbers can't get out of order", async () => {
  const numbers: Array<(seq: number) => void> = [];
  const { scheduler, runs, edit } = setup({
    nextSeq: () => new Promise((resolve) => numbers.push(resolve)),
  });
  const first = scheduler.request("p1", ann);
  edit("v2");
  const second = scheduler.request("p1", bob);
  expect(numbers).toHaveLength(1);
  expect(runs).toHaveLength(0);

  numbers[0]!(1);
  expect(await Promise.all([first, second])).toEqual([1, 1]);
  await expect.poll(() => runs.map((run) => run.state)).toEqual(["v2"]);
});

test("a waiting project whose number failed can be requested again", async () => {
  const results = [async () => 1, () => Promise.reject(new Error("db down")), async () => 2];
  const { scheduler, runs } = setup({ nextSeq: () => results.shift()!() });
  await scheduler.request("p1", ann);
  await expect.poll(() => runs.length).toBe(1);

  await expect(scheduler.request("p2", ann)).rejects.toThrow("db down");
  expect(scheduler.isRunning("p2")).toBe(false);
  expect(await scheduler.request("p2", bob)).toBe(2);
  await expect.poll(() => runs.length).toBe(2);
});

test("failures are published as error results and don't block the next compile", async () => {
  const { scheduler, runs, published, records } = setup();

  void scheduler.request("p1", ann);
  await expect.poll(() => runs.length).toBe(1);
  void scheduler.request("p1", bob);
  runs[0]!.finish(new CompileTimeoutError());
  await expect.poll(() => runs.length).toBe(2);
  runs[1]!.finish(new CompileInputError("Add a .tex file to compile"));

  await expect.poll(() => published.length).toBe(2);
  expect(published.map((b) => [b.status, b.pdfHash, b.errors[0]?.message])).toEqual([
    ["error", null, "Compilation timed out"],
    ["error", null, "Add a .tex file to compile"],
  ]);

  void scheduler.request("p1", ann);
  await expect.poll(() => runs.length).toBe(3);
  runs[2]!.finish(new Error("worker crashed"));
  await expect.poll(() => records.length).toBe(3);
  expect(records.map((r) => [r.projectId, r.userId, r.outcome])).toEqual([
    ["p1", "u1", "timeout"],
    ["p1", "u2", "error"],
    ["p1", "u1", "failed"],
  ]);
});

test("a missing project gets no compile", async () => {
  const { scheduler, runs } = setup();
  expect(await scheduler.request("missing", ann)).toBeNull();
  expect(runs).toHaveLength(0);
});

test("saveLog stores compile logs when backend returns a log", async () => {
  const { scheduler, runs, savedLogs } = setup();

  const seq1 = await scheduler.request("p1", ann);
  expect(seq1).toBe(1);
  await expect.poll(() => runs.length).toBe(1);
  runs[0]!.finish({ status: "success", log: "This is pdfTeX\nOutput written" });

  await expect.poll(() => savedLogs.length).toBe(1);
  expect(savedLogs[0]).toEqual({
    projectId: "p1",
    seq: 1,
    log: "This is pdfTeX\nOutput written",
  });

  const seq2 = await scheduler.request("p1", bob);
  expect(seq2).toBe(2);
  await expect.poll(() => runs.length).toBe(2);
  runs[1]!.finish(new CompileInputError("No main file"));
  await expect.poll(() => scheduler.isRunning("p1")).toBe(false);
  expect(savedLogs).toHaveLength(1);
});

test("waitFor resolves on build completion, coalesced builds, immediate cache, and timeout", async () => {
  const { scheduler, runs } = setup();

  expect(scheduler.isRunning("p1")).toBe(false);
  const seq1 = await scheduler.request("p1", ann);
  expect(seq1).toBe(1);
  expect(scheduler.isRunning("p1")).toBe(true);
  await expect.poll(() => runs.length).toBe(1);

  const waitTimeout = await scheduler.waitFor("p1", 1, 20);
  expect(waitTimeout).toBeNull();

  const seq2 = await scheduler.request("p1", bob);
  const seq3 = await scheduler.request("p1", cid);
  expect(seq2).toBe(2);
  expect(seq3).toBe(2);

  const waitingFor1 = scheduler.waitFor("p1", 1, 2_000);
  const waitingFor2 = scheduler.waitFor("p1", 2, 2_000);

  runs[0]!.finish({ status: "success", log: "log 1" });
  const build1 = await waitingFor1;
  expect(build1?.seq).toBe(1);
  expect(build1?.status).toBe("success");

  await expect.poll(() => runs.length).toBe(2);
  runs[1]!.finish({ status: "error", log: "log 2" });
  const build2 = await waitingFor2;
  expect(build2?.seq).toBe(2);
  expect(build2?.status).toBe("error");

  await expect.poll(() => scheduler.isRunning("p1")).toBe(false);

  const cached = await scheduler.waitFor("p1", 1, 50);
  expect(cached?.seq).toBe(2);
});
