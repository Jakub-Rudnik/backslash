import * as z from "zod";

const Theme = z.enum(["light", "dark", "system"]);

const PreferenceFields = z.object({
  theme: Theme.catch("system"),
  lineWrap: z.boolean().catch(true),
  previewTabs: z.boolean().catch(true),
  hideReferenceHint: z.boolean().catch(false),
});

const Preferences = PreferenceFields.catch(() => PreferenceFields.parse({}));

const PreferencesPatch = z
  .object({
    theme: Theme,
    lineWrap: z.boolean(),
    previewTabs: z.boolean(),
    hideReferenceHint: z.boolean(),
  })
  .partial();

type Preferences = z.infer<typeof Preferences>;
type PreferencesPatch = z.infer<typeof PreferencesPatch>;

const StoredRecord = z.record(z.string(), z.unknown()).catch({});

function savedPreferences(stored: unknown): PreferencesPatch {
  const raw = StoredRecord.parse(stored);
  const valid = Object.entries(Preferences.parse(stored)).filter(
    ([key, value]) => raw[key] === value,
  );
  return PreferencesPatch.parse(Object.fromEntries(valid));
}

export { Preferences, PreferencesPatch, savedPreferences };
