# 11. MCP server in the API, backed by access tokens and typed collab operations

- Status: accepted
- Date: 2026-12-22

## Context

Users want AI agents such as Claude Code to read, edit and compile their backslash projects without downloading zips or losing live collaboration. Every project's text lives in a Y.Doc owned by `apps/collab`, while membership, quotas, rate limits and compile queuing live in `apps/api`. Giving agents direct access to Postgres or Yjs snapshots would bypass collaborators' live edits or break access control, and running a separate MCP process would duplicate the API's auth, project rules and compile scheduler.

## Decision

- **Lives in `apps/api` at `/api/mcp`.** The MCP server is mounted inside `apps/api` as a stateless Streamable HTTP endpoint (`POST /api/mcp`; `GET` and `DELETE` return `405`), alongside a companion binary upload route `PUT /api/mcp/projects/:id/files/*` (`application/octet-stream`) and a public, token-free setup guide at `GET /api/mcp/setup.md` (`text/markdown`) for agents to self-configure. Mounting it in the API lets it share Postgres access control, project quotas, the Valkey rate-limit store (`mcp`: 300 requests per minute per user) and the single `compileScheduler` instance with the REST routes. Caddy matches `handle /api/mcp` before `handle /api/*` with `flush_interval -1` so SSE progress streams are never buffered.
- **Access tokens in v1, OAuth 2.1 in v2.** Users create revocable `bsl_…` bearer tokens in Account Settings (`access_tokens` table, stored as a SHA-256 hash and 12-character prefix, shown once on creation). Each token carries explicit scopes (`projects:read`, `projects:write`, `files:write`, `compile`), an optional project allowlist (`projectIds`, which forbids `projects:write`) and an optional expiry. `/api/mcp` and `PUT /api/mcp/projects/:id/files/*` authenticate only with `Authorization: Bearer …`, never session cookies, and reject banned users. OAuth 2.1 with dynamic client registration and PKCE is deferred to v2 once third-party hosted clients need browser sign-in flows.
- **Typed `DocOp[]` in `apps/collab`.** Project mutations never write snapshots directly. `apps/collab` exposes an internal `POST /ops/:projectId` endpoint (protected by the shared internal secret, refusing oversized read-only docs with `413`) that runs `applyOps` from `@backslash/shared/doc-ops` inside a Hocuspocus direct connection transaction (`origin: "mcp"`). `applyOps` validates the entire batch on a scratch `Y.Doc` first for all-or-nothing atomicity, enforces growth-only file and project size limits (so an agent can still shrink an already-oversized file), and mutates existing `Y.Text` nodes in place (`editText` with exact match or `replace_all`, `writeText` via `lib0/diff` `simpleDiffString` guarded by an optimistic `expectedVersion`, plus `putBlob`, `movePath`, `deleteFile`, `setMainFile` and `setStyle`). Live collaborators see edits immediately and concurrent typing merges cleanly.
- **Sync-ish `compile` and Valkey compile logs.** The `compile` tool submits to the same `compileScheduler` as the editor, waits up to 90 seconds (default 60) while emitting MCP progress notifications when a `progressToken` is supplied, and returns structured compile errors with ±2 lines of source context plus the PDF hash, size and project URL. If a compile is still running at the timeout, it returns `running` and the `seq` so the agent can poll `get_compile_result`. The latest compile log per project is stored in Valkey (`compile-log:<projectId>`, 24-hour TTL) and omitted from responses unless requested with `log` (`tail`, `grep`, `offset`, `limit`) or read as a resource.
- **Sandboxed PDF inspection in `apps/compiler`.** `render_pdf_page` and `extract_pdf_text` run inside the sandboxed `apps/compiler` worker on a dedicated `PDF_QUEUE` with a disk cache keyed by PDF hash and render options, keeping untrusted PDF parsing and rasterization isolated from `apps/api`.
- **19 tools, 2 resources and 1 prompt (v1.1).** Only tools permitted by the token's scopes (and allowlist) are registered on the `McpServer`, all tool parameters use unified `snake_case`, and outputs are compact plain text (or image content for `render_pdf_page`) to minimize token usage:
  - Projects: `list_projects`, `get_project`, `create_project`, `duplicate_project`, `set_markdown_style`.
  - Files: `list_files`, `read_file` (numbered lines, capped slices, short `file_version` hash), `search_project` and `get_outline` (shared with `apps/web` via `@backslash/shared/search` and `@backslash/shared/outline`), `edit_file`, `write_file`, `move_path`, `delete_file`, `set_main_file` (plus `PUT /api/mcp/projects/:id/files/*` octet-stream upload via `putBlob` for binary assets).
  - Compiling & PDF inspection: `compile`, `get_compile_result`, `render_pdf_page`, `extract_pdf_text`, `synctex_lookup` (shared with `apps/web` via `@backslash/shared/synctex`).
  - Resources: `backslash://projects/{projectId}/files/{+path}` and `backslash://projects/{projectId}/compile-log`.
  - Prompt: `fix-compile-errors`, bundling the latest compile errors with surrounding source lines.
- **Roadmap for v2.** OAuth 2.1 browser authorization (dynamic client registration and PKCE), batch multi-file operations, and project history inspection.

## Alternatives

- **A separate `apps/mcp` service:** cleaner process boundary, but duplicates database access, rate limiting and authorization, and splits compile scheduling across processes unless mediated over extra internal RPCs.
- **Stateful MCP sessions (`sessionIdGenerator`):** required for server-initiated requests, which v1 does not use, and forces sticky routing or session storage across API replicas.
- **Overwriting `Y.Text` by replacing the file entry:** simpler than in-place `Y.Text` deletes/inserts and `simpleDiffString`, but resets collaborators' cursors and drops concurrent edits made while the agent was reading.
- **Returning full compile logs on every `compile`:** wastes thousands of tokens on routine TeX chatter; keeping logs in Valkey behind explicit `tail`/`grep` parameters gives the agent only what it asks for.
- **OAuth 2.1 from day one:** adds authorization UI, consent screens, dynamic client registration and token refresh before we have proven the tool surface; scoped access tokens ship cleanly for self-hosted users and CLI agents immediately.

## Consequences

- `apps/web` and `apps/api` share one outline parser (`@backslash/shared/outline`), one project search implementation (`@backslash/shared/search`) and one SyncTeX parser (`@backslash/shared/synctex`).
- PDF page rendering and text extraction execute inside the sandboxed `apps/compiler` worker on `PDF_QUEUE` with a disk cache, keeping untrusted PDF parsing out of `apps/api`.
- REST compiles and MCP compiles share one per-project queue and coalescing state in `apps/api`, and REST compiles also populate the Valkey compile log so agents can inspect a compile triggered from the browser.
- Every MCP text edit broadcasts through Hocuspocus to connected editors and triggers the existing Yjs persistence debounce, keeping a single source of truth for project content.
- Access tokens must be treated like passwords: only their SHA-256 hash is stored, so a lost token cannot be recovered and must be revoked and replaced.
