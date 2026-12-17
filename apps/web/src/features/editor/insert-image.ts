import { extension, isTexFile, MAX_PATH_LENGTH, sanitizePath } from "@backslash/shared";
import { DEFAULT_IMAGE_FOLDER } from "@backslash/shared/doc";

export type ImageTargetType = "tex";
export type ImageSource = "paste" | "drop";
export type TexPlacement = "figure" | "inline";

export interface IncomingImage {
  name: string;
  type: string;
  source: ImageSource;
}

export interface PlannedImageUpload {
  index: number;
  path: string;
  label: string;
  source: ImageSource;
}

export interface ImageRefusal {
  index: number;
  name: string;
  reason: string;
}

export interface ImageInsertInput {
  text: string;
  from: number;
  to?: number;
  filePath: string;
  projectPaths: readonly string[];
  projectFolders?: readonly string[];
  projectTexts?: readonly string[];
  extraLabels?: readonly string[];
  files: readonly IncomingImage[];
  imageFolder?: string;
  now?: Date;
}

export interface ImageInsertPlan {
  targetType: ImageTargetType | null;
  placement: TexPlacement | null;
  uploads: PlannedImageUpload[];
  refusals: ImageRefusal[];
  snippet: string | null;
}

export interface SnippetImage {
  path: string;
  label: string;
}

const TEX_ACCEPTED_EXTENSIONS = new Set(["png", "jpg", "jpeg", "pdf"]);

const MIME_TO_TEX_EXTENSION: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "application/pdf": "pdf",
};

const SVG_REFUSAL = "LaTeX doesn't support SVG — convert it to PDF first";
const NON_IMAGE_REFUSAL = "Only PNG, JPEG and PDF images can be inserted into a .tex file";
const LABEL_PATTERN = /\\label\s*\{([^{}]*)\}/g;

export function imageTargetType(filePath: string): ImageTargetType | null {
  if (isTexFile(filePath)) return "tex";
  return null;
}

