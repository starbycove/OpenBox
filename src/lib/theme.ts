import type { ThemeMode } from "@/types";

export const THEME_STORAGE_KEY = "openbox-theme-mode-v1";
export const THEME_CHANGED_EVENT = "openbox-theme-changed";

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === "light" || value === "warm" || value === "dark";
}

export function readStoredTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (isThemeMode(saved)) {
      return saved;
    }
  } catch {
    // ignore
  }
  return "light";
}

export function applyThemeToDom(theme: ThemeMode): void {
  const root = document.documentElement;
  root.classList.toggle("dark", theme === "dark");
  root.classList.toggle("warm", theme === "warm");
}
