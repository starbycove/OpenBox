/**
 * Browser-only stand-in for the Tauri backend, so `pnpm dev` can be opened in
 * a normal browser to iterate on the UI. Loaded from main.tsx only in dev
 * builds when the page is not running inside the Tauri webview.
 */
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import catalogRaw from "../../catalog/featured.json?raw";
import type { FeaturedCatalog, OpenBoxProfile } from "@/types";

const catalog = JSON.parse(catalogRaw) as FeaturedCatalog;

const profile: OpenBoxProfile = {
  version: 1,
  updated_at: new Date().toISOString(),
  mirror_preset: "tsinghua",
  install_concurrency: 3,
  groups: ["日常办公", "软件开发"],
  apps: catalog.apps.slice(0, 6).map((a) => ({
    id: a.id,
    name: a.name,
    group: a.category,
    description: a.description,
    kind: a.kind,
    brew_casks: a.brew_casks ?? [],
    brew_formula: a.brew_formula ?? null,
    github_repo: a.github_repo ?? null,
    website: a.website ?? null,
    dock_apps: a.dock_apps ?? [],
    icon_url: a.icon_url ?? null,
  })),
  dock_system_apps: ["Finder", "System Settings"],
};

const localApps = catalog.apps.slice(0, 14).map((a, i) => ({
  id: a.id,
  name: a.name,
  app_name: `${a.name}.app`,
  app_path: `/Applications/${a.name}.app`,
  brew_cask: a.brew_casks?.[0] ?? null,
  outdated: i % 5 === 0,
  icon_data_url: null,
}));

const lanStatus = {
  running: false,
  root_dir: null,
  port: 8080,
  show_hidden: false,
  serve_index: true,
  allow_upload: false,
  urls: [],
  primary_url: null,
  started_at: null,
  request_count: 0,
  recent_logs: [],
  notes: [],
};

const handlers: Record<string, (args: Record<string, unknown>) => unknown> = {
  get_env_status: () => ({
    arch: "aarch64",
    macos_version: "15.2",
    xcode_clt_installed: true,
    brew_installed: true,
    brew_path: "/opt/homebrew/bin/brew",
    brew_version: "4.4.20",
    mirror_preset: "tsinghua",
    icloud_available: true,
    icloud_path: null,
  }),
  get_proxy_config: () => ({ enabled: false, url: null }),
  get_lan_server_status: () => lanStatus,
  check_app_update: () => ({
    current_version: __APP_VERSION__,
    latest_version: __APP_VERSION__,
    has_update: false,
    release_url: "https://github.com/starbycove/open-box/releases",
  }),
  list_google_accounts: () => [],
  load_profile: () => profile,
  save_profile: (args) => args.profile ?? profile,
  discover_local_apps: () => localApps,
  scan_installed_apps: (args) =>
    ((args.apps as { id: string }[]) ?? []).map((a, i) => ({
      id: a.id,
      installed: i % 2 === 0,
      via_brew: true,
      app_path: null,
      outdated: i === 0,
      icon_data_url: null,
    })),
  fetch_featured_catalog: () => catalog,
  search_brew_catalog: () => [],
  list_dock_backups: () => [],
  get_mac_tweaks: () => ({
    natural_scroll: true,
    key_repeat: false,
    show_hidden_files: false,
    show_all_extensions: true,
    finder_bars: true,
    no_ds_store: false,
    dock_autohide_fast: false,
    screencapture_no_shadow: true,
  }),
  get_autostart_enabled: () => false,
  scan_google_drives: () => [],
  scan_chrome_profiles: () => [],
  get_totp_codes: () => [],
  discover_lan_proxies: () => [],
  install_app: () => new Promise((resolve) => setTimeout(() => resolve(null), 6000)),
  upgrade_app: () => new Promise((resolve) => setTimeout(() => resolve(null), 6000)),
};

export function installTauriMock() {
  mockWindows("main");
  mockIPC(
    (cmd, args) => {
      const handler = handlers[cmd];
      if (handler) return handler((args ?? {}) as Record<string, unknown>);
      console.info("[mock tauri] unhandled", cmd, args);
      return null;
    },
    { shouldMockEvents: true }
  );
}
