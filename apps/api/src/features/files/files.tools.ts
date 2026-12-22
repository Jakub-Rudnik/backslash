import { getProjectType } from "@backslash/db";
import { FilePath, ProjectId } from "@backslash/shared";
import { BuiltInStyle, isInFolder } from "@backslash/shared/doc";
import { TextEdit } from "@backslash/shared/doc-ops";
import { buildMarkdownOutline, buildOutline } from "@backslash/shared/outline";
import { searchProjectFiles, type SearchableFile } from "@backslash/shared/search";
import * as z from "zod";
import { defineTool, errorResult, textResult, type McpTool } from "../mcp/mcp.tool.ts";
import { loadProjectSnapshot, splitLines } from "./files.service.ts";

const READ_MAX_BYTES = 32 * 1024;
const DEFAULT_READ_LIMIT = 250;
const DEFAULT_SEARCH_LIMIT = 50;

function formatReadSlice(
  path: string,
  version: string,
  text: string,
  offset: number,
  limit: number,
): string {
  const lines = splitLines(text);
  const total = lines.length;
  if (total === 0) return `${path} | lines 0-0/0 | v:${version}\n(empty file)`;
  if (offset > total) {
    return `${path} | lines 0-0/${total} | v:${version}\nOffset ${offset} is past end of file (${total} lines).`;
  }

  const out: string[] = [];
  let usedBytes = 0;
  let end = offset - 1;
  const maxIndex = Math.min(total, offset - 1 + limit);

  for (let i = offset - 1; i < maxIndex; i++) {
    let raw = lines[i] ?? "";
    const prefix = `${i + 1}: `;
    let formatted = prefix + raw;
    let bytes = Buffer.byteLength(formatted, "utf8") + 1;

    if (out.length === 0 && bytes > READ_MAX_BYTES) {
      const budget = Math.max(64, READ_MAX_BYTES - Buffer.byteLength(prefix, "utf8") - 32);
      raw = Buffer.from(raw, "utf8").subarray(0, budget).toString("utf8");
      formatted = `${prefix}${raw}... [line truncated]`;
      bytes = Buffer.byteLength(formatted, "utf8") + 1;
    } else if (out.length > 0 && usedBytes + bytes > READ_MAX_BYTES) {
      break;
    }

    out.push(formatted);
    usedBytes += bytes;
    end = i + 1;
  }

  const header = `${path} | lines ${offset}-${end}/${total} | v:${version}`;
  if (end < total) {
    out.push(`... ${total - end} more lines; call read_file with offset: ${end + 1} to continue`);
  }
  return `${header}\n${out.join("\n")}`;
}

