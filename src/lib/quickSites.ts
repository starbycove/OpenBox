import type { QuickSite, TrayBubbleSettings } from "../types.ts";
import { BRAND_ICONS } from "./brandIcons.ts";
import { GOOGLE_BUILTIN_SERVICES, type GoogleServiceKey } from "./googleServices.ts";

export const MAX_QUICK_SITES = 60;

const BUILTIN_ICON_KEYS = new Set<string>(GOOGLE_BUILTIN_SERVICES.map((s) => s.key));

/** Built-in icon keys users can pick for a site. */
export const QUICK_SITE_ICON_KEYS: string[] = [
  ...GOOGLE_BUILTIN_SERVICES.map((s) => s.key),
  ...Object.keys(BRAND_ICONS),
];

export interface QuickSiteGroup {
  id: string;
  label: string;
  /** Ring of the quick-site wheel, counted from the center. Groups may share a ring. */
  layer: number;
}

export const OTHER_GROUP_ID = "other";

export const QUICK_SITE_GROUPS: QuickSiteGroup[] = [
  { id: "google", label: "谷歌", layer: 0 },
  { id: "social", label: "社交", layer: 1 },
  { id: "ai", label: "AI", layer: 2 },
  { id: "game_cn", label: "小游戏", layer: 3 },
  { id: "game_create", label: "互动创作", layer: 3 },
  { id: "game_phone", label: "手机厂商", layer: 3 },
  { id: "game_community", label: "游戏社区", layer: 3 },
  { id: "game_pc", label: "PC 与独立游戏", layer: 3 },
  { id: "game_web", label: "网页游戏与分发", layer: 3 },
  { id: "game_store", label: "应用商店", layer: 3 },
  { id: "game_platform", label: "平台内游戏", layer: 3 },
  { id: OTHER_GROUP_ID, label: "其他", layer: 3 },
];

const GROUP_INDEX = new Map(QUICK_SITE_GROUPS.map((g, i) => [g.id, i]));

type Preset = [id: string, label: string, url: string, icon: string | null, authUser?: boolean];

function preset(group: string, sites: Preset[]): QuickSite[] {
  return sites.map(([id, label, url, icon, authUser]) => ({
    id,
    label,
    url,
    icon,
    supportsAuthUser: authUser === true,
    group,
  }));
}

