import { getProjectType } from "@backslash/db";
import { ProjectId, type SharedBuild } from "@backslash/shared";
import { stat } from "node:fs/promises";
import * as z from "zod";
import { blobPath } from "../blobs/blob.store.ts";
import {
  extractLineSnippet,
  loadProjectSnapshot,
  splitLines,
  type ProjectSnapshot,
} from "../files/files.service.ts";
import {
  defineTool,
  errorResult,
  textResult,
  type McpDeps,
  type McpTool,
} from "../mcp/mcp.tool.ts";

const DEFAULT_TIMEOUT_SECONDS = 60;
const PROGRESS_HEARTBEAT_MS = 2_000;
const DEFAULT_LOG_TAIL = 80;
const LOG_MAX_BYTES = 32 * 1024;

const MARKDOWN_COMPILE_MSG =
  "Markdown projects render in the browser and do not compile on the server.";

function projectUrl(publicUrl: string, projectId: string): string {
  return `${publicUrl.replace(/\/+$/, "")}/projects/${projectId}`;
}

export function formatErrorsWithContext(
  build: SharedBuild,
  snapshot: ProjectSnapshot | null,
  radius: number,
): string[] {
  if (build.errors.length === 0) return [];
  const textByPath = new Map<string, string>();
  if (snapshot) {
    for (const file of snapshot.files) {
      if (file.kind === "text") textByPath.set(file.path, file.text);
    }
  }
  const lines: string[] = [`errors (${build.errors.length}):`];
  for (const err of build.errors) {
    const loc = err.file && err.line !== null ? `${err.file}:${err.line}` : (err.file ?? "general");
    lines.push(`- ${loc}: ${err.message}`);
    if (err.file && err.line !== null) {
      const source = textByPath.get(err.file);
      if (source !== undefined) {
        const snippet = extractLineSnippet(source, err.line, radius);
        if (snippet) lines.push(snippet);
      }
    }
  }
  return lines;
}

async function formatBuildSummary(
  deps: McpDeps,
  projectId: string,
  build: SharedBuild,
  snapshot: ProjectSnapshot | null,
): Promise<string> {
  const lines = [`outcome: ${build.status} | seq:${build.seq}`];
  if (build.pdfHash) {
    const file = await stat(blobPath(deps.blobDir, build.pdfHash)).catch(() => null);
    const sizePart = file?.isFile() ? ` size:${file.size}B` : "";
    lines.push(
      `pdf: hash:${build.pdfHash}${sizePart} | open:${projectUrl(deps.publicUrl, projectId)}`,
    );
  }
  if (build.errors.length > 0) {
    lines.push(...formatErrorsWithContext(build, snapshot, 2));
  }
  if (build.status === "error") {
    lines.push("hint: pass log to get_compile_result if you need full LaTeX log output.");
  }
  return lines.join("\n");
}

interface LogSliceOptions {
  tail?: number;
  grep?: string;
  offset?: number;
  limit?: number;
}

function formatLogSlice(seq: number, rawLog: string, opts: LogSliceOptions): string {
  const all = splitLines(rawLog);
  const total = all.length;
  if (total === 0) return `log (seq:${seq}, 0 lines): (empty)`;

  const numbered = all.map((text, index) => ({ line: index + 1, text }));
  const filtered = opts.grep
    ? numbered.filter((entry) => entry.text.toLowerCase().includes(opts.grep!.toLowerCase()))
    : numbered;

  if (filtered.length === 0) {
    return `log (seq:${seq}): no lines match "${opts.grep}"`;
  }

  let selected: Array<{ line: number; text: string }>;
  if (opts.offset !== undefined) {
    const start = opts.offset - 1;
    const count = opts.limit ?? DEFAULT_LOG_TAIL;
    selected = filtered.slice(start, start + count);
  } else if (opts.grep !== undefined && opts.tail === undefined) {
    selected = filtered.slice(0, opts.limit ?? DEFAULT_LOG_TAIL);
  } else {
    const count = opts.tail ?? opts.limit ?? DEFAULT_LOG_TAIL;
    selected = filtered.slice(-count);
  }

  if (selected.length === 0) {
    return `log (seq:${seq}): offset ${opts.offset} out of range (${filtered.length} lines)`;
  }

  const out: string[] = [];
  let bytes = 0;
  for (const entry of selected) {
    const formatted = `${entry.line}: ${entry.text}`;
    const size = Buffer.byteLength(formatted, "utf8") + 1;
    if (out.length > 0 && bytes + size > LOG_MAX_BYTES) {
      out.push("... [log output truncated at 32KB]");
      break;
    }
    out.push(formatted);
    bytes += size;
  }

  const first = selected[0]!.line;
  const last = selected[Math.min(selected.length, out.length) - 1]!.line;
  const qualifier = opts.grep
    ? `${filtered.length} matching lines`
    : `lines ${first}-${last}/${total}`;
  return `log (seq:${seq}, ${qualifier}):\n${out.join("\n")}`;
}

