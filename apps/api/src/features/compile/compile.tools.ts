import { getProjectType, projects } from "@backslash/db";
import { FilePath, ProjectId, type SharedBuild } from "@backslash/shared";
import { parseSynctex, pdfSpotFor, sourceAt } from "@backslash/shared/synctex";
import { eq } from "drizzle-orm";
import { readFile, stat } from "node:fs/promises";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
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
const PDF_TEXT_MAX_SPAN = 20;
const PDF_TEXT_MAX_BYTES = 32 * 1024;
const SYNCTEX_MAX_BYTES = 64 * 1024 * 1024;
const gunzipAsync = promisify(gunzip);

const MARKDOWN_COMPILE_MSG =
  "Markdown projects render in the browser and do not compile on the server.";

function truncateUtf8(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString("utf8");
}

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
    const startLine = opts.offset;
    const count = opts.limit ?? DEFAULT_LOG_TAIL;
    selected = filtered.filter((entry) => entry.line >= startLine).slice(0, count);
  } else if (opts.grep !== undefined && opts.tail === undefined) {
    selected = filtered.slice(0, opts.limit ?? DEFAULT_LOG_TAIL);
  } else {
    const count = opts.tail ?? opts.limit ?? DEFAULT_LOG_TAIL;
    selected = filtered.slice(-count);
  }

  if (selected.length === 0) {
    return opts.grep
      ? `log (seq:${seq}): no lines matching "${opts.grep}" at or after line ${opts.offset}`
      : `log (seq:${seq}): offset ${opts.offset} out of range (${total} lines)`;
  }

  const out: string[] = [];
  let bytes = 0;
  let emitted = 0;
  for (const entry of selected) {
    const formatted = `${entry.line}: ${entry.text}`;
    const size = Buffer.byteLength(formatted, "utf8") + 1;
    if (bytes + size > LOG_MAX_BYTES) {
      if (emitted === 0) {
        out.push(truncateUtf8(formatted, LOG_MAX_BYTES));
        emitted = 1;
      }
      out.push("... [log output truncated at 32KB]");
      break;
    }
    out.push(formatted);
    bytes += size;
    emitted++;
  }

  const first = selected[0]!.line;
  const last = selected[emitted - 1]!.line;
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
        if (!entry || entry.seq !== latest.seq) {
          parts.push("log: unavailable (expired or not recorded).");
        } else {
          parts.push(formatLogSlice(entry.seq, entry.log, log));
        }
      }

      return textResult(parts.join("\n"));
    },
  }),

  defineTool({
    name: "render_pdf_page",
    description: "Render a single page of the latest compiled PDF as a PNG image.",
    scope: "compile",
    minRole: "viewer",
    annotations: { readOnlyHint: true },
    inputSchema: {
      project_id: ProjectId,
      page: z
        .number()
        .int()
        .min(1)
        .max(2000)
        .describe("1-based page number (default 1)")
        .optional(),
      dpi: z
        .number()
        .int()
        .min(72)
        .max(200)
        .describe("Render resolution in DPI (default 120)")
        .optional(),
    },
    async handler({ project_id: projectId, page, dpi }, { deps }) {
      const [project] = await deps.db
        .select({ kind: projects.kind, pdfHash: projects.pdfHash })
        .from(projects)
        .where(eq(projects.id, projectId))
        .limit(1);
      if (!project) return errorResult("Project not found.");
      if (project.kind === "markdown") return errorResult(MARKDOWN_COMPILE_MSG);
      if (!project.pdfHash) return errorResult("No compiled PDF yet; run compile first.");

      const resolvedPage = page ?? 1;
      const resolvedDpi = dpi ?? 120;
      const result = await deps.pdf.inspect({
        kind: "render",
        pdfHash: project.pdfHash,
        page: resolvedPage,
        dpi: resolvedDpi,
      });
      if (result.kind === "error") return errorResult(result.message);
      if (result.kind !== "render") return errorResult("Unexpected PDF inspection result.");

      const buf = await readFile(deps.pdf.cachePath(result.cacheFile)).catch(() => null);
      if (!buf) return errorResult("Rendered PDF page could not be read; try again.");
      return {
        text: `pdf page ${result.page}/${result.totalPages} | dpi:${resolvedDpi} | ${result.size}B`,
        image: { data: buf.toString("base64"), mimeType: "image/png" },
      };
    },
  }),

  defineTool({
    name: "extract_pdf_text",
    description: "Extract plain text from a page range of the latest compiled PDF (max 20 pages).",
    scope: "compile",
    minRole: "viewer",
    annotations: { readOnlyHint: true },
    inputSchema: {
      project_id: ProjectId,
      from_page: z
        .number()
        .int()
        .min(1)
        .max(2000)
        .describe("1-based start page (default 1)")
        .optional(),
      to_page: z
        .number()
        .int()
        .min(1)
        .max(2000)
        .describe("1-based end page (default from_page + 4, max 20-page span)")
        .optional(),
    },
    async handler({ project_id: projectId, from_page, to_page }, { deps }) {
      const [project] = await deps.db
        .select({ kind: projects.kind, pdfHash: projects.pdfHash })
        .from(projects)
        .where(eq(projects.id, projectId))
        .limit(1);
      if (!project) return errorResult("Project not found.");
      if (project.kind === "markdown") return errorResult(MARKDOWN_COMPILE_MSG);
      if (!project.pdfHash) return errorResult("No compiled PDF yet; run compile first.");

      const fromPage = from_page ?? 1;
      const toPage = to_page ?? Math.min(2000, fromPage + 4);
      if (toPage < fromPage) {
        return errorResult("to_page must be greater than or equal to from_page.");
      }
      if (toPage - fromPage + 1 > PDF_TEXT_MAX_SPAN) {
        return errorResult(
          `Page range cannot exceed ${PDF_TEXT_MAX_SPAN} pages; request a smaller range.`,
        );
      }

      const result = await deps.pdf.inspect({
        kind: "text",
        pdfHash: project.pdfHash,
        fromPage,
        toPage,
      });
      if (result.kind === "error") return errorResult(result.message);
      if (result.kind !== "text") return errorResult("Unexpected PDF inspection result.");

      let body = result.text;
      let truncated = result.truncated;
      if (Buffer.byteLength(body, "utf8") > PDF_TEXT_MAX_BYTES) {
        body = truncateUtf8(body, PDF_TEXT_MAX_BYTES);
        truncated = true;
      }

      const header = `pdf text | pages ${result.fromPage}-${result.toPage}/${result.totalPages}`;
      if (truncated) {
        const nextHint =
          result.toPage < result.totalPages
            ? ` or continue with from_page: ${result.toPage + 1}`
            : "";
        return textResult(
          `${header}\n${body}\n... [truncated at 32KB; request a smaller page range${nextHint}]`,
        );
      }
      return textResult(body.length > 0 ? `${header}\n${body}` : `${header}\n(no text)`);
    },
  }),

  defineTool({
    name: "synctex_lookup",
    description: "Map between LaTeX source lines and PDF coordinates using SyncTeX.",
    scope: "compile",
    minRole: "viewer",
    annotations: { readOnlyHint: true },
    inputSchema: {
      project_id: ProjectId,
      direction: z.enum(["forward", "inverse"]),
      path: FilePath.describe("Source file path (required for forward)").optional(),
      line: z
        .number()
        .int()
        .min(1)
        .describe("1-based source line (required for forward)")
        .optional(),
      page: z.number().int().min(1).describe("1-based PDF page (required for inverse)").optional(),
      x: z.number().describe("PDF x coordinate in points (required for inverse)").optional(),
      y: z.number().describe("PDF y coordinate in points (required for inverse)").optional(),
    },
    async handler({ project_id: projectId, direction, path, line, page, x, y }, { deps }) {
      const [project] = await deps.db
        .select({ kind: projects.kind, synctexHash: projects.synctexHash })
        .from(projects)
        .where(eq(projects.id, projectId))
        .limit(1);
      if (!project) return errorResult("Project not found.");
      if (project.kind === "markdown") return errorResult(MARKDOWN_COMPILE_MSG);

      if (direction === "forward" && (path === undefined || line === undefined)) {
        return errorResult("Forward lookup requires path and line.");
      }
      if (direction === "inverse" && (page === undefined || x === undefined || y === undefined)) {
        return errorResult("Inverse lookup requires page, x, and y.");
      }
      if (!project.synctexHash) {
        return errorResult("No SyncTeX data yet; run compile first.");
      }

      const compressed = await readFile(blobPath(deps.blobDir, project.synctexHash)).catch(
        () => null,
      );
      if (!compressed) return errorResult("SyncTeX file missing on server; run compile again.");

      let raw: Buffer;
      try {
        raw = await gunzipAsync(compressed, { maxOutputLength: SYNCTEX_MAX_BYTES });
      } catch {
        return errorResult("Failed to decompress SyncTeX data.");
      }

      const synctex = parseSynctex(raw.toString("utf8"));

      if (direction === "forward") {
        const spot = pdfSpotFor(synctex, path!, line!);
        if (!spot) return errorResult(`No PDF location found for ${path}:${line}.`);
        const rects = spot.rects
          .map(
            (r) =>
              `${r.left.toFixed(1)},${r.top.toFixed(1)}-${r.right.toFixed(1)},${r.bottom.toFixed(1)}`,
          )
          .join("; ");
        return textResult(`page:${spot.page} | rects:${rects}`);
      }

      const snapshot = await loadProjectSnapshot(deps.snapshots, projectId, project.kind);
      if (!snapshot) return errorResult("Project files unavailable.");
      const textByPath = new Map<string, string>();
      for (const file of snapshot.files) {
        if (file.kind === "text") textByPath.set(file.path, file.text);
      }
      const loc = sourceAt(synctex, page!, x!, y!, (p) => textByPath.has(p));
      if (!loc) return errorResult(`No source location found for page ${page} at (${x}, ${y}).`);
      const source = textByPath.get(loc.file) ?? "";
      const snippet = extractLineSnippet(source, loc.line, 1);
      return textResult(
        snippet ? `${loc.file}:${loc.line}\n${snippet}` : `${loc.file}:${loc.line}`,
      );
    },
  }),
];
