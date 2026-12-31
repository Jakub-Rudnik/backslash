import { BlobHash } from "@backslash/shared";
import { readFile, stat } from "node:fs/promises";
import { promisify } from "node:util";
import { constants, zstdCompress } from "node:zlib";
import { MB } from "../../lib/usage.ts";

const compress = promisify(zstdCompress);

const MAX_DELTA_SOURCE = 32 * MB;
const MAX_DELTA_RATIO = 0.5;
const MIN_BROWSER_WINDOW = 8 * MB;
const DCZ_MAGIC = Buffer.from([0x5e, 0x2a, 0x4d, 0x18, 0x20, 0, 0, 0]);
const AVAILABLE_DICTIONARY = /^:([A-Za-z0-9+/]{43}=):$/;
const MAX_SERVED = 10_000;
const MAX_CONCURRENT_DELTAS = 2;

export function offeredDictionary(
  available: string | string[] | undefined,
  acceptEncoding: string | string[] | undefined,
): string | null {
  const accepted = String(acceptEncoding ?? "")
    .split(",")
    .some((encoding) => encoding.trim().toLowerCase() === "dcz");
  const digest = AVAILABLE_DICTIONARY.exec(String(available ?? "").trim())?.[1];
  if (!accepted || !digest) return null;
  return BlobHash.safeParse(Buffer.from(digest, "base64").toString("hex")).data ?? null;
}

export function servedPdfs() {
  const served = new Set<string>();
  const key = (projectId: string, hash: string) => `${projectId}/${hash}`;
  return {
    add(projectId: string, hash: string) {
      served.delete(key(projectId, hash));
      served.add(key(projectId, hash));
      if (served.size > MAX_SERVED) served.delete(served.values().next().value!);
    },
    has: (projectId: string, hash: string) => served.has(key(projectId, hash)),
  };
}

function hashLogCovering(dictionarySize: number) {
  const indexedBytesPerSlot = 8;
  return Math.max(17, Math.ceil(Math.log2(dictionarySize / indexedBytesPerSlot)));
}

type Dictionary = { path: string; hash: string };
type Target = { path: string; size: number };

const inFlight = new Map<string, Promise<Buffer | null>>();

export function pdfDelta(dictionary: Dictionary, target: Target): Promise<Buffer | null> {
  const key = `${dictionary.path}:${target.path}`;
  const running = inFlight.get(key);
  if (running) return running;
  if (inFlight.size >= MAX_CONCURRENT_DELTAS) return Promise.resolve(null);
  const delta = compressDelta(dictionary, target).finally(() => inFlight.delete(key));
  inFlight.set(key, delta);
  return delta;
}

async function compressDelta(dictionary: Dictionary, target: Target): Promise<Buffer | null> {
  const base = await stat(dictionary.path).catch(() => null);
  if (!base?.isFile() || Math.max(base.size, target.size) > MAX_DELTA_SOURCE) return null;
  if (target.size >= Math.max(MIN_BROWSER_WINDOW, base.size * 1.25)) return null;
  const [from, to] = await Promise.all([
    readFile(dictionary.path).catch(() => null),
    readFile(target.path),
  ]);
  if (!from) return null;
  const delta = await compress(to, {
    dictionary: from,
    pledgedSrcSize: to.length,
    params: {
      [constants.ZSTD_c_compressionLevel]: 3,
      [constants.ZSTD_c_windowLog]: Math.max(10, Math.ceil(Math.log2(target.size))),
      [constants.ZSTD_c_hashLog]: hashLogCovering(base.size),
    },
  });
  if (delta.length > target.size * MAX_DELTA_RATIO) return null;
  return Buffer.concat([DCZ_MAGIC, Buffer.from(dictionary.hash, "hex"), delta]);
}
