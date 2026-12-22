import * as z from "zod";

const COLLAB_REVOKE_CHANNEL = "collab:revoke";

const ProjectRole = z.enum(["owner", "editor", "viewer"]);
const GrantableRole = z.enum(["editor", "viewer"]);

const ProjectName = z.string().trim().min(1).max(100);
const ProjectType = z.enum(["latex", "markdown"]);
const ProjectId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

const AccessTokenScope = z.enum(["projects:read", "projects:write", "files:write", "compile"]);

const CreateAccessToken = z.object({
  name: z.string().trim().min(1).max(80),
  scopes: z.array(AccessTokenScope).min(1).max(4),
  projectIds: z.array(ProjectId).min(1).max(100).nullable().optional(),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
});

const AccessTokenSummary = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string(),
  scopes: z.array(AccessTokenScope),
  projectIds: z.array(z.string()).nullable(),
  expiresAt: z.string().nullable(),
  lastUsedAt: z.string().nullable(),
  createdAt: z.string(),
});

const CreatedAccessToken = AccessTokenSummary.extend({
  token: z.string(),
});

const CreateProject = z.object({ name: ProjectName, type: ProjectType.default("latex") });
const DuplicateProject = z.object({ name: ProjectName });
const UpdateProject = z.object({ name: ProjectName });
const UpdateMember = z.object({ role: GrantableRole });
const CreateInvite = z.object({ role: GrantableRole });

const ErrorResponse = z.object({ error: z.string() });

const ProjectSummary = z.object({
  id: z.string(),
  name: z.string(),
  type: ProjectType,
  role: ProjectRole,
  ownerName: z.string(),
  updatedAt: z.string(),
});

const CreatedProject = z.object({ id: z.string() });

const ProjectMember = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  image: z.string().nullable(),
  role: ProjectRole,
});

const ProjectInvite = z.object({ id: z.string(), role: GrantableRole, expiresAt: z.string() });

const CreatedInvite = ProjectInvite.extend({ token: z.string() });

const InvitePreview = z.object({
  projectId: z.string(),
  projectName: z.string(),
  role: GrantableRole,
});

const AcceptedInvite = z.object({ projectId: z.string() });

const ServerConfig = z.object({ github: z.boolean(), passwordReset: z.boolean() });

const Usage = z.object({ used: z.number(), limit: z.number() });

const AccountUsage = z.object({
  projects: Usage,
  storage: Usage,
  rateLimits: z.array(z.object({ name: z.string(), max: z.number(), window: z.number() })),
});

const CompileStarted = z.object({ seq: z.number() });

const UserRole = z.enum(["user", "admin"]);

const UpdateAdminUser = z
  .object({
    role: UserRole,
    banned: z.boolean(),
    projectLimit: z.number().int().min(0).max(100_000).nullable(),
    storageLimitMb: z.number().int().min(0).max(10_000_000).nullable(),
  })
  .partial();

const AdminListQuery = z.object({
  q: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

const CompileDay = z.object({
  date: z.string(),
  success: z.number(),
  error: z.number(),
  timeout: z.number(),
  failed: z.number(),
});

const AdminStats = z.object({
  users: z.object({
    total: z.number(),
    new7d: z.number(),
    new30d: z.number(),
    active7d: z.number(),
    banned: z.number(),
  }),
  projects: z.object({ total: z.number(), new30d: z.number() }),
  storageBytes: z.number(),
  compiles: z.array(CompileDay),
  compileAvgMs: z.number().nullable(),
});

const AdminUser = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  role: UserRole,
  banned: z.boolean(),
  createdAt: z.string(),
  lastActiveAt: z.string().nullable(),
  projects: z.number(),
  storageBytes: z.number(),
  compiles30d: z.number(),
  projectLimit: z.number().nullable(),
  storageLimitMb: z.number().nullable(),
});

const AdminUserPage = z.object({
  users: z.array(AdminUser),
  total: z.number(),
  pageSize: z.number(),
  defaults: z.object({ projectLimit: z.number(), storageLimitMb: z.number() }),
});

const AdminProject = z.object({
  id: z.string(),
  ownerName: z.string(),
  ownerEmail: z.string(),
  members: z.number(),
  uploads: z.number(),
  uploadBytes: z.number(),
  docBytes: z.number(),
  compiles30d: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const AdminProjectPage = z.object({
  projects: z.array(AdminProject),
  total: z.number(),
  pageSize: z.number(),
});

type AccessTokenScope = z.infer<typeof AccessTokenScope>;
type CreateAccessToken = z.infer<typeof CreateAccessToken>;
type AccessTokenSummary = z.infer<typeof AccessTokenSummary>;
type CreatedAccessToken = z.infer<typeof CreatedAccessToken>;
type ProjectId = z.infer<typeof ProjectId>;
type ProjectRole = z.infer<typeof ProjectRole>;
type ProjectType = z.infer<typeof ProjectType>;
type GrantableRole = z.infer<typeof GrantableRole>;
type ErrorResponse = z.infer<typeof ErrorResponse>;
type ProjectSummary = z.infer<typeof ProjectSummary>;
type CreatedProject = z.infer<typeof CreatedProject>;
type ProjectMember = z.infer<typeof ProjectMember>;
type ProjectInvite = z.infer<typeof ProjectInvite>;
type CreatedInvite = z.infer<typeof CreatedInvite>;
type InvitePreview = z.infer<typeof InvitePreview>;
type AcceptedInvite = z.infer<typeof AcceptedInvite>;
type ServerConfig = z.infer<typeof ServerConfig>;
type AccountUsage = z.infer<typeof AccountUsage>;
type CompileStarted = z.infer<typeof CompileStarted>;
type UserRole = z.infer<typeof UserRole>;
type UpdateAdminUser = z.infer<typeof UpdateAdminUser>;
type CompileDay = z.infer<typeof CompileDay>;
type AdminStats = z.infer<typeof AdminStats>;
type AdminUser = z.infer<typeof AdminUser>;
type AdminUserPage = z.infer<typeof AdminUserPage>;
type AdminProject = z.infer<typeof AdminProject>;
type AdminProjectPage = z.infer<typeof AdminProjectPage>;

export {
  AcceptedInvite,
  AccessTokenScope,
  AccessTokenSummary,
  AccountUsage,
  AdminListQuery,
  AdminProject,
  AdminProjectPage,
  AdminStats,
  AdminUser,
  AdminUserPage,
  CompileDay,
  COLLAB_REVOKE_CHANNEL,
  CompileStarted,
  CreateAccessToken,
  CreatedAccessToken,
  CreatedInvite,
  CreatedProject,
  CreateInvite,
  CreateProject,
  DuplicateProject,
  ErrorResponse,
  GrantableRole,
  InvitePreview,
  ProjectId,
  ProjectInvite,
  ProjectMember,
  ProjectName,
  ProjectRole,
  ProjectSummary,
  ProjectType,
  ServerConfig,
  UpdateAdminUser,
  UpdateMember,
  UpdateProject,
  UserRole,
};
