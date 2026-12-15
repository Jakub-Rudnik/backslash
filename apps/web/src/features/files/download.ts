import type { DocFile } from "@backslash/shared/doc";
import { strToU8, zip, type Zippable } from "fflate";
import { fetchBlob } from "@/lib/api";

async function fileBytes(projectId: string, file: DocFile) {
  return file.kind === "text"
    ? strToU8(file.text.toJSON())
    : new Uint8Array(await (await fetchBlob(projectId, file.hash)).arrayBuffer());
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function downloadFile(projectId: string, file: DocFile) {
  const blob =
    file.kind === "text" ? new Blob([file.text.toJSON()]) : await fetchBlob(projectId, file.hash);
  save(blob, file.path.slice(file.path.lastIndexOf("/") + 1));
}

export async function downloadZip(projectId: string, files: DocFile[], name: string, base = "") {
  const prefix = base ? `${base}/` : "";
  const entries: Zippable = {};
  await Promise.all(
    files.map(async (f) => {
      entries[f.path.slice(prefix.length)] = await fileBytes(projectId, f);
    }),
  );
  const data = await new Promise<Uint8Array>((resolve, reject) =>
    zip(entries, (err, out) => (err ? reject(err) : resolve(out))),
  );
  save(new Blob([data.slice()], { type: "application/zip" }), name);
}
