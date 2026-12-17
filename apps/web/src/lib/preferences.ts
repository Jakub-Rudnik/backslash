import { Preferences, PreferencesPatch } from "@backslash/shared";

export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const CACHE_KEY = "preferences";

const LEGACY_KEYS = {
  theme: "theme",
  lineWrap: "editor-line-wrap",
  hideReferenceHint: "hide-reference-hint",
} as const;

function legacyPreferences(storage: PreferenceStorage): PreferencesPatch {
  const theme = storage.getItem(LEGACY_KEYS.theme);
  const lineWrap = storage.getItem(LEGACY_KEYS.lineWrap);
  return {
    ...((theme === "light" || theme === "dark") && { theme }),
    ...(lineWrap !== null && { lineWrap: lineWrap !== "off" }),
    ...(storage.getItem(LEGACY_KEYS.hideReferenceHint) === "1" && { hideReferenceHint: true }),
  };
}

export async function migrateLegacyPreferences(
  saved: PreferencesPatch,
  storage: PreferenceStorage,
  send: (patch: PreferencesPatch) => Promise<PreferencesPatch>,
): Promise<PreferencesPatch> {
  const unsaved = Object.entries(legacyPreferences(storage)).filter(([key]) => !(key in saved));
  const result =
    unsaved.length > 0 ? await send(PreferencesPatch.parse(Object.fromEntries(unsaved))) : saved;
  for (const key of Object.values(LEGACY_KEYS)) storage.removeItem(key);
  return result;
}

export function cachedPreferences(storage: PreferenceStorage): Preferences {
  const cached = storage.getItem(CACHE_KEY);
  if (cached === null) return Preferences.parse(legacyPreferences(storage));
  try {
    return Preferences.parse(JSON.parse(cached));
  } catch {
    return Preferences.parse({});
  }
}

export function cachePreferences(storage: PreferenceStorage, preferences: Preferences) {
  storage.setItem(CACHE_KEY, JSON.stringify(preferences));
}
