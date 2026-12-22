import type { Valkey } from "iovalkey";
import * as z from "zod";

const COMPILE_LOG_TTL_SECONDS = 86_400;

const CompileLogEntrySchema = z.object({
  seq: z.number().int().positive(),
  log: z.string(),
});

export interface CompileLogEntry {
  seq: number;
  log: string;
}

export interface CompileLogStore {
  save(projectId: string, seq: number, log: string): Promise<void>;
  get(projectId: string): Promise<CompileLogEntry | null>;
}

export function valkeyCompileLogs(valkey: Valkey): CompileLogStore {
  const key = (projectId: string) => `compile-log:${projectId}`;
  return {
    async save(projectId, seq, log) {
      await valkey.set(key(projectId), JSON.stringify({ seq, log }), "EX", COMPILE_LOG_TTL_SECONDS);
    },
    async get(projectId) {
      const raw = await valkey.get(key(projectId));
      if (!raw) return null;
      try {
        const parsed = CompileLogEntrySchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
      } catch {
        return null;
      }
    },
  };
}

export function memoryCompileLogs(): CompileLogStore {
  const entries = new Map<string, CompileLogEntry>();
  return {
    async save(projectId, seq, log) {
      entries.set(projectId, { seq, log });
    },
    async get(projectId) {
      return entries.get(projectId) ?? null;
    },
  };
}
