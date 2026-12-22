import { ProjectId, ProjectName, ProjectType } from "@backslash/shared";
import { stat } from "node:fs/promises";
import { blobPath } from "../blobs/blob.store.ts";
import { loadProjectSnapshot } from "../files/files.service.ts";
import { defineTool, errorResult, textResult, type McpTool } from "../mcp/mcp.tool.ts";
import { createUserProject, getUserProject, listUserProjects } from "./projects.service.ts";

function projectUrl(publicUrl: string, projectId: string): string {
  return `${publicUrl.replace(/\/+$/, "")}/projects/${projectId}`;
}

export const projectTools: McpTool[] = [
  defineTool({
    name: "list_projects",
    description: "List projects accessible to this token.",
    scope: "projects:read",
    annotations: { readOnlyHint: true },
    inputSchema: {},
    async handler(_args, { principal, deps }) {
      const projects = await listUserProjects(deps.db, principal.user.id, principal.projectIds);
      if (projects.length === 0) return textResult("No accessible projects.");
      const lines = projects.map(
        (p) => `${p.id} | ${p.type} | ${p.role} | ${p.name} | updated:${p.updatedAt}`,
      );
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
      projectId: ProjectId,
    },
    async handler({ projectId }, { principal, deps }) {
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
              `pdf: hash:${pdfHash}${sizePart} url:${projectUrl(deps.publicUrl, project.id)}`,
            );
          }
        }
      }

      return textResult(lines.join("\n"));
    },
  }),

  defineTool({
    name: "create_project",
    description: "Create a new LaTeX or Markdown project.",
    scope: "projects:write",
    requireAllProjects: true,
    rateLimit: "createProject",
    annotations: { destructiveHint: false, idempotentHint: false },
    inputSchema: {
      name: ProjectName,
      type: ProjectType.optional(),
    },
    async handler({ name, type }, { principal, deps }) {
      const resolvedType = type ?? "latex";
      const created = await createUserProject(deps.db, deps.quotas, principal.user.id, {
        name,
        type: resolvedType,
      });
      return textResult(
        `ok | id:${created.id} | type:${resolvedType} | name:${name} | url:${projectUrl(deps.publicUrl, created.id)}`,
      );
    },
  }),
];
