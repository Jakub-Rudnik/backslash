import {
  AcceptedInvite,
  AccessTokenSummary,
  AccountUsage,
  AdminProjectPage,
  AdminStats,
  AdminUserPage,
  CompileStarted,
  CreatedAccessToken,
  CreatedInvite,
  CreatedProject,
  ErrorResponse,
  InvitePreview,
  PreferencesPatch,
  ProjectInvite,
  ProjectMember,
  ProjectSummary,
  ServerConfig,
  UploadedBlob,
  type CreateAccessToken,
  type GrantableRole,
  type ProjectType,
  type UpdateAdminUser,
} from "@backslash/shared";
import * as z from "zod";

const API_BASE = "/api";

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function errorMessage(res: Response) {
  const body = ErrorResponse.safeParse(await res.json().catch(() => null));
  return body.success ? body.data.error : `Request failed (${res.status})`;
}

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new ApiError(res.status, await errorMessage(res));
  return res;
}

async function call<T>(schema: z.ZodType<T>, method: string, path: string, body?: unknown) {
  const res = await send(method, path, body);
  return schema.parse(await res.json());
}

const project = (id: string) => `/projects/${encodeURIComponent(id)}`;

export const api = {
  config: () => call(ServerConfig, "GET", "/config"),
  usage: () => call(AccountUsage, "GET", "/account/usage"),
  tokens: () => call(z.array(AccessTokenSummary), "GET", "/account/tokens"),
  createToken: (input: CreateAccessToken) =>
    call(CreatedAccessToken, "POST", "/account/tokens", input),
  revokeToken: async (id: string) => {
    await send("DELETE", `/account/tokens/${encodeURIComponent(id)}`);
  },
  preferences: () => call(PreferencesPatch, "GET", "/me/preferences"),
  updatePreferences: (patch: PreferencesPatch) =>
    call(PreferencesPatch, "PATCH", "/me/preferences", patch),

  projects: () => call(z.array(ProjectSummary), "GET", "/projects"),
  project: (id: string) => call(ProjectSummary, "GET", project(id)),
  createProject: (name: string, type: ProjectType) =>
    call(CreatedProject, "POST", "/projects", { name, type }),
  duplicateProject: (id: string, name: string) =>
    call(CreatedProject, "POST", `${project(id)}/duplicate`, { name }),
  renameProject: async (id: string, name: string) => {
    await send("PATCH", project(id), { name });
  },
  deleteProject: async (id: string) => {
    await send("DELETE", project(id));
  },

  members: (id: string) => call(z.array(ProjectMember), "GET", `${project(id)}/members`),
  setMemberRole: async (id: string, userId: string, role: GrantableRole) => {
    await send("PATCH", `${project(id)}/members/${encodeURIComponent(userId)}`, { role });
  },
  removeMember: async (id: string, userId: string) => {
    await send("DELETE", `${project(id)}/members/${encodeURIComponent(userId)}`);
  },

  invites: (id: string) => call(z.array(ProjectInvite), "GET", `${project(id)}/invites`),
  createInvite: (id: string, role: GrantableRole) =>
    call(CreatedInvite, "POST", `${project(id)}/invites`, { role }),
  revokeInvite: async (id: string, inviteId: string) => {
    await send("DELETE", `${project(id)}/invites/${encodeURIComponent(inviteId)}`);
  },
  invite: (token: string) => call(InvitePreview, "GET", `/invites/${encodeURIComponent(token)}`),
  acceptInvite: (token: string) =>
    call(AcceptedInvite, "POST", `/invites/${encodeURIComponent(token)}/accept`),

  compile: (id: string) => call(CompileStarted, "POST", `${project(id)}/compile`),

  admin: {
    stats: () => call(AdminStats, "GET", "/admin/stats"),
    users: (q: string, page: number) =>
      call(AdminUserPage, "GET", `/admin/users?${new URLSearchParams({ q, page: String(page) })}`),
    projects: (q: string, page: number) =>
      call(
        AdminProjectPage,
        "GET",
        `/admin/projects?${new URLSearchParams({ q, page: String(page) })}`,
      ),
    updateUser: async (userId: string, changes: UpdateAdminUser) => {
      await send("PATCH", `/admin/users/${encodeURIComponent(userId)}`, changes);
    },
    signOutUser: async (userId: string) => {
      await send("POST", `/admin/users/${encodeURIComponent(userId)}/sign-out`);
    },
    deleteUser: async (userId: string) => {
      await send("DELETE", `/admin/users/${encodeURIComponent(userId)}`);
    },
  },
};

export function pdfUrl(projectId: string, hash: string) {
  return `${API_BASE}${project(projectId)}/pdf/${hash}`;
}

const MAX_SYNCTEX_LENGTH = 64 * 1024 * 1024;

export async function fetchSynctex(projectId: string, pdfHash: string): Promise<string | null> {
  const res = await fetch(`${pdfUrl(projectId, pdfHash)}/synctex`);
  if (res.status === 404) return null;
  if (!res.ok || !res.body) throw new ApiError(res.status, await errorMessage(res));
  const reader = res.body
    .pipeThrough(new DecompressionStream("gzip"))
    .pipeThrough(new TextDecoderStream())
    .getReader();
  let text = "";
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    text += chunk.value;
    if (text.length > MAX_SYNCTEX_LENGTH) {
      await reader.cancel();
      return null;
    }
  }
  return text;
}

export async function uploadBlob(projectId: string, data: Blob): Promise<UploadedBlob> {
  const res = await fetch(`${API_BASE}${project(projectId)}/blobs`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: data,
  });
  if (!res.ok) throw new ApiError(res.status, await errorMessage(res));
  return UploadedBlob.parse(await res.json());
}

export function blobUrl(projectId: string, hash: string) {
  return `${API_BASE}${project(projectId)}/blobs/${hash}`;
}

export async function fetchBlob(projectId: string, hash: string, type = ""): Promise<Blob> {
  const res = await fetch(blobUrl(projectId, hash));
  if (!res.ok) throw new ApiError(res.status, await errorMessage(res));
  return new Blob([await res.arrayBuffer()], { type });
}

export function inviteUrl(token: string) {
  return `${window.location.origin}/invite/${token}`;
}
