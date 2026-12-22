import type {
  AccessTokenScope,
  AccessTokenSummary,
  CreateAccessToken,
  CreatedAccessToken,
} from "@backslash/shared";
import { Copy01Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

const SCOPE_OPTIONS: { id: AccessTokenScope; label: string }[] = [
  { id: "projects:read", label: "Read projects and files" },
  { id: "files:write", label: "Edit files" },
  { id: "compile", label: "Compile LaTeX" },
  { id: "projects:write", label: "Create projects" },
];

const DEFAULT_SCOPES: AccessTokenScope[] = ["projects:read", "files:write", "compile"];

const EXPIRATION_OPTIONS = [
  { value: "never", label: "Never", days: null },
  { value: "7", label: "7 days", days: 7 },
  { value: "30", label: "30 days", days: 30 },
  { value: "90", label: "90 days", days: 90 },
  { value: "365", label: "1 year", days: 365 },
] as const;

type ExpirationValue = (typeof EXPIRATION_OPTIONS)[number]["value"];

const EXPIRATION_ITEMS: Record<ExpirationValue, string> = {
  never: "Never",
  "7": "7 days",
  "30": "30 days",
  "90": "90 days",
  "365": "1 year",
};

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function isExpirationValue(value: string | null): value is ExpirationValue {
  return EXPIRATION_OPTIONS.some((option) => option.value === value);
}

function formatDate(iso: string) {
  return dateFormat.format(new Date(iso));
}

function mcpConfigSnippet(token: string) {
  return JSON.stringify(
    {
      mcpServers: {
        backslash: {
          type: "http",
          url: `${window.location.origin}/api/mcp`,
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      },
    },
    null,
    2,
  );
}

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copy this value:", text);
    }
  }

  return (
    <Button type="button" size="xs" variant="outline" onClick={() => void copy()}>
      <HugeiconsIcon icon={copied ? Tick02Icon : Copy01Icon} data-icon="inline-start" />
      {copied ? "Copied" : label}
    </Button>
  );
}

function CreatedTokenCard({
  created,
  onDismiss,
}: {
  created: CreatedAccessToken;
  onDismiss: () => void;
}) {
  const snippet = mcpConfigSnippet(created.token);

  return (
    <div className="space-y-4 rounded-2xl border bg-muted/40 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <h4 className="text-sm font-semibold">Token created: {created.name}</h4>
          <p className="text-xs text-muted-foreground">
            Copy this token now. For security it won't be shown again.
          </p>
        </div>
        <Button type="button" size="xs" variant="ghost" onClick={onDismiss}>
          Dismiss
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-background p-2 pl-3">
        <span className="min-w-0 flex-1 font-mono text-xs break-all select-all">
          {created.token}
        </span>
        <CopyButton text={created.token} />
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">MCP configuration</span>
          <CopyButton text={snippet} label="Copy snippet" />
        </div>
        <pre className="overflow-x-auto rounded-xl border bg-background p-3 font-mono text-xs leading-relaxed">
          <code>{snippet}</code>
        </pre>
      </div>
    </div>
  );
}

function TokenRow({
  token,
  revoking,
  onRevoke,
}: {
  token: AccessTokenSummary;
  revoking: boolean;
  onRevoke: () => void;
}) {
  const projectScope =
    token.projectIds === null
      ? "All projects"
      : `${token.projectIds.length} ${token.projectIds.length === 1 ? "project" : "projects"}`;

  return (
    <li className="space-y-2.5 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-medium">{token.name}</span>
            <code className="font-mono text-xs text-muted-foreground">{token.prefix}…</code>
          </div>
        </div>
        <Button
          type="button"
          size="xs"
          variant="destructive"
          disabled={revoking}
          onClick={onRevoke}
        >
          {revoking ? "Revoking…" : "Revoke"}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {token.scopes.map((scope) => (
          <Badge key={scope} variant="secondary" className="font-mono text-[11px]">
            {scope}
          </Badge>
        ))}
        <Badge variant="outline">{projectScope}</Badge>
      </div>

      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>Created {formatDate(token.createdAt)}</span>
        <span>{token.lastUsedAt ? `Last used ${formatDate(token.lastUsedAt)}` : "Never used"}</span>
        <span>{token.expiresAt ? `Expires ${formatDate(token.expiresAt)}` : "Never expires"}</span>
      </div>
    </li>
  );
}

