import { getProjectType } from "@backslash/db";
import { FilePath, ProjectId } from "@backslash/shared";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { authorizeProject } from "../../lib/access.ts";
import { consumeRateLimit } from "../../lib/rate-limit.ts";
import { compileTools, formatErrorsWithContext } from "../compile/compile.tools.ts";
import { loadProjectSnapshot, mimeTypeForPath } from "../files/files.service.ts";
import { fileTools } from "../files/files.tools.ts";
import { listUserProjects } from "../projects/projects.service.ts";
import { projectTools } from "../projects/projects.tools.ts";
import type { McpPrincipal } from "./mcp.auth.ts";
import { defineTool, type McpDeps, type McpTool } from "./mcp.tool.ts";

const MAX_LISTED_RESOURCE_PROJECTS = 50;

const SERVER_INSTRUCTIONS = [
  "Backslash hosts collaborative LaTeX (default main: main.tex) and Markdown (default main: README.md) projects.",
  "Use relative file paths with no leading slash.",
  "Read files before editing; prefer edit_file over write_file (edits sync live to collaborators).",
  "Use compile to verify LaTeX projects (Markdown projects render in the browser and do not compile).",
  "Pass log to get_compile_result only when compile errors need more detail.",
  "Use render_pdf_page, extract_pdf_text, and synctex_lookup to inspect compiled PDFs.",
  "Upload binary files via PUT /api/mcp/projects/<id>/files/<path> with Content-Type: application/octet-stream and Bearer auth.",
  "Also available: backslash:// file and compile-log resources, plus the fix-compile-errors prompt.",
].join(" ");

export const ALL_TOOLS: McpTool[] = [...projectTools, ...fileTools, ...compileTools];

function variableString(value: string | string[] | undefined): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.join("/");
  return "";
}

function decodePathVariable(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

async function assertMcpRateLimit(deps: McpDeps, userId: string): Promise<void> {
  const decision = await consumeRateLimit(deps.rateLimits, `user:${userId}`, "mcp");
  if (!decision.allowed) {
    throw new Error(`Rate limit exceeded; retry in ${decision.retryAfter}s.`);
  }
}

async function assertProjectViewer(
  principal: McpPrincipal,
  deps: McpDeps,
  rawProjectId: string,
): Promise<string> {
  const parsed = ProjectId.safeParse(rawProjectId);
  if (!parsed.success) throw new Error("Invalid projectId");
  const projectId = parsed.data;
  if (principal.projectIds !== null && !principal.projectIds.has(projectId)) {
    throw new Error("Project not found or not allowed by this token");
  }
  const auth = await authorizeProject(deps.db, principal.user.id, projectId, "viewer");
  if ("error" in auth) {
    throw new Error(auth.error === "not-found" ? "Project not found" : "Access denied");
  }
  return projectId;
}

function registerFileResource(server: McpServer, principal: McpPrincipal, deps: McpDeps): void {
  const template = new ResourceTemplate("backslash://projects/{projectId}/files/{+path}", {
    list: async () => {
      await assertMcpRateLimit(deps, principal.user.id);
      const projects = (
        await listUserProjects(deps.db, principal.user.id, principal.projectIds)
      ).slice(0, MAX_LISTED_RESOURCE_PROJECTS);
      const snapshots = await Promise.all(
        projects.map(async (project) => ({
          project,
          snapshot: await loadProjectSnapshot(deps.snapshots, project.id, project.type).catch(
            () => null,
          ),
        })),
      );
      const resources = snapshots.flatMap(({ project, snapshot }) => {
        if (!snapshot) return [];
        return snapshot.files.flatMap((file) =>
          file.kind === "text"
            ? [
                {
                  uri: `backslash://projects/${project.id}/files/${file.path}`,
                  name: `${project.name}: ${file.path}`,
                  mimeType: mimeTypeForPath(file.path),
                },
              ]
            : [],
        );
      });
      return { resources };
    },
  });

  server.registerResource(
    "project-file",
    template,
    {
      title: "Project file",
      description: "Read a file inside an accessible Backslash project.",
    },
    async (uri, variables) => {
      await assertMcpRateLimit(deps, principal.user.id);
      const projectId = await assertProjectViewer(
        principal,
        deps,
        variableString(variables.projectId),
      );
      const parsedPath = FilePath.safeParse(decodePathVariable(variableString(variables.path)));
      if (!parsedPath.success) throw new Error("Invalid file path");
      const type = await getProjectType(deps.db, projectId);
      if (!type) throw new Error("Project not found");
      const snapshot = await loadProjectSnapshot(deps.snapshots, projectId, type);
      if (!snapshot) throw new Error("Project files unavailable");
      const file = snapshot.files.find((f) => f.path === parsedPath.data);
      if (!file) throw new Error(`File not found: ${parsedPath.data}`);

      if (file.kind === "blob") {
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "text/plain",
              text: `${file.path} | uploaded | ${file.size}B | sha256:${file.hash}`,
            },
          ],
        };
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: mimeTypeForPath(file.path),
            text: file.text,
          },
        ],
      };
    },
  );
}

