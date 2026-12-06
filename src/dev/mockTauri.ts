/**
 * Browser-only stand-in for the Tauri backend, so `pnpm dev` can be opened in
 * a normal browser to iterate on the UI. Loaded from main.tsx only in dev
 * builds when the page is not running inside the Tauri webview.
 */
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import catalogRaw from "../../catalog/featured.json?raw";
import type {
  FeaturedCatalog,
  MacTweakKey,
  MacTweaksStatus,
  MaintenanceAction,
  OpenBoxProfile,
  QuarantinedApp,
} from "@/types";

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
  root_dir: "/Users/demo/Downloads",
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

const DEFAULT_SCREENSHOT_DIR = "/Users/demo/Desktop";

const tweaksState: MacTweaksStatus = {
  natural_scroll: true,
  key_repeat: false,
  three_finger_drag: false,
  keep_awake: false,
  menubar_compact: false,
  show_hidden_files: false,
  show_all_extensions: true,
  finder_bars: true,
  no_ds_store: false,
  dock_autohide_fast: false,
  screencapture_no_shadow: true,
  screenshot_format: "png",
  screenshot_location: DEFAULT_SCREENSHOT_DIR,
};

let quarantinedApps: QuarantinedApp[] = [
  {
    name: "Raycast",
    app_name: "Raycast.app",
    app_path: "/Applications/Raycast.app",
    quarantine_info: "来源：Google Chrome",
    icon_data_url: null,
  },
  {
    name: "LocalSend",
    app_name: "LocalSend.app",
    app_path: "/Applications/LocalSend.app",
    quarantine_info: "来源：Safari",
    icon_data_url: null,
  },
];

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
    release_url: "https://github.com/starbycove/OpenBox/releases",
  }),
  list_google_accounts: () => [],
  sync_google_accounts_from_chrome: () => [],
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
  get_mac_tweaks: () => ({ ...tweaksState }),
  set_mac_tweak: (args) => {
    const key = args.key as MacTweakKey;
    const enabled = Boolean(args.enabled);
    if (key in tweaksState && typeof tweaksState[key] === "boolean") {
      (tweaksState as unknown as Record<string, unknown>)[key] = enabled;
    }
    const snapshot = { ...tweaksState };
    void emit("mac-tweaks-changed", snapshot).catch(() => {});
    if (key === "keep_awake") {
      void emit("keep-awake-changed", snapshot.keep_awake).catch(() => {});
    }
    return snapshot;
  },
  get_keep_awake_status: () => tweaksState.keep_awake,
  set_keep_awake: (args) => {
    tweaksState.keep_awake = Boolean(args.enabled);
    void emit("keep-awake-changed", tweaksState.keep_awake).catch(() => {});
    void emit("mac-tweaks-changed", { ...tweaksState }).catch(() => {});
    return tweaksState.keep_awake;
  },
  set_screenshot_config: (args) => {
    if (typeof args.format === "string" && args.format) {
      tweaksState.screenshot_format = args.format;
    }
    if (args.resetLocation === true) {
      tweaksState.screenshot_location = DEFAULT_SCREENSHOT_DIR;
    } else if (typeof args.location === "string" && args.location.trim()) {
      tweaksState.screenshot_location = args.location.trim();
    }
    const snapshot = { ...tweaksState };
    void emit("mac-tweaks-changed", snapshot).catch(() => {});
    return snapshot;
  },
  scan_quarantined_apps: () => [...quarantinedApps],
  remove_app_quarantine: (args) => {
    const appPath = String(args.appPath || "").trim();
    const appName = appPath.split("/").pop() || "App.app";
    quarantinedApps = quarantinedApps.filter((a) => a.app_path !== appPath);
    return {
      app_path: appPath,
      app_name: appName,
      used_admin: appPath.startsWith("/Applications/"),
      message: `已解除 ${appName} 的 Gatekeeper 隔离属性`,
    };
  },
  resolve_app_bundle_by_name: (args) => {
    const name = String(args.appName || "").trim();
    if (!name.toLowerCase().endsWith(".app")) return null;
    return `/Applications/${name}`;
  },
  run_maintenance_action: (args) => {
    const action = String(args.action || "") as MaintenanceAction;
    const messages: Record<MaintenanceAction, string> = {
      flush_dns: "DNS 缓存已刷新",
      restart_finder: "访达（Finder）已重启",
      restart_dock: "程序坞（Dock）已重启",
    };
    return {
      action,
      ok: true,
      message: messages[action] ?? "系统维护操作已完成",
    };
  },
  open_system_pane: () => null,
  open_folder_in_finder: () => null,
  get_autostart_enabled: () => false,
  scan_google_drives: () => [],
  scan_chrome_profiles: () => [],
  get_totp_codes: () => [],
  discover_lan_proxies: () => [],
  install_app: () => new Promise((resolve) => setTimeout(() => resolve(null), 6000)),
  upgrade_app: () => new Promise((resolve) => setTimeout(() => resolve(null), 6000)),
  "plugin:dialog|open": (args) => {
    const options = (args.options ?? {}) as { directory?: boolean };
    if (options.directory) {
      return "/Users/demo/Pictures/Screenshots";
    }
    return "/Applications/DemoFix.app";
  },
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
