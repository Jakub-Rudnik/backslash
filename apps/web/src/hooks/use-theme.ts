import { useEffect } from "react";
import { useMediaQuery } from "@/hooks/use-media-query";
import { usePreferences } from "@/hooks/use-preferences";

export type Theme = "light" | "dark";

export function useTheme() {
  const { preferences, update } = usePreferences();
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)");
  const choice = preferences.theme;
  const theme: Theme = choice === "system" ? (systemDark ? "dark" : "light") : choice;

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  return { theme, toggle: () => update({ theme: theme === "dark" ? "light" : "dark" }) };
}