function normalizeImageFolder(folder: string): string {
  const parts = folder
    .trim()
    .split(/[/\\]+/)
    .filter((segment) => segment !== "" && segment !== "." && segment !== "..");
  return parts.length > 0 ? sanitizePath(parts.join("/")) : "";
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function pasteBaseName(now: Date, ext: string): string {
  const date = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const time = `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  return `paste-${date}-${time}.${ext}`;
}

function baseFileName(name: string): string {
  const slash = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  return slash >= 0 ? name.slice(slash + 1) : name;
}

function splitName(fileName: string): { stem: string; dotExt: string } {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0) return { stem: fileName, dotExt: "" };
  return { stem: fileName.slice(0, dot), dotExt: fileName.slice(dot) };
}

function classifyTexImage(
  file: IncomingImage,
): { ok: true; ext: string } | { ok: false; reason: string } {
  const mime = file.type.toLowerCase().split(";")[0]!.trim();
  const ext = extension(baseFileName(file.name));
  if (ext === "svg" || mime === "image/svg+xml") {
    return { ok: false, reason: SVG_REFUSAL };
  }
  if (mime && mime !== "application/octet-stream") {
    const fromMime = MIME_TO_TEX_EXTENSION[mime];
    if (fromMime) return { ok: true, ext: fromMime };
    return { ok: false, reason: NON_IMAGE_REFUSAL };
  }
  if (TEX_ACCEPTED_EXTENSIONS.has(ext)) {
    return { ok: true, ext };
  }
  return { ok: false, reason: NON_IMAGE_REFUSAL };
}

function addParentDirs(path: string, dirs: Set<string>) {
  const parts = path.split("/");
  for (let i = 1; i < parts.length; i++) {
    dirs.add(parts.slice(0, i).join("/"));
  }
}

function folderAncestors(folder: string): string[] {
  if (!folder) return [];
  const parts = folder.split("/");
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

function formatCandidate(folder: string, stem: string, suffix: string, dotExt: string): string {
  const prefix = folder ? `${folder}/` : "";
  const maxStem = Math.max(1, MAX_PATH_LENGTH - prefix.length - suffix.length - dotExt.length);
  return `${prefix}${stem.slice(0, maxStem)}${suffix}${dotExt}`;
}

function allocatePath(
  folder: string,
  baseName: string,
  takenFiles: Set<string>,
  takenDirs: Set<string>,
): string {
  const { stem, dotExt } = splitName(baseName);
  let candidate = formatCandidate(folder, stem, "", dotExt);
  for (let n = 1; takenFiles.has(candidate) || takenDirs.has(candidate); n++) {
    candidate = formatCandidate(folder, stem, `-${n}`, dotExt);
  }
  takenFiles.add(candidate);
  return candidate;
}

function matchesTexExtension(ext: string, target: string): boolean {
  return ext === target || (target === "jpg" && ext === "jpeg");
}

function droppedBaseName(rawName: string, targetExt: string): string {
  const clean = sanitizePath(baseFileName(rawName));
  const ext = extension(clean);
  if (matchesTexExtension(ext, targetExt)) return clean;
  if (TEX_ACCEPTED_EXTENSIONS.has(ext)) return `${splitName(clean).stem}.${targetExt}`;
  return `${clean}.${targetExt}`;
}

export interface ClipboardSnapshot {
  plainText: string;
  types: readonly string[];
  fileNames: readonly string[];
  uriList?: string;
}

function fileNameFromLine(line: string): string {
  const trimmed = line.trim();
  const withoutScheme = trimmed.startsWith("file://") ? trimmed.slice("file://".length) : trimmed;
  let decoded = withoutScheme;
  try {
    decoded = decodeURIComponent(withoutScheme);
  } catch {
    decoded = withoutScheme;
  }
  return baseFileName(decoded);
}

export function clipboardPrefersText(clipboard: ClipboardSnapshot): boolean {
  if (clipboard.plainText === "") return false;
  if (clipboard.fileNames.length === 0) return true;
  if (clipboard.types.includes("text/html") || clipboard.types.includes("text/rtf")) {
    return true;
  }
  const lines = clipboard.plainText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (lines.length === 0) return false;
  if (clipboard.uriList) {
    const uris = new Set(
      clipboard.uriList
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== "" && !line.startsWith("#")),
    );
    if (lines.every((line) => uris.has(line))) return false;
  }
  const names = new Set(clipboard.fileNames.map((name) => baseFileName(name)));
  return !lines.every((line) => names.has(fileNameFromLine(line)));
}

function stripLatexComments(text: string): string {
  let out = "";
  let inComment = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\n") {
      inComment = false;
      out += ch;
      continue;
    }
    if (!inComment && ch === "\\") {
      out += ch + (text[i + 1] ?? "");
      i++;
      continue;
    }
    if (ch === "%") inComment = true;
    out += inComment ? " " : ch;
  }
  return out;
}

export function extractTexLabels(text: string): Set<string> {
  const labels = new Set<string>();
  const cleaned = stripLatexComments(text);
  for (const match of cleaned.matchAll(LABEL_PATTERN)) {
    const label = match[1]?.trim();
    if (label) labels.add(label);
  }
  return labels;
}

function allocateLabel(source: ImageSource, path: string, usedLabels: Set<string>): string {
  if (source === "paste") {
    for (let n = 1; ; n++) {
      const candidate = `fig:${n}`;
      if (!usedLabels.has(candidate)) {
        usedLabels.add(candidate);
        return candidate;
      }
    }
  }
  const { stem } = splitName(baseFileName(path));
  const base = `fig:${stem}`;
  if (!usedLabels.has(base)) {
    usedLabels.add(base);
    return base;
  }
  for (let n = 1; ; n++) {
    const candidate = `${base}-${n}`;
    if (!usedLabels.has(candidate)) {
      usedLabels.add(candidate);
      return candidate;
    }
  }
}

function texPlacementAt(text: string, from: number, to: number): TexPlacement {
  const clampedFrom = Math.max(0, Math.min(from, text.length));
  const clampedTo = Math.max(clampedFrom, Math.min(to, text.length));
  const lineStart = clampedFrom === 0 ? 0 : text.lastIndexOf("\n", clampedFrom - 1) + 1;
  const rawLineEnd = text.indexOf("\n", clampedTo);
  const lineEnd = rawLineEnd === -1 ? text.length : rawLineEnd;
  const before = text.slice(lineStart, clampedFrom);
  const after = text.slice(clampedTo, lineEnd);
  return before.trim() === "" && after.trim() === "" ? "figure" : "inline";
}

export function buildTexSnippet(
  items: readonly SnippetImage[],
  placement: TexPlacement,
): string | null {
  if (items.length === 0) return null;
  if (placement === "inline") {
    return items.map((item) => `\\includegraphics{${item.path}}`).join(" ");
  }
  const blocks = items.map((item, i) => {
    const captionStop = i * 2 + 1;
    const labelStop = i * 2 + 2;
    return [
      "\\begin{figure}[htbp]",
      "\t\\centering",
      `\t\\includegraphics[width=\\linewidth]{${item.path}}`,
      `\t\\caption{\${${captionStop}}}`,
      `\t\\label{\${${labelStop}:${item.label}}}`,
      "\\end{figure}",
    ].join("\n");
  });
  return `${blocks.join("\n\n")}\${0}`;
}

export function formatRefusalMessage(refusal: ImageRefusal): string {
  const name = baseFileName(refusal.name).trim();
  return name ? `${name}: ${refusal.reason}` : refusal.reason;
}

export function planImageInsert(input: ImageInsertInput): ImageInsertPlan {
  const targetType = imageTargetType(input.filePath);
  if (!targetType) {
    return { targetType: null, placement: null, uploads: [], refusals: [], snippet: null };
  }

  const from = input.from;
  const to = input.to ?? from;
  const placement = texPlacementAt(input.text, from, to);
  const folder = normalizeImageFolder(input.imageFolder ?? DEFAULT_IMAGE_FOLDER);
  const now = input.now ?? new Date();

  const takenFiles = new Set(input.projectPaths);
  const takenDirs = new Set<string>();
  for (const path of input.projectPaths) addParentDirs(path, takenDirs);
  for (const dir of input.projectFolders ?? []) {
    takenDirs.add(dir);
    addParentDirs(dir, takenDirs);
  }

  const usedLabels = extractTexLabels(input.text);
  for (const source of input.projectTexts ?? []) {
    for (const label of extractTexLabels(source)) usedLabels.add(label);
  }
  for (const label of input.extraLabels ?? []) usedLabels.add(label);

  const folderBlocked = folderAncestors(folder).some((ancestor) => takenFiles.has(ancestor));
  const uploads: PlannedImageUpload[] = [];
  const refusals: ImageRefusal[] = [];

  for (const [index, file] of input.files.entries()) {
    const verdict = classifyTexImage(file);
    if (!verdict.ok) {
      refusals.push({ index, name: file.name, reason: verdict.reason });
      continue;
    }
    if (folderBlocked) {
      refusals.push({
        index,
        name: file.name,
        reason: `Image folder "${folder}" conflicts with an existing file`,
      });
      continue;
    }
    const baseName =
      file.source === "paste"
        ? pasteBaseName(now, verdict.ext)
        : droppedBaseName(file.name, verdict.ext);
    const path = allocatePath(folder, baseName, takenFiles, takenDirs);
    const label = allocateLabel(file.source, path, usedLabels);
    uploads.push({ index, path, label, source: file.source });
  }

  return {
    targetType,
    placement,
    uploads,
    refusals,
    snippet: buildTexSnippet(uploads, placement),
  };
}
