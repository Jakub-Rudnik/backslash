import type { AccessTokenScope } from "@backslash/shared";
import type { McpTool } from "./mcp.tool.ts";

const SCOPE_ORDER: readonly AccessTokenScope[] = [
  "projects:read",
  "files:write",
  "compile",
  "projects:write",
];

function toolsByScope(tools: readonly McpTool[]): string {
  const grouped = new Map<AccessTokenScope, string[]>();
  for (const scope of SCOPE_ORDER) {
    grouped.set(scope, []);
  }
  for (const tool of tools) {
    grouped.get(tool.scope)?.push(`\`${tool.name}\``);
  }
  return SCOPE_ORDER.flatMap((scope) => {
    const names = grouped.get(scope) ?? [];
    return names.length > 0 ? [`- \`${scope}\`: ${names.join(", ")}`] : [];
  }).join("\n");
}

export function renderMcpSetupMarkdown(publicUrl: string, tools: readonly McpTool[]): string {
  const baseUrl = publicUrl.replace(/\/+$/, "");
  const endpoint = `${baseUrl}/api/mcp`;

  return `# Backslash MCP Setup

Connect an AI agent or MCP client to this Backslash instance over Streamable HTTP.

- **Endpoint:** \`${endpoint}\`
- **Transport:** Streamable HTTP (stateless \`POST\`; \`GET\` and \`DELETE\` return \`405\`)
- **Authentication:** \`Authorization: Bearer <YOUR_TOKEN>\` (access tokens start with \`bsl_\`; OAuth is not used)

## Prerequisites

If the user has not provided an access token yet, ask them to create one:

1. Open \`${baseUrl}\` and sign in.
2. Open **Account Settings → Access tokens**.
3. Create a token with the required scopes (\`projects:read\`, \`files:write\`, \`compile\`, \`projects:write\`) and optional project restrictions.
4. Copy the token (it is shown once) and provide it to you.

## Security Rules

- Never commit a \`bsl_…\` token to git or write it into tracked repository files.
- Prefer user-level MCP configuration or an environment variable (such as \`BACKSLASH_TOKEN\`), or add project-local config files to \`.gitignore\`.

## Configure Your MCP Client

Pick the client you are running in and configure a server named \`backslash\`.

### Claude Code

\`\`\`bash
claude mcp add --transport http backslash ${endpoint} --header "Authorization: Bearer <YOUR_TOKEN>"
\`\`\`

Or in a project-local \`.mcp.json\` (using an environment variable so no secret is committed):

\`\`\`json
{
  "mcpServers": {
    "backslash": {
      "type": "http",
      "url": "${endpoint}",
      "headers": {
        "Authorization": "Bearer \${BACKSLASH_TOKEN}"
      }
    }
  }
}
\`\`\`

### Codex CLI

Add to \`~/.codex/config.toml\` with \`BACKSLASH_TOKEN\` exported in your shell:

\`\`\`toml
[mcp_servers.backslash]
url = "${endpoint}"
bearer_token_env_var = "BACKSLASH_TOKEN"
\`\`\`

### Cursor

Add to \`~/.cursor/mcp.json\` (or \`.cursor/mcp.json\`):

\`\`\`json
{
  "mcpServers": {
    "backslash": {
      "url": "${endpoint}",
      "headers": {
        "Authorization": "Bearer <YOUR_TOKEN>"
      }
    }
  }
}
\`\`\`

### VS Code

Add to \`.vscode/mcp.json\`:

\`\`\`json
{
  "inputs": [
    {
      "id": "backslash_token",
      "type": "promptString",
      "description": "Backslash access token",
      "password": true
    }
  ],
  "servers": {
    "backslash": {
      "type": "http",
      "url": "${endpoint}",
      "headers": {
        "Authorization": "Bearer \${input:backslash_token}"
      }
    }
  }
}
\`\`\`

### Other Streamable HTTP Clients

For Claude Desktop, OpenCode, Windsurf, Zed, T3 Code, or any other Streamable HTTP MCP client:

\`\`\`json
{
  "mcpServers": {
    "backslash": {
      "type": "http",
      "url": "${endpoint}",
      "headers": {
        "Authorization": "Bearer <YOUR_TOKEN>"
      }
    }
  }
}
\`\`\`

## Verify the Connection

After saving the configuration (and reloading MCP servers if your client requires it):

1. Call the \`list_projects\` tool to confirm authentication and view accessible projects.
2. To test credentials directly over HTTP before reloading:

\`\`\`bash
curl -sf -X POST ${endpoint} \\
  -H "Authorization: Bearer <YOUR_TOKEN>" \\
  -H "Content-Type: application/json" \\
  -H "Accept: application/json, text/event-stream" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"verify","version":"1.0.0"}}}'
\`\`\`

## Capabilities

Only tools permitted by the token's scopes (and project allowlist) are registered:

${toolsByScope(tools)}

- **Resources:** \`backslash://projects/{projectId}/files/{+path}\` (\`projects:read\`), \`backslash://projects/{projectId}/compile-log\` (\`compile\`)
- **Prompts:** \`fix-compile-errors\` (\`projects:read\` + \`compile\`)
- **Binary uploads:** \`PUT ${baseUrl}/api/mcp/projects/<project_id>/files/<path>\` with \`Content-Type: application/octet-stream\` and \`Authorization: Bearer <YOUR_TOKEN>\` (\`files:write\`)
`;
}