export const compileTools: McpTool[] = [
  defineTool({
    name: "compile",
    description: "Compile a LaTeX project and wait for the outcome, errors, and PDF summary.",
    scope: "compile",
    minRole: "viewer",
    rateLimit: "compile",
    annotations: { destructiveHint: false, idempotentHint: true },
    inputSchema: {
      project_id: ProjectId,
      timeout_seconds: z
        .number()
        .int()
        .min(5)
        .max(90)
        .describe("Max wait (default 60s)")
        .optional(),
    },
    async handler({ project_id: projectId, timeout_seconds }, { principal, deps, extra }) {
      const type = await getProjectType(deps.db, projectId);
      if (!type) return errorResult("Project not found.");
      if (type === "markdown") {
        return errorResult(MARKDOWN_COMPILE_MSG);
      }

      const seq = await deps.scheduler.request(projectId, {
        id: principal.user.id,
        name: principal.user.name,
      });
      if (seq === null) return errorResult("Project not found.");

      const timeoutSeconds = timeout_seconds ?? DEFAULT_TIMEOUT_SECONDS;
      const progressToken = extra._meta?.progressToken;
      let progressTimer: ReturnType<typeof setInterval> | null = null;

      if (progressToken !== undefined) {
        const startedAt = Date.now();
        void extra
          .sendNotification({
            method: "notifications/progress",
            params: { progressToken, progress: 0, total: 100, message: `Compiling seq:${seq}` },
          })
          .catch(() => {});
        progressTimer = setInterval(() => {
          const elapsed = Math.floor((Date.now() - startedAt) / 1000);
          void extra
            .sendNotification({
              method: "notifications/progress",
              params: {
                progressToken,
                progress: Math.min(90, Math.max(5, elapsed * 3)),
                total: 100,
                message: `Compiling seq:${seq} (${elapsed}s)`,
              },
            })
            .catch(() => {});
        }, PROGRESS_HEARTBEAT_MS);
      }

      let build: SharedBuild | null;
      try {
        build = await deps.scheduler.waitFor(projectId, seq, timeoutSeconds * 1000);
      } finally {
        if (progressTimer !== null) clearInterval(progressTimer);
      }

      if (progressToken !== undefined) {
        void extra
          .sendNotification({
            method: "notifications/progress",
            params: {
              progressToken,
              progress: 100,
              total: 100,
              message: build
                ? `Compile seq:${build.seq} ${build.status}`
                : `Compile seq:${seq} still running`,
            },
          })
          .catch(() => {});
      }

      if (!build) {
        return textResult(
          `running | seq:${seq} | still compiling after ${timeoutSeconds}s; call get_compile_result with seq:${seq} to check status`,
        );
      }

      const snapshot = await loadProjectSnapshot(deps.snapshots, projectId, type).catch(() => null);
      return textResult(await formatBuildSummary(deps, projectId, build, snapshot));
    },
  }),

  defineTool({
    name: "get_compile_result",
    description:
      "Get the latest compile outcome and errors; pass log only when you need LaTeX log lines.",
    scope: "compile",
    minRole: "viewer",
    annotations: { readOnlyHint: true },
    inputSchema: {
      project_id: ProjectId,
      seq: z.number().int().positive().describe("Expected compile sequence number").optional(),
      log: z
        .object({
          tail: z
            .number()
            .int()
            .min(1)
            .max(500)
            .describe("Last N log lines (default 80)")
            .optional(),
          grep: z.string().min(1).max(200).describe("Case-insensitive substring filter").optional(),
          offset: z.number().int().min(1).describe("1-based start line").optional(),
          limit: z.number().int().min(1).max(500).describe("Max lines (default 80)").optional(),
        })
        .describe("Include filtered slice of the LaTeX compile log")
        .optional(),
    },
    async handler({ project_id: projectId, seq, log }, { deps }) {
      const type = await getProjectType(deps.db, projectId);
      if (!type) return errorResult("Project not found.");
      if (type === "markdown") {
        return errorResult(MARKDOWN_COMPILE_MSG);
      }

      const snapshot = await loadProjectSnapshot(deps.snapshots, projectId, type);
      const latest = snapshot?.builds.latest ?? null;
      const running = deps.scheduler.isRunning(projectId);

      if (seq !== undefined && (!latest || latest.seq < seq)) {
        if (running) {
          return textResult(`running | seq:${seq} | compile still in progress; retry shortly`);
        }
        const latestInfo = latest ? ` (latest is seq:${latest.seq})` : "";
        return textResult(`pending | seq:${seq} | no result yet${latestInfo}`);
      }

      if (!latest) {
        return textResult(
          running
            ? "running | compile in progress"
            : "No compiles yet. Call compile to build this project.",
        );
      }

      const parts = [await formatBuildSummary(deps, projectId, latest, snapshot)];
      if (running) parts.push("note: a newer compile is currently running.");

      if (log !== undefined) {
        const entry = await deps.compileLogs.get(projectId);
        if (!entry) {
          parts.push("log: unavailable (expired or not recorded).");
        } else {
          parts.push(formatLogSlice(entry.seq, entry.log, log));
        }
      }

      return textResult(parts.join("\n"));
    },
  }),
];
