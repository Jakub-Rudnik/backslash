import * as z from "zod";
import type { ProjectType } from "./api.ts";
import { FilePath, findPathConflict, isTexFile } from "./paths.ts";

const COMPILE_QUEUE = "compile";
const PDF_QUEUE = "pdf";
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

const PdfRenderRequest = z.object({
  kind: z.literal("render"),
  pdfHash: BlobHash,
  page: z.number().int().min(1).max(2000),
  dpi: z.number().int().min(72).max(200).default(120),
});

const PdfTextRequest = z.object({
  kind: z.literal("text"),
  pdfHash: BlobHash,
  fromPage: z.number().int().min(1).max(2000),
  toPage: z.number().int().min(1).max(2000),
});

const PdfInspectRequest = z.discriminatedUnion("kind", [PdfRenderRequest, PdfTextRequest]);

const PdfRenderResult = z.object({
  kind: z.literal("render"),
  page: z.number().int().min(1),
  totalPages: z.number().int().min(1),
  cacheFile: z.string().min(1),
  size: z.number().int().nonnegative(),
});

const PdfTextResult = z.object({
  kind: z.literal("text"),
  totalPages: z.number().int().min(1),
  fromPage: z.number().int().min(1),
  toPage: z.number().int().min(1),
  text: z.string(),
  truncated: z.boolean(),
});

const PdfErrorResult = z.object({
  kind: z.literal("error"),
  message: z.string(),
});

const PdfInspectResult = z.discriminatedUnion("kind", [
  PdfRenderResult,
  PdfTextResult,
  PdfErrorResult,
]);

type TextFile = z.infer<typeof TextFile>;
type BlobFile = z.infer<typeof BlobFile>;
type ProjectFile = z.infer<typeof ProjectFile>;
type UploadedBlob = z.infer<typeof UploadedBlob>;
type CompileRequest = z.infer<typeof CompileRequest>;
type CompileError = z.infer<typeof CompileError>;
type CompileResult = z.infer<typeof CompileResult>;
type CompileJobData = CompileRequest & { projectId: string };
type SharedBuild = z.infer<typeof SharedBuild>;
type PdfRenderRequest = z.infer<typeof PdfRenderRequest>;
type PdfTextRequest = z.infer<typeof PdfTextRequest>;
type PdfInspectRequest = z.infer<typeof PdfInspectRequest>;
type PdfRenderResult = z.infer<typeof PdfRenderResult>;
type PdfTextResult = z.infer<typeof PdfTextResult>;
type PdfErrorResult = z.infer<typeof PdfErrorResult>;
type PdfInspectResult = z.infer<typeof PdfInspectResult>;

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
  PDF_QUEUE,
  PdfErrorResult,
  PdfInspectRequest,
  PdfInspectResult,
  PdfRenderRequest,
  PdfRenderResult,
  PdfTextRequest,
  PdfTextResult,
  ProjectFile,
  SharedBuild,
  TextFile,
  UploadedBlob,
};
export * from "./paths.ts";
export * from "./api.ts";
export * from "./preferences.ts";
