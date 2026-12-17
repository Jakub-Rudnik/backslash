import * as z from "zod";
import type { ProjectType } from "./api.ts";
import { FilePath, findPathConflict, isTexFile } from "./paths.ts";

const COMPILE_QUEUE = "compile";
const COMPILE_WORKDIR = "/work";
const MAX_FILE_SIZE = 1_000_000;
const MAX_PROJECT_SIZE = 5_000_000;
const MAX_FILES = 200;
const MAX_BLOB_SIZE = 20 * 1024 * 1024;

const BlobHash = z.string().regex(/^[a-f0-9]{64}$/);

const TextFile = z.object({
  path: FilePath,
  content: z.string().max(MAX_FILE_SIZE),
});

const BlobFile = z.object({
  path: FilePath,
  hash: BlobHash,
});

const ProjectFile = z.union([TextFile, BlobFile]);

const UploadedBlob = z.object({ hash: BlobHash, size: z.number().int().nonnegative() });

const CompileRequest = z
  .object({
    files: z.array(ProjectFile).min(1).max(MAX_FILES),
    mainFile: FilePath,
  })
  .superRefine(({ files, mainFile }, ctx) => {
    const size = files.reduce((sum, f) => sum + ("content" in f ? f.content.length : 0), 0);
    if (size > MAX_PROJECT_SIZE) {
      ctx.addIssue({ code: "custom", path: ["files"], message: "Project too large" });
    }
    const conflict = findPathConflict(files.map((f) => f.path));
    if (conflict) {
      ctx.addIssue({ code: "custom", path: ["files"], message: `Path conflict: ${conflict}` });
    }
    if (!isTexFile(mainFile) || !files.some((f) => f.path === mainFile)) {
      ctx.addIssue({
        code: "custom",
        path: ["mainFile"],
        message: "Main file must be a .tex file",
      });
    }
  });

const CompileError = z.object({
  file: FilePath.nullable(),
  line: z.number().int().positive().nullable(),
  message: z.string(),
});

const CompileResult = z.object({
  status: z.enum(["success", "error"]),
  log: z.string(),
  errors: z.array(CompileError),
});

const ProjectId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

const DOC_BUILD_FIELD = "build";
const SharedBuild = z.object({
  seq: z.number().int().positive(),
  pdfHash: BlobHash.nullable(),
  status: z.enum(["success", "error"]),
  errors: z.array(CompileError),
  by: z.string(),
  at: z.number(),
});

const DEFAULT_SOURCE: Record<ProjectType, string> = {
  latex: String.raw`\documentclass{article}
\usepackage{graphicx}
\begin{document}
Hello, \LaTeX!
\end{document}
`,
  markdown: "# Hello, Markdown!\n",
};

type TextFile = z.infer<typeof TextFile>;
type BlobFile = z.infer<typeof BlobFile>;
type ProjectFile = z.infer<typeof ProjectFile>;
type UploadedBlob = z.infer<typeof UploadedBlob>;
type CompileRequest = z.infer<typeof CompileRequest>;
type CompileError = z.infer<typeof CompileError>;
type CompileResult = z.infer<typeof CompileResult>;
type CompileJobData = CompileRequest & { projectId: string };
type SharedBuild = z.infer<typeof SharedBuild>;

export type { CompileJobData };
export {
  BlobFile,
  BlobHash,
  COMPILE_QUEUE,
  COMPILE_WORKDIR,
  CompileError,
  CompileRequest,
  CompileResult,
  DEFAULT_SOURCE,
  DOC_BUILD_FIELD,
  MAX_BLOB_SIZE,
  MAX_FILE_SIZE,
  MAX_FILES,
  MAX_PROJECT_SIZE,
  ProjectFile,
  ProjectId,
  SharedBuild,
  TextFile,
  UploadedBlob,
};
export * from "./paths.ts";
export * from "./api.ts";
export * from "./preferences.ts";
