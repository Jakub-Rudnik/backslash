import type { PreferencesPatch } from "@backslash/shared";
import { describe, expect, test } from "vite-plus/test";
import { cachedPreferences, migrateLegacyPreferences } from "./preferences";

class MemoryStorage {
  items: Map<string, string>;

  constructor(items: Record<string, string> = {}) {
    this.items = new Map(Object.entries(items));
  }

  getItem(key: string) {
    return this.items.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    this.items.set(key, value);
  }

  removeItem(key: string) {
    this.items.delete(key);
  }
}

const LEGACY = { theme: "dark", "editor-line-wrap": "off", "hide-reference-hint": "1" };

describe("migrating local preferences", () => {
  test("values the server doesn't have yet are sent up, then the local keys are removed", async () => {
    const storage = new MemoryStorage({ ...LEGACY, "project-layout": "{}" });
    const sent: PreferencesPatch[] = [];
    const saved = await migrateLegacyPreferences({ theme: "light" }, storage, async (patch) => {
      sent.push(patch);
      return { theme: "light", ...patch };
    });

    expect(sent).toEqual([{ lineWrap: false, hideReferenceHint: true }]);
    expect(saved).toEqual({ theme: "light", lineWrap: false, hideReferenceHint: true });
    expect([...storage.items.keys()]).toEqual(["project-layout"]);
  });

  test("nothing is sent when the server has every local value or there are none", async () => {
    const sends: PreferencesPatch[] = [];
    const send = async (patch: PreferencesPatch) => {
      sends.push(patch);
      return patch;
    };
    const storage = new MemoryStorage({ "editor-line-wrap": "on" });
    expect(await migrateLegacyPreferences({ lineWrap: false }, storage, send)).toEqual({
      lineWrap: false,
    });
    expect(storage.items.size).toBe(0);
    expect(await migrateLegacyPreferences({}, new MemoryStorage(), send)).toEqual({});
    expect(sends).toEqual([]);
  });

  test("local keys stay when sending fails", async () => {
    const storage = new MemoryStorage(LEGACY);
    await expect(
      migrateLegacyPreferences({}, storage, async () => {
        throw new Error("offline");
      }),
    ).rejects.toThrow("offline");
    expect(storage.items.size).toBe(3);
  });
});

describe("the local copy", () => {
  test("is the last fetched value, or the legacy keys before the first fetch", () => {
    expect(cachedPreferences(new MemoryStorage(LEGACY))).toEqual({
      theme: "dark",
      lineWrap: false,
      previewTabs: true,
      hideReferenceHint: true,
    });
    expect(
      cachedPreferences(
        new MemoryStorage({ ...LEGACY, preferences: JSON.stringify({ theme: "light" }) }),
      ),
    ).toEqual({ theme: "light", lineWrap: true, previewTabs: true, hideReferenceHint: false });
    expect(cachedPreferences(new MemoryStorage({ preferences: "{broken" }))).toEqual({
      theme: "system",
      lineWrap: true,
      previewTabs: true,
      hideReferenceHint: false,
    });
  });
});
