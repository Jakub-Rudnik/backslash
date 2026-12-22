import { getProjectType } from "@backslash/db";
import { ProjectId, ProjectName, ProjectType } from "@backslash/shared";
import { DEFAULT_MAIN_FILE, getMainFile } from "@backslash/shared/doc";
import { randomBytes } from "node:crypto";
import { stat } from "node:fs/promises";
import * as Y from "yjs";
import * as z from "zod";
import { MB } from "../../lib/usage.ts";
import { blobPath } from "../blobs/blob.store.ts";
import { loadProjectSnapshot } from "../files/files.service.ts";
import { defineTool, errorResult, textResult, type McpTool } from "../mcp/mcp.tool.ts";
import { duplicateProject, StorageFullError } from "./projects.duplicate.ts";
import {
  assertProjectQuota,
  createUserProject,
  getUserProject,
  listUserProjects,
} from "./projects.service.ts";

function projectUrl(publicUrl: string, projectId: string): string {
  return `${publicUrl.replace(/\/+$/, "")}/projects/${projectId}`;
}

const DEFAULT_LIST_LIMIT = 30;

export const projectTools: McpTool[] = [
  defineTool({
    name: "list_projects",
    description: "List accessible projects, optionally filtered by name substring.",
    scope: "projects:read",
    annotations: { readOnlyHint: true },
    inputSchema: {
      query: z.string().trim().max(100).describe("Case-insensitive name filter").optional(),
      limit: z.number().int().min(1).max(100).describe("Max results (default 30)").optional(),
    },
    async handler({ query, limit }, { principal, deps }) {
      const all = await listUserProjects(deps.db, principal.user.id, principal.projectIds);
      const needle = query?.toLowerCase();
      const filtered = needle ? all.filter((p) => p.name.toLowerCase().includes(needle)) : all;
      if (filtered.length === 0) {
        return textResult(needle ? `No projects match "${query}".` : "No accessible projects.");
      }
      const cap = limit ?? DEFAULT_LIST_LIMIT;
      const shown = filtered.slice(0, cap);
      const lines = shown.map(
        (p) => `${p.id} | ${p.type} | ${p.role} | ${p.name} | updated:${p.updatedAt}`,
      );
      if (filtered.length > shown.length) {
        lines.push(`... showing ${shown.length} of ${filtered.length}; pass query or limit`);
      }
      return textResult(lines.join("\n"));
    },
  }),

  defineTool({
    name: "get_project",
    description: "Get project metadata, settings, file counts, and latest compile summary.",
    scope: "projects:read",
    minRole: "viewer",
    annotations: { readOnlyHint: true },
    inputSchema: {
      project_id: ProjectId,
    },
    async handler({ project_id: projectId }, { principal, deps }) {
      const project = await getUserProject(deps.db, principal.user.id, projectId);
      if (!project) return errorResult("Project not found.");
      const snapshot = await loadProjectSnapshot(deps.snapshots, projectId, project.type);

      const lines = [
        `id: ${project.id}`,
        `name: ${project.name}`,
        `type: ${project.type}`,
        `role: ${project.role}`,
        `owner: ${project.ownerName}`,
        `updated: ${project.updatedAt}`,
      ];

      if (snapshot) {
        const textCount = snapshot.files.filter((f) => f.kind === "text").length;
        const blobCount = snapshot.files.length - textCount;
        lines.push(`mainFile: ${snapshot.mainFile ?? "(none)"}`);
        lines.push(`imageFolder: ${snapshot.imageFolder}`);
        if (project.type === "markdown") {
          lines.push(
            snapshot.styleSheet
              ? `style: ${snapshot.style} | styleSheet: ${snapshot.styleSheet}`
              : `style: ${snapshot.style}`,
          );
        }
        lines.push(`files: ${snapshot.files.length} (${textCount} text, ${blobCount} uploaded)`);

        if (project.type === "latex") {
          const latest = snapshot.builds.latest;
          if (latest) {
            lines.push(
              `compile: ${latest.status} | seq:${latest.seq} | errors:${latest.errors.length} | by:${latest.by} | at:${new Date(latest.at).toISOString()}`,
            );
          } else {
            lines.push("compile: none");
          }

          const pdfHash = snapshot.builds.pdf?.pdfHash ?? null;
          if (pdfHash) {
            const file = await stat(blobPath(deps.blobDir, pdfHash)).catch(() => null);
            const sizePart = file?.isFile() ? ` size:${file.size}B` : "";
            lines.push(
              `pdf: hash:${pdfHash}${sizePart} | open:${projectUrl(deps.publicUrl, project.id)}`,
            );
          }
        }
      }

      return textResult(lines.join("\n"));
    },
  }),

  defineTool({
    name: "create_project",
    description: "Create a new LaTeX or Markdown project (defaults to latex).",
    scope: "projects:write",
    requireAllProjects: true,
    rateLimit: "createProject",
    annotations: { destructiveHint: false, idempotentHint: false },
    inputSchema: {
      name: ProjectName,
      type: ProjectType.describe("Project type (default: latex)").optional(),
    },
    async handler({ name, type }, { principal, deps }) {
      const resolvedType = type ?? "latex";
      const created = await createUserProject(deps.db, deps.quotas, principal.user.id, {
        name,
        type: resolvedType,
      });
      const mainFile = DEFAULT_MAIN_FILE[resolvedType];
      return textResult(
        `ok | id:${created.id} | type:${resolvedType} | main:${mainFile} | name:${name} | open:${projectUrl(deps.publicUrl, created.id)}`,
      );
    },
  }),

  defineTool({
    name: "duplicate_project",
    description: "Duplicate an accessible project into a new project owned by you.",
    scope: "projects:write",
    minRole: "viewer",
    requireAllProjects: true,
    rateLimit: "createProject",
    annotations: { destructiveHint: false, idempotentHint: false },
    inputSchema: {
      project_id: ProjectId,
      name: ProjectName,
    },
    async handler({ project_id: projectId, name }, { principal, deps }) {
      await assertProjectQuota(deps.db, deps.quotas, principal.user.id);
      const type = await getProjectType(deps.db, projectId);
      if (!type) return errorResult("Project not found.");

      const state = await deps.snapshots(projectId);
      let mainFile = DEFAULT_MAIN_FILE[type];
      if (state) {
        const doc = new Y.Doc();
        try {
          Y.applyUpdate(doc, state);
          mainFile = getMainFile(doc, type)?.path ?? mainFile;
        } finally {
          doc.destroy();
        }
      }

      const id = randomBytes(12).toString("base64url");
      try {
        await duplicateProject(deps.db, deps.quotas, {
          id,
          type,
          sourceId: projectId,
          ownerId: principal.user.id,
          name,
          state,
        });
      } catch (err) {
        if (err instanceof StorageFullError) {
          const limit = Math.round(err.limit / MB);
          return errorResult(`Not enough storage for the copy (${limit} MB).`);
        }
        throw err;
      }

      return textResult(
        `ok | id:${id} | type:${type} | main:${mainFile} | name:${name} | open:${projectUrl(deps.publicUrl, id)}`,
      );
    },
  }),
];
