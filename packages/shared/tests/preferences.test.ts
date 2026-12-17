import { expect, test } from "vite-plus/test";
import { Preferences, savedPreferences } from "../src/preferences.ts";

test("stored preferences fall back to defaults per field", () => {
  expect(Preferences.parse(undefined)).toEqual({
    theme: "system",
    lineWrap: true,
    previewTabs: true,
    hideReferenceHint: false,
  });
  expect(
    Preferences.parse({ theme: "dark", lineWrap: "yes", previewTabs: false, extra: 1 }),
  ).toEqual({
    theme: "dark",
    lineWrap: true,
    previewTabs: false,
    hideReferenceHint: false,
  });
});

test("saved preferences keep only valid stored fields", () => {
  expect(savedPreferences(null)).toEqual({});
  expect(savedPreferences("dark")).toEqual({});
  expect(
    savedPreferences({
      theme: "blue",
      lineWrap: false,
      previewTabs: null,
      hideReferenceHint: true,
      x: 1,
    }),
  ).toEqual({ lineWrap: false, hideReferenceHint: true });
  expect(savedPreferences({ theme: "system" })).toEqual({ theme: "system" });
});