export const DEFAULT_QUICK_SITES: QuickSite[] = [
  ...preset("google", [
    ["gmail", "Gmail", "https://mail.google.com/mail/u/0/#inbox", "gmail", true],
    ["youtube", "YouTube", "https://www.youtube.com", "youtube", true],
    ["drive", "Drive", "https://drive.google.com", "drive", true],
    ["cloud", "Cloud", "https://console.cloud.google.com", "cloud", true],
    ["aistudio", "AI Studio", "https://aistudio.google.com", "aistudio", true],
    ["flow", "Flow 视频", "https://labs.google/flow", null],
    ["flowmusic", "Flow Music", "https://www.flowmusic.app/", null],
  ]),
  ...preset("social", [
    ["x", "X", "https://x.com", "x"],
    ["github", "GitHub", "https://github.com", "github"],
  ]),
  ...preset("ai", [
    ["claude", "Claude", "https://claude.ai", "claude"],
    ["chatgpt", "ChatGPT", "https://chatgpt.com", "chatgpt"],
    ["antigravity", "Antigravity", "https://antigravity.google", null],
  ]),
  // Chinese platforms
  ...preset("game_cn", [
    ["wechat", "微信小游戏", "https://mp.weixin.qq.com/", "wechat"],
    ["douyin", "抖音小游戏", "https://developer.open-douyin.com/", "douyin"],
    ["taptap", "TapTap", "https://developer.taptap.cn/", null],
    ["xiaohongshu", "小红书小游戏", "https://miniapp.xiaohongshu.com/", "xiaohongshu"],
  ]),
  ...preset("game_create", [
    ["bilibilitoy", "B站 Toy", "https://www.bilibili.com/toy/publish", "bilibili"],
    ["douyincard", "抖音兴趣卡", "https://creator.douyin.com/creator-micro/ai-application/creator?_withType=true&space=%22ai_ext_personal%22&tab_name=ai_workshop", "douyin"],
    ["yoola", "快手 Yoola", "https://yoola.kuaishou.com/", "kuaishou"],
    ["redapp", "小红书小工具", "https://creator.xiaohongshu.com/new/red-app", "xiaohongshu"],
  ]),
  ...preset("game_phone", [
    ["huawei", "华为快游戏", "https://developer.huawei.com/consumer/cn/service/josp/agc/index.html", "huawei"],
    ["oppo", "OPPO 小游戏", "https://open.oppomobile.com/", "oppo"],
    ["vivo", "vivo 小游戏", "https://minigame.vivo.com.cn/", "vivo"],
  ]),
  ...preset("game_community", [
    ["4399", "4399", "https://open.4399.cn/", null],
    ["233", "233 工坊", "https://www.233leyuan.com/post-detail/2074084098990809088", null],
  ]),
  // Overseas platforms
  ...preset("game_pc", [
    ["steam", "Steam 国际版", "https://partner.steamgames.com/", "steam"],
    ["epicgames", "Epic Games Store", "https://dev.epicgames.com/portal", "epicgames"],
    ["itchio", "itch.io", "https://itch.io/dashboard", "itchio"],
  ]),
  ...preset("game_web", [
    ["crazygames", "CrazyGames", "https://developer.crazygames.com/", null],
    ["poki", "Poki", "https://developers.poki.com/", null],
    ["yandexgames", "Yandex Games", "https://games.yandex.com/console/", "yandex"],
    ["playgama", "Playgama", "https://developer.playgama.com/", null],
    ["y8", "Y8", "https://developer.y8.com/", null],
    ["gamedistribution", "GameDistribution", "https://developer.gamedistribution.com/", null],
    ["gamemonetize", "GameMonetize", "https://gamemonetize.com/developers", null],
  ]),
  ...preset("game_store", [
    ["googleplay", "Google Play", "https://play.google.com/console", "googleplay"],
    ["appstore", "App Store", "https://appstoreconnect.apple.com/", "appstore"],
  ]),
  ...preset("game_platform", [
    ["roblox", "Roblox", "https://create.roblox.com/", "roblox"],
    ["discord", "Discord Activities", "https://discord.com/developers/applications", "discord"],
    ["playables", "YouTube Playables", "https://developers.google.com/youtube/gaming/playables", "youtube_playables"],
  ]),
];

// Bilibili's preset sits on its main domain, which people also add as an ordinary site.
const PRESET_GROUP_BY_HOST = new Map(
  DEFAULT_QUICK_SITES.filter((s) => s.id !== "bilibilitoy").map((s) => [new URL(s.url).hostname.replace(/^www\./, ""), s.group])
);

/** The site's own group when valid, otherwise a guess from its address. */
export function inferQuickSiteGroup(site: { group?: unknown; url: string }): string {
  if (typeof site.group === "string" && GROUP_INDEX.has(site.group)) return site.group;
  const host = quickSiteHost(site.url);
  const known = PRESET_GROUP_BY_HOST.get(host);
  if (known) return known;
  if (/(^|\.)google(\.com)?$/.test(host)) return "google";
  return OTHER_GROUP_ID;
}

/** Orders sites by group, keeping their order inside each group. */
export function sortSitesByGroup(sites: QuickSite[]): QuickSite[] {
  const rank = (s: QuickSite) => GROUP_INDEX.get(s.group) ?? QUICK_SITE_GROUPS.length;
  return sites
    .map((site, i) => ({ site, i }))
    .sort((a, b) => rank(a.site) - rank(b.site) || a.i - b.i)
    .map(({ site }) => site);
}

export function isGameSite(site: QuickSite): boolean {
  return site.group.startsWith("game_");
}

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
    out.push({
      id,
      label,
      url,
      icon,
      supportsAuthUser: r.supportsAuthUser === true,
      group: inferQuickSiteGroup({ group: r.group, url }),
    });
    if (out.length >= MAX_QUICK_SITES) break;
  }
  return sortSitesByGroup(out);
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

/** Developer sites with no usable icon of their own, and the site to take it from. */
const FAVICON_HOSTS: Record<string, string> = {
  "developer.playgama.com": "playgama.com",
  "developer.y8.com": "www.y8.com",
  "developer.gamedistribution.com": "gamedistribution.com",
};

export function quickSiteFaviconUrl(url: string): string | null {
  try {
    const { hostname } = new URL(url);
    if (!hostname) return null;
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(FAVICON_HOSTS[hostname] ?? hostname)}&sz=64`;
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
