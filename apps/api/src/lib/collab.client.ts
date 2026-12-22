import type { SharedBuild } from "@backslash/shared";
import {
  DocOpError,
  DocOpErrorCode,
  DocOpResult,
  type DocOpsRequest,
} from "@backslash/shared/doc-ops";
import * as z from "zod";

export type SnapshotSource = (projectId: string) => Promise<Uint8Array | null>;

export type BuildPublisher = (projectId: string, build: SharedBuild) => Promise<void>;

export type OpsExecutor = (projectId: string, request: DocOpsRequest) => Promise<DocOpResult>;

const OpsErrorBody = z.object({
  code: DocOpErrorCode,
  error: z.string(),
});

export function collabSnapshots(baseUrl: string, secret: string): SnapshotSource {
  return async (projectId) => {
    const res = await fetch(`${baseUrl}/snapshot/${encodeURIComponent(projectId)}`, {
      headers: { authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`collab snapshot failed: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  };
}

export function collabBuilds(baseUrl: string, secret: string): BuildPublisher {
  return async (projectId, build) => {
    const res = await fetch(`${baseUrl}/build/${encodeURIComponent(projectId)}`, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify(build),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404) return;
    if (!res.ok) throw new Error(`collab build publish failed: ${res.status}`);
  };
}

export function collabOps(baseUrl: string, secret: string): OpsExecutor {
  return async (projectId, request) => {
    const res = await fetch(`${baseUrl}/ops/${encodeURIComponent(projectId)}`, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status >= 400 && res.status < 500) {
      const parsed = OpsErrorBody.safeParse(await res.json().catch(() => null));
      if (parsed.success) throw new DocOpError(parsed.data.code, parsed.data.error);
      if (res.status === 404) throw new DocOpError("not_found", "Project not found");
      throw new DocOpError("invalid", `Document operation rejected (${res.status})`);
    }
    if (!res.ok) throw new Error(`collab ops failed: ${res.status}`);
    return DocOpResult.parse(await res.json());
  };
}
