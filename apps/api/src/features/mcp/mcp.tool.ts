import type { Db, ProjectRole } from "@backslash/db";
import type { RateLimitStore } from "@backslash/db/auth";
import { ProjectId, type AccessTokenScope } from "@backslash/shared";
import { DocOpError } from "@backslash/shared/doc-ops";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AnySchema } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type {
  CallToolResult,
  ServerNotification,
  ServerRequest,
  ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";
import * as z from "zod";
import { authorizeProject } from "../../lib/access.ts";
import type { OpsExecutor, SnapshotSource } from "../../lib/collab.client.ts";
import { consumeRateLimit, type RateLimitName } from "../../lib/rate-limit.ts";
import type { Quotas } from "../../lib/usage.ts";
import type { CompileLogStore } from "../compile/compile.logs.ts";
import type { CompileScheduler } from "../compile/compile.scheduler.ts";
import { CompileInputError } from "../compile/compile.service.ts";
import type { PdfInspectBackend } from "../compile/pdf.backend.ts";
import { ProjectQuotaError } from "../projects/projects.service.ts";
import type { McpPrincipal } from "./mcp.auth.ts";

export interface McpDeps {
  db: Db;
  snapshots: SnapshotSource;
  ops: OpsExecutor;
  scheduler: CompileScheduler;
  compileLogs: CompileLogStore;
  pdf: PdfInspectBackend;
  rateLimits: RateLimitStore;
  quotas: Quotas;
  blobDir: string;
  publicUrl: string;
}

export interface ToolContext {
  principal: McpPrincipal;
  deps: McpDeps;
  role: ProjectRole | null;
  extra: RequestHandlerExtra<ServerRequest, ServerNotification>;
}

export interface ToolResponse {
  text: string;
  image?: { data: string; mimeType: string };
  isError?: boolean;
}

export interface McpToolSpec<S extends z.ZodRawShape> {
  name: string;
  description: string;
  scope: AccessTokenScope;
  minRole?: ProjectRole;
  requireAllProjects?: boolean;
  rateLimit?: RateLimitName;
  annotations?: ToolAnnotations;
  inputSchema: S;
  handler: (args: z.output<z.ZodObject<S>>, ctx: ToolContext) => Promise<ToolResponse>;
}

export interface McpTool {
  readonly name: string;
  readonly scope: AccessTokenScope;
  readonly requireAllProjects: boolean;
  register(server: McpServer, principal: McpPrincipal, deps: McpDeps): void;
}

const ProjectIdInput = z.object({ project_id: ProjectId });

export function textResult(text: string): ToolResponse {
  return { text };
}

export function errorResult(text: string): ToolResponse {
  return { text, isError: true };
}

function toCallToolResult(response: ToolResponse): CallToolResult {
  if (response.isError) {
    return { isError: true, content: [{ type: "text", text: response.text }] };
  }
  if (response.image) {
    return {
      content: [
        { type: "text", text: response.text },
        { type: "image", data: response.image.data, mimeType: response.image.mimeType },
      ],
    };
  }
  return { content: [{ type: "text", text: response.text }] };
}

export function defineTool<S extends z.ZodRawShape>(spec: McpToolSpec<S>): McpTool {
  const objectSchema = z.object(spec.inputSchema);
  const inputSchema: AnySchema = objectSchema;

  return {
    name: spec.name,
    scope: spec.scope,
    requireAllProjects: spec.requireAllProjects === true,
    register(server, principal, deps) {
      if (!principal.scopes.has(spec.scope)) return;
      if (spec.requireAllProjects && principal.projectIds !== null) return;

      server.registerTool(
        spec.name,
        {
          description: spec.description,
          inputSchema,
          annotations: { openWorldHint: false, ...spec.annotations },
        },
        async (rawArgs, extra) => {
          const parsedArgs = objectSchema.safeParse(rawArgs);
          if (!parsedArgs.success) {
            return toCallToolResult(
              errorResult(
                `Invalid arguments: ${parsedArgs.error.issues.map((i) => i.message).join(", ")}`,
              ),
            );
          }
          const args = parsedArgs.data;

          const who = `user:${principal.user.id}`;
          const mcpLimit = await consumeRateLimit(deps.rateLimits, who, "mcp");
          if (!mcpLimit.allowed) {
            return toCallToolResult(
              errorResult(`Rate limit exceeded; retry in ${mcpLimit.retryAfter}s.`),
            );
          }

          if (spec.rateLimit) {
            const toolLimit = await consumeRateLimit(deps.rateLimits, who, spec.rateLimit);
            if (!toolLimit.allowed) {
              return toCallToolResult(
                errorResult(
                  `Rate limit exceeded for ${spec.name}; retry in ${toolLimit.retryAfter}s.`,
                ),
              );
            }
          }

          let role: ProjectRole | null = null;
          if (spec.minRole) {
            const parsed = ProjectIdInput.safeParse(args);
            if (!parsed.success) {
              return toCallToolResult(
                errorResult(
                  "Invalid project_id. Call list_projects to see accessible project IDs.",
                ),
              );
            }
            const { project_id: projectId } = parsed.data;
            if (principal.projectIds !== null && !principal.projectIds.has(projectId)) {
              return toCallToolResult(
                errorResult(
                  "Project not found or not allowed by this token. Call list_projects to see accessible projects.",
                ),
              );
            }
            const auth = await authorizeProject(
              deps.db,
              principal.user.id,
              projectId,
              spec.minRole,
            );
            if ("error" in auth) {
              return toCallToolResult(
                errorResult(
                  auth.error === "not-found"
                    ? "Project not found. Call list_projects to see accessible projects."
                    : `Permission denied: ${spec.name} requires ${spec.minRole} access to this project.`,
                ),
              );
            }
            role = auth.role;
          }

          try {
            const result = await spec.handler(args, { principal, deps, role, extra });
            return toCallToolResult(result);
          } catch (err) {
            if (
              err instanceof DocOpError ||
              err instanceof CompileInputError ||
              err instanceof ProjectQuotaError
            ) {
              return toCallToolResult(errorResult(err.message));
            }
            return toCallToolResult(errorResult("Unexpected server error; try again."));
          }
        },
      );
    },
  };
}
