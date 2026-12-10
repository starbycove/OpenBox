import wingetStarterCatalog from "../../catalog/winget-starter.json";
import type { AppItem, FeaturedApp } from "@/types";
import { STAR_VAULT_APPS } from "@/lib/starVault";

interface WingetStarterMapping {
  featured_id: string;
  winget_id: string;
  winget_source: string;
}

interface WingetStarterOmitted {
  featured_id: string;
  reason: string;
}

interface WingetStarterCatalogFile {
  verified_at: string;
  apps: WingetStarterMapping[];
  omitted: WingetStarterOmitted[];
}

const catalog = wingetStarterCatalog as WingetStarterCatalogFile;

const mappingByFeaturedId = new Map(
  catalog.apps.map((entry) => [entry.featured_id, entry])
);

export interface WingetStarterApp {
  featured: FeaturedApp;
  wingetId: string;
  wingetSource: string;
}

/** Starter-pack apps that have a real winget package id, in the Mac list order. */
export const WINGET_STARTER_APPS: WingetStarterApp[] = STAR_VAULT_APPS.flatMap(
  (featured) => {
    const mapped = mappingByFeaturedId.get(featured.id);
    if (!mapped) return [];
    return [
      {
        featured,
        wingetId: mapped.winget_id,
        wingetSource: mapped.winget_source || "winget",
      },
    ];
  }
);

export const WINGET_STARTER_OMITTED: Array<{ name: string; reason: string }> =
  STAR_VAULT_APPS.flatMap((featured) => {
    if (mappingByFeaturedId.has(featured.id)) return [];
    const reason =
      catalog.omitted.find((entry) => entry.featured_id === featured.id)?.reason ??
      "winget 源里没有对应的软件包";
    return [{ name: featured.name, reason }];
  });

export const WINGET_STARTER_VERIFIED_AT = catalog.verified_at;

export function wingetStarterGroups(): Array<{
  category: string;
  apps: WingetStarterApp[];
}> {
  const map = new Map<string, WingetStarterApp[]>();
  for (const app of WINGET_STARTER_APPS) {
    const list = map.get(app.featured.category) ?? [];
    list.push(app);
    map.set(app.featured.category, list);
  }
  return Array.from(map.entries()).map(([category, apps]) => ({ category, apps }));
}

export function wingetStarterToAppItem(app: WingetStarterApp): AppItem {
  return {
    id: app.wingetId,
    name: app.featured.name,
    group: app.featured.category,
    description: app.featured.description,
    kind: "winget",
    brew_casks: [],
    brew_formula: null,
    github_repo: null,
    website: app.featured.website || null,
    dock_apps: [],
    icon_url: app.featured.icon_url || null,
    winget_id: app.wingetId,
    winget_source: app.wingetSource,
  };
}