export const fileTools: McpTool[] = [
  defineTool({
    name: "list_files",
    description: "List files and empty folders in a project, optionally filtered by path prefix.",
    scope: "projects:read",
    minRole: "viewer",
    annotations: { readOnlyHint: true },
    inputSchema: {
      project_id: ProjectId,
      prefix: z.string().max(200).optional(),
    },
    async handler({ project_id: projectId, prefix }, { deps }) {
      const type = await getProjectType(deps.db, projectId);
      if (!type) return errorResult("Project not found.");
      const snapshot = await loadProjectSnapshot(deps.snapshots, projectId, type);
      if (!snapshot) return errorResult("Project files unavailable.");

      const normPrefix = prefix ? prefix.replace(/^\/+/, "") : "";
      const files = normPrefix
        ? snapshot.files.filter((f) => f.path.startsWith(normPrefix))
        : snapshot.files;
      const emptyFolders = snapshot.folders.filter((folder) => {
        if (normPrefix && !folder.startsWith(normPrefix)) return false;
        return !snapshot.files.some((f) => isInFolder(f.path, folder));
      });

      if (files.length === 0 && emptyFolders.length === 0) {
        return textResult(
          normPrefix ? `No files match prefix "${normPrefix}".` : "Project has no files.",
        );
      }

      const lines = files.map((file) => {
        const mainTag = file.path === snapshot.mainFile ? " | main" : "";
        if (file.kind === "text") {
          return `${file.path} | text | ${file.lines}L | ${file.bytes}B | v:${file.version}${mainTag}`;
        }
        return `${file.path} | uploaded | ${file.size}B`;
      });
      for (const folder of emptyFolders) lines.push(`${folder}/ | folder`);
      return textResult(lines.join("\n"));
    },
  }),

  defineTool({
    name: "read_file",
    description: "Read numbered lines from a text file (or metadata for an uploaded binary file).",
    scope: "projects:read",
    minRole: "viewer",
    annotations: { readOnlyHint: true },
    inputSchema: {
      project_id: ProjectId,
      path: FilePath,
      offset: z.number().int().min(1).describe("1-based start line (default 1)").optional(),
      limit: z.number().int().min(1).max(2000).describe("Max lines (default 250)").optional(),
    },
    async handler({ project_id: projectId, path, offset, limit }, { deps }) {
      const type = await getProjectType(deps.db, projectId);
      if (!type) return errorResult("Project not found.");
      const snapshot = await loadProjectSnapshot(deps.snapshots, projectId, type);
      if (!snapshot) return errorResult("Project files unavailable.");

      const file = snapshot.files.find((f) => f.path === path);
      if (!file) {
        return errorResult(`File not found: ${path}. Call list_files to see project files.`);
      }
      if (file.kind === "blob") {
        return textResult(
          `${file.path} | uploaded | ${file.size}B | sha256:${file.hash}\nUploaded binary files cannot be read as text.`,
        );
      }
      return textResult(
        formatReadSlice(
          file.path,
          file.version,
          file.text,
          offset ?? 1,
          limit ?? DEFAULT_READ_LIMIT,
        ),
      );
    },
  }),

  defineTool({
    name: "search_project",
    description: "Case-insensitive literal or regex search across project text files.",
    scope: "projects:read",
    minRole: "viewer",
    annotations: { readOnlyHint: true },
    inputSchema: {
      project_id: ProjectId,
      query: z.string().min(1).max(200),
      regex: z.boolean().describe("Treat query as regex (default false)").optional(),
      glob: z.string().max(200).describe("Optional file path glob filter").optional(),
      context_lines: z
        .number()
        .int()
        .min(0)
        .max(3)
        .describe("Lines before/after each match (default 0)")
        .optional(),
      limit: z.number().int().min(1).max(200).describe("Max matches (default 50)").optional(),
    },
    async handler({ project_id: projectId, query, regex, glob, context_lines, limit }, { deps }) {
      const type = await getProjectType(deps.db, projectId);
      if (!type) return errorResult("Project not found.");
      const snapshot = await loadProjectSnapshot(deps.snapshots, projectId, type);
      if (!snapshot) return errorResult("Project files unavailable.");

      const searchable: SearchableFile[] = snapshot.files.flatMap((file) =>
        file.kind === "text" ? [{ id: file.id, path: file.path, text: file.text }] : [],
      );

      const contextLines = context_lines ?? 0;
      const maxMatches = limit ?? DEFAULT_SEARCH_LIMIT;
      let result;
      try {
        result = searchProjectFiles(searchable, query, {
          regex,
          glob,
          contextLines,
          limit: maxMatches,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : "Invalid pattern";
        return errorResult(`Invalid regex (${message}); pass regex: false for literal search.`);
      }

      if (result.files.length === 0) return textResult("No matches.");

      const out: string[] = [];
      for (const file of result.files) {
        out.push(`${file.path}:`);
        if (contextLines === 0) {
          const seenLines = new Set<number>();
          for (const match of file.matches) {
            if (seenLines.has(match.line)) continue;
            seenLines.add(match.line);
            out.push(`  ${match.line}: ${match.text}`);
          }
          continue;
        }
        const linesByNumber = new Map<number, { text: string; isMatch: boolean }>();
        for (const match of file.matches) {
          const blockStart = match.line - match.before.length;
          for (let i = 0; i < match.before.length; i++) {
            const lineNum = blockStart + i;
            if (!linesByNumber.has(lineNum)) {
              linesByNumber.set(lineNum, { text: match.before[i] ?? "", isMatch: false });
            }
          }
          linesByNumber.set(match.line, { text: match.text, isMatch: true });
          for (let i = 0; i < match.after.length; i++) {
            const lineNum = match.line + 1 + i;
            if (!linesByNumber.has(lineNum)) {
              linesByNumber.set(lineNum, { text: match.after[i] ?? "", isMatch: false });
            }
          }
        }
        const ordered = Array.from(linesByNumber.keys()).toSorted((a, b) => a - b);
        let prevLine = -1;
        for (const lineNum of ordered) {
          if (prevLine !== -1 && lineNum > prevLine + 1) out.push("  --");
          const entry = linesByNumber.get(lineNum)!;
          out.push(`  ${lineNum}${entry.isMatch ? ":" : "-"} ${entry.text}`);
          prevLine = lineNum;
        }
      }
      if (result.truncated) {
        out.push(
          `... truncated at ${maxMatches} matches; narrow with glob or a more specific query.`,
        );
      }
      return textResult(out.join("\n"));
    },
  }),

  defineTool({
    name: "get_outline",
    description: "Get the heading outline of a project (or a specific file) with line numbers.",
    scope: "projects:read",
    minRole: "viewer",
    annotations: { readOnlyHint: true },
    inputSchema: {
      project_id: ProjectId,
      path: FilePath.optional(),
    },
    async handler({ project_id: projectId, path }, { deps }) {
      const type = await getProjectType(deps.db, projectId);
      if (!type) return errorResult("Project not found.");
      const snapshot = await loadProjectSnapshot(deps.snapshots, projectId, type);
      if (!snapshot) return errorResult("Project files unavailable.");

      const textByPath = new Map<string, string>();
      for (const file of snapshot.files) {
        if (file.kind === "text") textByPath.set(file.path, file.text);
      }

      const targetPath = path ?? snapshot.mainFile;
      if (!targetPath) {
        return errorResult("No main file found. Pass path or call list_files.");
      }
      const targetText = textByPath.get(targetPath);
      if (targetText === undefined) {
        return errorResult(`Text file not found: ${targetPath}. Call list_files to see files.`);
      }

      const headings =
        type === "markdown"
          ? buildMarkdownOutline(targetPath, targetText)
          : buildOutline(targetPath, (p) => textByPath.get(p) ?? null);

      if (headings.length === 0) return textResult(`No headings found in ${targetPath}.`);
      const minLevel = Math.min(...headings.map((h) => h.level));
      const lines = headings.map(
        (h) => `${"  ".repeat(h.level - minLevel)}${h.title} (${h.path}:${h.line})`,
      );
      return textResult(lines.join("\n"));
    },
  }),

  defineTool({
    name: "edit_file",
    description:
      "Apply exact-string replacements atomically; each old_string must match once unless replace_all is true.",
    scope: "files:write",
    minRole: "editor",
    annotations: { destructiveHint: false, idempotentHint: false },
    inputSchema: {
      project_id: ProjectId,
      path: FilePath,
      edits: z.array(TextEdit).min(1).max(50),
    },
    async handler({ project_id: projectId, path, edits }, { deps }) {
      const type = await getProjectType(deps.db, projectId);
      if (!type) return errorResult("Project not found.");
      const result = await deps.ops(projectId, {
        type,
        ops: [{ op: "editText", path, edits }],
      });
      return textResult(
        `ok | ${path} | v:${result.versions[path] ?? ""} | applied:${edits.length}`,
      );
    },
  }),

  defineTool({
    name: "write_file",
    description:
      "Create a new text file (omit expected_version), or overwrite an existing one with the v: hash from read_file/list_files.",
    scope: "files:write",
    minRole: "editor",
    annotations: { destructiveHint: true, idempotentHint: true },
    inputSchema: {
      project_id: ProjectId,
      path: FilePath,
      content: z.string(),
      expected_version: z
        .string()
        .min(1)
        .max(64)
        .describe("Required to overwrite an existing file (v: hash); omit to create")
        .optional(),
    },
    async handler({ project_id: projectId, path, content, expected_version }, { deps }) {
      const type = await getProjectType(deps.db, projectId);
      if (!type) return errorResult("Project not found.");
      const result = await deps.ops(projectId, {
        type,
        ops: [
          {
            op: "writeText",
            path,
            content,
            ...(expected_version !== undefined ? { expectedVersion: expected_version } : {}),
          },
        ],
      });
      return textResult(`ok | ${path} | v:${result.versions[path] ?? ""}`);
    },
  }),

  defineTool({
    name: "move_path",
    description: "Rename or move a file or folder within a project.",
    scope: "files:write",
    minRole: "editor",
    annotations: { destructiveHint: false, idempotentHint: false },
    inputSchema: {
      project_id: ProjectId,
      from: FilePath,
      to: FilePath,
    },
    async handler({ project_id: projectId, from, to }, { deps }) {
      const type = await getProjectType(deps.db, projectId);
      if (!type) return errorResult("Project not found.");
      await deps.ops(projectId, {
        type,
        ops: [{ op: "movePath", from, to }],
      });
      return textResult(`ok | moved ${from} -> ${to}`);
    },
  }),

  defineTool({
    name: "delete_file",
    description: "Delete a single file from a project (parent folders are preserved).",
    scope: "files:write",
    minRole: "editor",
    annotations: { destructiveHint: true, idempotentHint: false },
    inputSchema: {
      project_id: ProjectId,
      path: FilePath,
    },
    async handler({ project_id: projectId, path }, { deps }) {
      const type = await getProjectType(deps.db, projectId);
      if (!type) return errorResult("Project not found.");
      await deps.ops(projectId, {
        type,
        ops: [{ op: "deleteFile", path }],
      });
      return textResult(`ok | deleted ${path}`);
    },
  }),

  defineTool({
    name: "set_main_file",
    description: "Set the main .tex (LaTeX) or .md (Markdown) file of a project.",
    scope: "files:write",
    minRole: "editor",
    annotations: { destructiveHint: false, idempotentHint: true },
    inputSchema: {
      project_id: ProjectId,
      path: FilePath,
    },
    async handler({ project_id: projectId, path }, { deps }) {
      const type = await getProjectType(deps.db, projectId);
      if (!type) return errorResult("Project not found.");
      await deps.ops(projectId, {
        type,
        ops: [{ op: "setMainFile", path }],
      });
      return textResult(`ok | mainFile: ${path}`);
    },
  }),

  defineTool({
    name: "set_markdown_style",
    description:
      "Set the built-in reader style and/or custom CSS style sheet for a Markdown project.",
    scope: "files:write",
    minRole: "editor",
    annotations: { destructiveHint: false, idempotentHint: true },
    inputSchema: {
      project_id: ProjectId,
      style: BuiltInStyle.describe("Built-in reader style").optional(),
      style_sheet: FilePath.nullable()
        .describe("Project .css file path, or null to clear")
        .optional(),
    },
    async handler({ project_id: projectId, style, style_sheet }, { deps }) {
      if (style === undefined && style_sheet === undefined) {
        return errorResult("Provide at least one of style or style_sheet.");
      }
      const type = await getProjectType(deps.db, projectId);
      if (!type) return errorResult("Project not found.");
      await deps.ops(projectId, {
        type,
        ops: [
          {
            op: "setStyle",
            ...(style !== undefined ? { style } : {}),
            ...(style_sheet !== undefined ? { styleSheet: style_sheet } : {}),
          },
        ],
      });
      const parts = ["ok"];
      if (style !== undefined) parts.push(`style:${style}`);
      if (style_sheet !== undefined) parts.push(`style_sheet:${style_sheet ?? "none"}`);
      return textResult(parts.join(" | "));
    },
  }),
];