function registerCompileLogResource(
  server: McpServer,
  principal: McpPrincipal,
  deps: McpDeps,
): void {
  const template = new ResourceTemplate("backslash://projects/{projectId}/compile-log", {
    list: async () => {
      await assertMcpRateLimit(deps, principal.user.id);
      const projects = (await listUserProjects(deps.db, principal.user.id, principal.projectIds))
        .filter((p) => p.type === "latex")
        .slice(0, MAX_LISTED_RESOURCE_PROJECTS);
      return {
        resources: projects.map((project) => ({
          uri: `backslash://projects/${project.id}/compile-log`,
          name: `${project.name} compile log`,
          mimeType: "text/plain",
        })),
      };
    },
  });

  server.registerResource(
    "compile-log",
    template,
    {
      title: "Latest compile log",
      description: "Read the latest LaTeX compile log for a project.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      await assertMcpRateLimit(deps, principal.user.id);
      const projectId = await assertProjectViewer(
        principal,
        deps,
        variableString(variables.projectId),
      );
      const type = await getProjectType(deps.db, projectId);
      if (!type) throw new Error("Project not found");
      if (type === "markdown") {
        return {
          contents: [
            { uri: uri.href, mimeType: "text/plain", text: "Markdown projects do not compile." },
          ],
        };
      }
      const entry = await deps.compileLogs.get(projectId);
      const text = entry
        ? `seq:${entry.seq}\n${entry.log}`
        : "No compile log available yet. Run compile first.";
      return {
        contents: [{ uri: uri.href, mimeType: "text/plain", text }],
      };
    },
  );
}

function registerFixCompileErrorsPrompt(
  server: McpServer,
  principal: McpPrincipal,
  deps: McpDeps,
): void {
  server.registerPrompt(
    "fix-compile-errors",
    {
      title: "Fix LaTeX compile errors",
      description: "Inspect latest compile errors with source context and guide minimal fixes.",
      argsSchema: { project_id: ProjectId },
    },
    async ({ project_id: projectId }) => {
      await assertMcpRateLimit(deps, principal.user.id);
      const validId = await assertProjectViewer(principal, deps, projectId);
      const type = await getProjectType(deps.db, validId);
      if (!type) throw new Error("Project not found");
      if (type === "markdown") {
        return {
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: `Project ${validId} is a Markdown project and does not compile with LaTeX.`,
              },
            },
          ],
        };
      }

      const snapshot = await loadProjectSnapshot(deps.snapshots, validId, type);
      const latest = snapshot?.builds.latest ?? null;
      if (!latest) {
        return {
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: `Project ${validId} has no compile result yet. Call compile on ${validId} first, then fix any reported errors.`,
              },
            },
          ],
        };
      }
      if (latest.status === "success") {
        return {
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: `Latest compile (seq:${latest.seq}) for project ${validId} succeeded with no errors.`,
              },
            },
          ],
        };
      }

      const errorBlock = formatErrorsWithContext(latest, snapshot, 3).join("\n");
      const text = [
        `Fix the LaTeX compile errors in project ${validId} (seq:${latest.seq}).`,
        "",
        errorBlock,
        "",
        "Use read_file if you need more context, apply minimal fixes with edit_file, and run compile to confirm a clean build. Only request log from get_compile_result if the error details above are insufficient.",
      ].join("\n");

      return {
        messages: [{ role: "user", content: { type: "text", text } }],
      };
    },
  );
}

export function buildMcpServer(principal: McpPrincipal, deps: McpDeps): McpServer {
  const server = new McpServer(
    { name: "backslash", version: "1.0.0" },
    { instructions: SERVER_INSTRUCTIONS },
  );

  for (const tool of ALL_TOOLS) {
    tool.register(server, principal, deps);
  }

  if (principal.scopes.has("projects:read")) {
    registerFileResource(server, principal, deps);
  }
  if (principal.scopes.has("compile")) {
    registerCompileLogResource(server, principal, deps);
  }
  if (principal.scopes.has("projects:read") && principal.scopes.has("compile")) {
    registerFixCompileErrorsPrompt(server, principal, deps);
  }

  return server;
}

export { defineTool };
