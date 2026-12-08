import type { QuickSite, TrayBubbleSettings } from "../types.ts";
import { GOOGLE_BUILTIN_SERVICES, type GoogleServiceKey } from "./googleServices.ts";

export const MAX_QUICK_SITES = 40;

const BUILTIN_ICON_KEYS = new Set<string>(GOOGLE_BUILTIN_SERVICES.map((s) => s.key));

/** Built-in brand icon keys users can pick for a site. */
export const QUICK_SITE_ICON_KEYS: GoogleServiceKey[] = GOOGLE_BUILTIN_SERVICES.map(
  (s) => s.key
);

export const DEFAULT_QUICK_SITES: QuickSite[] = GOOGLE_BUILTIN_SERVICES.map((s) => ({
  id: s.key,
  label: s.label,
  url: s.url,
  icon: s.key,
  supportsAuthUser: s.supportsAuthUser,
}));

export function isBuiltinIconKey(key: string | null | undefined): key is GoogleServiceKey {
  return typeof key === "string" && BUILTIN_ICON_KEYS.has(key);
}

/** Adds https:// when missing; returns null when it still isn't a valid http(s) URL. */
export function normalizeQuickSiteUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function sanitizeQuickSites(raw: unknown): QuickSite[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: QuickSite[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Partial<QuickSite>;
    const id = typeof r.id === "string" ? r.id.trim() : "";
    const url = typeof r.url === "string" ? r.url.trim() : "";
    if (!id || !url || seen.has(id)) continue;
    seen.add(id);
    const label = typeof r.label === "string" && r.label.trim() ? r.label.trim() : url;
    const icon = typeof r.icon === "string" && r.icon.trim() ? r.icon.trim() : null;
    out.push({ id, label, url, icon, supportsAuthUser: r.supportsAuthUser === true });
    if (out.length >= MAX_QUICK_SITES) break;
  }
  return out;
}

/** The effective site list: the user's list when set, otherwise the built-in defaults. */
export function resolveQuickSites(
  settings: Pick<TrayBubbleSettings, "quickSites"> | null | undefined
): QuickSite[] {
  if (settings && Array.isArray(settings.quickSites)) return settings.quickSites;
  return DEFAULT_QUICK_SITES;
}

export function newQuickSiteId(): string {
  return `site-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function quickSiteHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function quickSiteFaviconUrl(url: string): string | null {
  try {
    const { hostname } = new URL(url);
    if (!hostname) return null;
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostname)}&sz=64`;
  } catch {
    return null;
  }
}

export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) {
    return list;
  }
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}
