import type { ThemeMode } from "@/types";

export const THEME_STORAGE_KEY = "openbox-theme-mode-v1";
export const THEME_CHANGED_EVENT = "openbox-theme-changed";

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === "light" || value === "dark";
}

export function readStoredTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (isThemeMode(saved)) {
      return saved;
    }
    // The retired "warm" theme falls back to light.
    if (saved === "warm") {
      localStorage.setItem(THEME_STORAGE_KEY, "light");
      return "light";
    }
  } catch {
    // ignore
  }
  return "light";
}

export function applyThemeToDom(theme: ThemeMode): void {
  const root = document.documentElement;
  root.classList.toggle("dark", theme === "dark");
  root.classList.remove("warm");
}