export function TokensSection() {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<AccessTokenScope[]>(DEFAULT_SCOPES);
  const [projectAccess, setProjectAccess] = useState<"all" | "selected">("all");
  const [selectedProjects, setSelectedProjects] = useState<string[]>([]);
  const [expiration, setExpiration] = useState<ExpirationValue>("never");
  const [formError, setFormError] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedAccessToken | null>(null);

  const tokens = useQuery({
    queryKey: ["access-tokens"],
    queryFn: api.tokens,
  });

  const projects = useQuery({
    queryKey: ["projects"],
    queryFn: api.projects,
    enabled: projectAccess === "selected",
  });

  const createToken = useMutation({
    mutationFn: (input: CreateAccessToken) => api.createToken(input),
    onSuccess: (token) => {
      setCreated(token);
      setName("");
      setFormError(null);
      void queryClient.invalidateQueries({ queryKey: ["access-tokens"] });
    },
    onError: (err: Error) => {
      setFormError(err.message);
    },
  });

  const revokeToken = useMutation({
    mutationFn: (id: string) => api.revokeToken(id),
    onMutate: (id) => {
      setRevokingId(id);
      setRevokeError(null);
    },
    onSuccess: (_data, id) => {
      setCreated((current) => (current?.id === id ? null : current));
      void queryClient.invalidateQueries({ queryKey: ["access-tokens"] });
    },
    onError: (err: Error) => {
      setRevokeError(err.message);
    },
    onSettled: () => {
      setRevokingId(null);
    },
  });

  function toggleScope(scope: AccessTokenScope) {
    setScopes((current) =>
      current.includes(scope) ? current.filter((s) => s !== scope) : [...current, scope],
    );
  }

  function changeProjectAccess(next: "all" | "selected") {
    setProjectAccess(next);
    setFormError(null);
    if (next === "selected") {
      setScopes((current) => current.filter((s) => s !== "projects:write"));
    }
  }

  function toggleProject(projectId: string) {
    setSelectedProjects((current) =>
      current.includes(projectId)
        ? current.filter((id) => id !== projectId)
        : [...current, projectId],
    );
  }

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setFormError("Enter a name for this token.");
      return;
    }
    if (scopes.length === 0) {
      setFormError("Select at least one scope.");
      return;
    }
    if (projectAccess === "selected" && selectedProjects.length === 0) {
      setFormError("Select at least one project, or switch to All projects.");
      return;
    }
    setFormError(null);
    const expiresInDays = EXPIRATION_OPTIONS.find((o) => o.value === expiration)?.days ?? null;
    createToken.mutate({
      name: trimmed,
      scopes,
      projectIds: projectAccess === "selected" ? selectedProjects : null,
      expiresInDays,
    });
  }

  const canSubmit =
    !createToken.isPending &&
    name.trim().length > 0 &&
    scopes.length > 0 &&
    (projectAccess === "all" || selectedProjects.length > 0);

  return (
    <div className="space-y-8">
      <section className="space-y-4">
        <div className="space-y-1">
          <h3 className="font-heading text-base font-semibold">Access tokens</h3>
          <p className="text-sm text-muted-foreground">
            Access tokens let AI agents connect to backslash over MCP at{" "}
            <code className="font-mono text-xs">/api/mcp</code>.
          </p>
        </div>

        {created && <CreatedTokenCard created={created} onDismiss={() => setCreated(null)} />}

        <form className="space-y-4 rounded-2xl border p-4" onSubmit={handleSubmit}>
          <label className="block space-y-1.5">
            <span className="text-sm font-medium">Name</span>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Claude Code"
              maxLength={80}
              required
            />
          </label>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Scopes</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {SCOPE_OPTIONS.map((scope) => {
                const disabled = projectAccess === "selected" && scope.id === "projects:write";
                const checked = !disabled && scopes.includes(scope.id);
                return (
                  <label
                    key={scope.id}
                    className={cn(
                      "flex items-start gap-2.5 rounded-xl border px-3 py-2 text-sm",
                      disabled
                        ? "cursor-not-allowed opacity-50"
                        : "cursor-pointer hover:bg-muted/40",
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      onChange={() => toggleScope(scope.id)}
                      className="mt-0.5 size-4 shrink-0 accent-primary"
                    />
                    <span className="min-w-0 space-y-0.5">
                      <span className="block leading-tight font-medium">{scope.label}</span>
                      <span className="block font-mono text-xs text-muted-foreground">
                        {scope.id}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
            {projectAccess === "selected" && (
              <p className="text-xs text-muted-foreground">
                Project-scoped tokens cannot create new projects.
              </p>
            )}
          </fieldset>

          <div className="space-y-2">
            <div className="text-sm font-medium">Project access</div>
            <div className="inline-flex rounded-full bg-muted p-1">
              <button
                type="button"
                onClick={() => changeProjectAccess("all")}
                aria-pressed={projectAccess === "all"}
                className={cn(
                  "cursor-pointer rounded-full px-3 py-1.5 text-sm transition-colors",
                  projectAccess === "all"
                    ? "bg-background font-medium text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                All projects
              </button>
              <button
                type="button"
                onClick={() => changeProjectAccess("selected")}
                aria-pressed={projectAccess === "selected"}
                className={cn(
                  "cursor-pointer rounded-full px-3 py-1.5 text-sm transition-colors",
                  projectAccess === "selected"
                    ? "bg-background font-medium text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Selected projects
              </button>
            </div>

            {projectAccess === "selected" && (
              <div className="space-y-2">
                {projects.isPending && (
                  <p className="text-sm text-muted-foreground">Loading projects…</p>
                )}
                {projects.error && (
                  <div className="flex items-center gap-3">
                    <p className="text-sm text-destructive">{projects.error.message}</p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void projects.refetch()}
                    >
                      Retry
                    </Button>
                  </div>
                )}
                {projects.data && projects.data.length === 0 && (
                  <p className="text-sm text-muted-foreground">You don't have any projects yet.</p>
                )}
                {projects.data && projects.data.length > 0 && (
                  <ul className="max-h-40 divide-y overflow-y-auto rounded-xl border">
                    {projects.data.map((project) => (
                      <li key={project.id}>
                        <label className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm hover:bg-muted/40">
                          <input
                            type="checkbox"
                            checked={selectedProjects.includes(project.id)}
                            onChange={() => toggleProject(project.id)}
                            className="size-4 shrink-0 accent-primary"
                          />
                          <span className="min-w-0 flex-1 truncate">{project.name}</span>
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {project.type === "markdown" ? "Markdown" : "LaTeX"}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="text-sm font-medium">Expiration</div>
            <Select
              value={expiration}
              onValueChange={(value) => {
                if (isExpirationValue(value)) setExpiration(value);
              }}
              items={EXPIRATION_ITEMS}
            >
              <SelectTrigger className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {EXPIRATION_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>

          {formError && <p className="text-sm text-destructive">{formError}</p>}

          <Button type="submit" disabled={!canSubmit}>
            {createToken.isPending ? "Creating…" : "Create token"}
          </Button>
        </form>
      </section>

      <section className="space-y-4">
        <div className="space-y-1">
          <h3 className="font-heading text-base font-semibold">Active tokens</h3>
          <p className="text-sm text-muted-foreground">
            Revoking a token immediately disconnects any agent using it.
          </p>
        </div>

        {revokeError && <p className="text-sm text-destructive">{revokeError}</p>}

        {tokens.isPending && <p className="text-sm text-muted-foreground">Loading…</p>}

        {tokens.error && (
          <div className="flex items-center gap-3">
            <p className="text-sm text-destructive">{tokens.error.message}</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void tokens.refetch()}>
              Retry
            </Button>
          </div>
        )}

        {tokens.data && tokens.data.length === 0 && (
          <p className="rounded-2xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
            No active access tokens. Create one above to connect an AI agent.
          </p>
        )}

        {tokens.data && tokens.data.length > 0 && (
          <ul className="divide-y rounded-2xl border">
            {tokens.data.map((token) => (
              <TokenRow
                key={token.id}
                token={token}
                revoking={revokingId === token.id}
                onRevoke={() => revokeToken.mutate(token.id)}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
