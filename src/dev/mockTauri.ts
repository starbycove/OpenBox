/**
 * Browser-only stand-in for the Tauri backend, so `pnpm dev` can be opened in
 * a normal browser to iterate on the UI. Loaded from main.tsx only in dev
 * builds when the page is not running inside the Tauri webview.
 */
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import catalogRaw from "../../catalog/featured.json?raw";
import {
  DEFAULT_TRAY_CLOCK_SETTINGS,
  TRAY_CLOCK_SETTINGS_CHANGED_EVENT,
  sanitizeTrayClockSettings,
} from "@/lib/trayClockFormat";
import {
  DEFAULT_TRAY_BUBBLE_SETTINGS,
  TRAY_BUBBLE_SETTINGS_CHANGED_EVENT,
  TRAY_BUBBLE_STORAGE_KEY,
  sanitizeTrayBubbleSettings,
} from "@/lib/trayBubbleConfig";
import type {
  ChromeProfileInfo,
  DiskReport,
  DiskSnapshotInfo,
  FeaturedCatalog,
  GmailFetchResult,
  GoogleAccountView,
  LanApiFileEntry,
  LanNoteItem,
  LanServerStatus,
  MacTweakKey,
  MacTweaksStatus,
  OpenBoxProfile,
  PairedMacView,
  ProxyConfig,
  QuarantinedApp,
  SaveGoogleAccountInput,
  TotpCodeView,
  TrayBubbleSettings,
  TrayClockSettings,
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

const proxyState: ProxyConfig = {
  enabled: false,
  url: "http://127.0.0.1:7897",
};

let mockAutostartEnabled = false;
let mockInstallConcurrency = 5;

const lanStatus: LanServerStatus = {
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
  paired_devices: [
    {
      id: "dev-demo-1",
      name: "Pixel 9 Pro",
      platform: "android",
      paired_at: new Date(Date.now() - 3600_000).toISOString(),
      last_seen_at: new Date().toISOString(),
      last_ip: "192.168.1.48",
      online: true,
      last_synced_at: new Date(Date.now() - 1800_000).toISOString(),
    },
  ],
};

let mockPairedMac: PairedMacView | null = null;
let mockMobileSettings = {
  auto_discovery_enabled: true,
  app_lock_enabled: false,
  privacy_shield_enabled: true,
  lock_timeout_secs: 0,
};
const mockMobileNotes: LanNoteItem[] = [
  {
    id: 1,
    time: "10:15:22",
    sender: "本机 Mac",
    text: "https://github.com/starbycove/OpenBox",
  },
];
const mockMobileFiles: LanApiFileEntry[] = [
  {
    name: "Documents",
    path: "/Documents",
    is_dir: true,
    kind: "dir",
    type_label: "目录",
    mime: null,
    size: 0,
    size_text: "—",
    modified_ms: Date.now() - 120_000,
    modified_text: "2026-12-09 10:10",
    preview: null,
  },
  {
    name: "readme.md",
    path: "/readme.md",
    is_dir: false,
    kind: "doc",
    type_label: "文档",
    mime: "text/plain; charset=utf-8",
    size: 128,
    size_text: "128 B",
    modified_ms: Date.now() - 60_000,
    modified_text: "2026-12-09 10:12",
    preview: "text",
  },
];

const DEFAULT_SCREENSHOT_DIR = "/Users/demo/Desktop";
const MOCK_TRAY_CLOCK_STORAGE_KEY = "openbox-mock-tray-clock-settings-v1";

function loadMockTrayClockSettings(): TrayClockSettings {
  try {
    const raw = localStorage.getItem(MOCK_TRAY_CLOCK_STORAGE_KEY);
    if (raw) {
      return sanitizeTrayClockSettings(JSON.parse(raw) as Partial<TrayClockSettings>);
    }
  } catch {
    // ignore storage errors and fall back to memory state
  }
  return { ...DEFAULT_TRAY_CLOCK_SETTINGS };
}

function saveMockTrayClockSettings(next: TrayClockSettings): void {
  try {
    localStorage.setItem(MOCK_TRAY_CLOCK_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors and keep memory state
  }
}

let mockTrayClockSettings: TrayClockSettings = loadMockTrayClockSettings();

function loadMockTrayBubbleSettings(): TrayBubbleSettings {
  try {
    const raw = localStorage.getItem(TRAY_BUBBLE_STORAGE_KEY);
    if (raw) {
      return sanitizeTrayBubbleSettings(
        JSON.parse(raw) as Partial<TrayBubbleSettings>
      );
    }
  } catch {
    // ignore storage errors and fall back to defaults
  }
  return { ...DEFAULT_TRAY_BUBBLE_SETTINGS };
}

function saveMockTrayBubbleSettings(next: TrayBubbleSettings): void {
  try {
    localStorage.setItem(TRAY_BUBBLE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors and keep memory state
  }
}

let mockTrayBubbleSettings: TrayBubbleSettings = loadMockTrayBubbleSettings();

const tweaksState: MacTweaksStatus = {
  natural_scroll: true,
  key_repeat: false,
  three_finger_drag: false,
  keep_awake: false,
  night_shift: false,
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

const nowIso = new Date().toISOString();

const MOCK_AVATAR_SVG =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#4f5bf0"/><stop offset="100%" stop-color="#06b6d4"/></linearGradient></defs><rect width="64" height="64" rx="32" fill="url(#g)"/><text x="32" y="39" text-anchor="middle" font-family="-apple-system,sans-serif" font-size="26" font-weight="700" fill="#ffffff">A</text></svg>'
  );

let mockGoogleAccounts: GoogleAccountView[] = [
  {
    id: "acc-work",
    email: "alex.dev@gmail.com",
    label: "主力开发账号",
    tags: ["工作", "GitHub"],
    color: "#4f5bf0",
    chrome_profile_dir: "Default",
    chrome_profile_name: "Work",
    avatar_data_url: MOCK_AVATAR_SVG,
    recovery_email: null,
    subscription_note: null,
    notes: null,
    custom_links: [],
    has_totp: true,
    has_imap_password: true,
    has_calendar_ics: false,
    drive_local_path: null,
    created_at: nowIso,
    updated_at: nowIso,
  },
  {
    id: "acc-personal",
    email: "alex.studio@gmail.com",
    label: "个人日常",
    tags: ["个人"],
    color: "#0ea5e9",
    chrome_profile_dir: "Profile 1",
    chrome_profile_name: "Personal",
    avatar_data_url: null,
    recovery_email: null,
    subscription_note: null,
    notes: null,
    custom_links: [],
    has_totp: true,
    has_imap_password: false,
    has_calendar_ics: false,
    drive_local_path: null,
    created_at: nowIso,
    updated_at: nowIso,
  },
  {
    id: "acc-ai",
    email: "alex.ai@gmail.com",
    label: "AI 实验与 Gemini",
    tags: ["AI"],
    color: "#8b5cf6",
    chrome_profile_dir: "Profile 2",
    chrome_profile_name: "AI Lab",
    avatar_data_url: null,
    recovery_email: null,
    subscription_note: null,
    notes: null,
    custom_links: [],
    has_totp: false,
    has_imap_password: false,
    has_calendar_ics: false,
    drive_local_path: null,
    created_at: nowIso,
    updated_at: nowIso,
  },
  {
    id: "acc-cloud",
    email: "ops.infra@openbox.dev",
    label: "云基础设施与运维",
    tags: ["运维"],
    color: "#10b981",
    chrome_profile_dir: "Profile 3",
    chrome_profile_name: "Cloud Ops",
    avatar_data_url: null,
    recovery_email: null,
    subscription_note: null,
    notes: null,
    custom_links: [],
    has_totp: false,
    has_imap_password: false,
    has_calendar_ics: false,
    drive_local_path: null,
    created_at: nowIso,
    updated_at: nowIso,
  },
  {
    id: "acc-backup",
    email: "alex.backup.longname@gmail.com",
    label: "备用测试号（未绑定配置）",
    tags: ["备用"],
    color: "#f59e0b",
    chrome_profile_dir: null,
    chrome_profile_name: null,
    avatar_data_url: null,
    recovery_email: null,
    subscription_note: null,
    notes: null,
    custom_links: [],
    has_totp: false,
    has_imap_password: false,
    has_calendar_ics: false,
    drive_local_path: null,
    created_at: nowIso,
    updated_at: nowIso,
  },
];

const mockChromeProfiles: ChromeProfileInfo[] = [
  {
    profile_dir: "Default",
    name: "Work",
    gaia_name: "Alex Dev",
    email: "alex.dev@gmail.com",
    avatar_data_url: null,
    is_using_default_name: false,
  },
  {
    profile_dir: "Profile 1",
    name: "Personal",
    gaia_name: "Alex Studio",
    email: "alex.studio@gmail.com",
    avatar_data_url: null,
    is_using_default_name: false,
  },
  {
    profile_dir: "Profile 2",
    name: "AI Lab",
    gaia_name: "Alex AI",
    email: "alex.ai@gmail.com",
    avatar_data_url: null,
    is_using_default_name: false,
  },
];

function buildMockTotpCodes(): TotpCodeView[] {
  const nowSec = Math.floor(Date.now() / 1000);
  const period = 30;
  const counter = Math.floor(nowSec / period);
  const remaining = period - (nowSec % period);
  return mockGoogleAccounts
    .filter((acc) => acc.has_totp)
    .map((acc, idx) => {
      const seed = (counter * 7919 + (idx + 1) * 104729) % 1_000_000;
      return {
        account_id: acc.id,
        code: String(seed).padStart(6, "0"),
        remaining_seconds: remaining === 0 ? period : remaining,
        period,
      };
    });
}

function buildMockGmailInbox(): GmailFetchResult {
  const dateIso = new Date().toISOString();
  return {
    statuses: [
      {
        account_id: "acc-work",
        email: "alex.dev@gmail.com",
        label: "主力开发账号",
        unread_count: 2,
        total_messages: 18,
        error: null,
        fetched_at: dateIso,
      },
    ],
    messages: [],
    verification_codes: [
      {
        account_id: "acc-work",
        account_email: "alex.dev@gmail.com",
        account_label: "主力开发账号",
        account_color: "#4f5bf0",
        chrome_profile_dir: "Default",
        uid: 901,
        from: "noreply@github.com",
        subject: "[GitHub] Your verification code is 849210",
        date_iso: dateIso,
        unread: true,
        snippet: "Please use verification code 849210 to finish signing in.",
        extracted_code: "849210",
      },
      {
        account_id: "acc-work",
        account_email: "alex.dev@gmail.com",
        account_label: "主力开发账号",
        account_color: "#4f5bf0",
        chrome_profile_dir: "Default",
        uid: 897,
        from: "no-reply@accounts.google.com",
        subject: "Google 验证码：537194",
        date_iso: dateIso,
        unread: true,
        snippet: "您的 Google 一次性安全验证码为 537194。",
        extracted_code: "537194",
      },
    ],
    proxy_used: proxyState.enabled && proxyState.url ? proxyState.url : "直连",
  };
}


// ---- 硬盘占用（数据参照一台 245 GB Mac mini 的真实诊断） ----
const GiB = 1024 ** 3;
const MiB = 1024 ** 2;
const DISK_HOME = "/Users/demo";
const diskBaselineAt = new Date(Date.now() - 9 * 24 * 3600 * 1000).toISOString();
const diskPreviousAt = new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString();

// 扫描记录（新到旧）；基线来自 9 天前那次扫描。
const DAY = 24 * 3600 * 1000;
const mockDiskSnapshots: DiskSnapshotInfo[] = [
  [0, 50.0, 167.2], [2, 48.7, 168.5], [5, 47.9, 169.3], [9, 45.0, 172.2], [16, 44.1, 173.0],
].map(([days, data, free]) => {
  const d = new Date(Date.now() - days * DAY - 3600 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    id: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}00`,
    scanned_at: d.toISOString(),
    user_data_bytes: Math.round(data * 1e9),
    disk_total_bytes: 245_107_195_904,
    disk_free_bytes: Math.round(free * 1e9),
    source_id: null,
  };
});
let mockDiskBaselineSource: string | null = mockDiskSnapshots[3].id;
function mockDiskBaseline(): DiskSnapshotInfo | null {
  const src = mockDiskSnapshots.find((s) => s.id === mockDiskBaselineSource);
  return src ? { ...src, id: "baseline", source_id: src.id } : null;
}

function mockDiskReport(compare: string, thresholdMb: number, snapshotId?: unknown): DiskReport {
  const cur = mockDiskSnapshots.find((x) => x.id === snapshotId) ?? mockDiskSnapshots[0];
  const h = (p: string) => `${DISK_HOME}/${p}`;
  const allChanges: DiskReport["changes"] = [
    { path: h("Library/Application Support"), old_bytes: 11 * GiB, new_bytes: 14.2 * GiB, delta_bytes: 3.2 * GiB, status: "grown", redundant: true },
    { path: h("Library/Application Support/Claude"), old_bytes: 7.4 * GiB, new_bytes: 9.9 * GiB, delta_bytes: 2.5 * GiB, status: "grown", redundant: false },
    { path: h("Library/Application Support/OpenBot"), old_bytes: 1.8 * GiB, new_bytes: 2.5 * GiB, delta_bytes: 0.7 * GiB, status: "grown", redundant: false },
    { path: h("Library/Caches/Homebrew"), old_bytes: 3.5 * GiB, new_bytes: 4.6 * GiB, delta_bytes: 1.1 * GiB, status: "grown", redundant: false },
    { path: h("Downloads"), old_bytes: 120 * MiB, new_bytes: 760 * MiB, delta_bytes: 640 * MiB, status: "grown", redundant: false },
    { path: "/Applications/Figma.app", old_bytes: 0, new_bytes: 420 * MiB, delta_bytes: 420 * MiB, status: "new", redundant: false },
    { path: h(".cache/codex-runtimes"), old_bytes: 1.2 * GiB, new_bytes: 1.05 * GiB, delta_bytes: -0.15 * GiB, status: "shrunk", redundant: false },
    { path: "/Applications/Epic Games Launcher.app", old_bytes: 410 * MiB, new_bytes: 0, delta_bytes: -410 * MiB, status: "gone", redundant: false },
  ];
  const th = thresholdMb * MiB;
  const changes = allChanges
    .filter((c) => Math.abs(c.delta_bytes) >= th)
    .map((c) => ({ ...c, old_bytes: Math.round(c.old_bytes), new_bytes: Math.round(c.new_bytes), delta_bytes: Math.round(c.delta_bytes) }));
  const isPrev = compare === "previous";
  return {
    snapshot_id: cur?.id ?? "2026-12-12_173500",
    scanned_at: cur?.scanned_at ?? new Date().toISOString(),
    disk_total_bytes: 245_107_195_904,
    disk_free_bytes: 167_200_000_000,
    volumes: [
      { name: "Macintosh HD", role: "System", used_bytes: 13_800_000_000 },
      { name: "Preboot", role: "Preboot", used_bytes: 10_000_000_000 },
      { name: "Recovery", role: "Recovery", used_bytes: 2_000_000_000 },
      { name: "VM", role: "VM", used_bytes: 2_100_000_000 },
      { name: "Macintosh HD - Data", role: "Data", used_bytes: 50_000_000_000 },
    ],
    system_bytes: 27_900_000_000,
    user_data_bytes: 50_000_000_000,
    categories: [
      { id: "app_support", label: "应用数据", description: "~/Library/Application Support：各应用的数据、模型、虚拟机镜像等", bytes: 14.2 * GiB, paths: [h("Library/Application Support")],
        children: [
          { path: h("Library/Application Support/Claude"), bytes: 9.9 * GiB },
          { path: h("Library/Application Support/OpenBot"), bytes: 2.5 * GiB },
          { path: h("Library/Application Support/orca"), bytes: 0.7 * GiB },
          { path: h("Library/Application Support/Codex"), bytes: 0.4 * GiB },
          { path: h("Library/Application Support/Google"), bytes: 0.3 * GiB },
        ] },
      { id: "applications", label: "已安装应用", description: "/Applications 里的应用本体", bytes: 11.4 * GiB, paths: ["/Applications"],
        children: [
          { path: "/Applications/ChatGPT.app", bytes: 1.5 * GiB },
          { path: "/Applications/WeChat.app", bytes: 1.4 * GiB },
          { path: "/Applications/GitHub Desktop.app", bytes: 1.1 * GiB },
          { path: "/Applications/Claude.app", bytes: 1.1 * GiB },
          { path: "/Applications/lghub.app", bytes: 0.9 * GiB },
          { path: "/Applications/Google Chrome.app", bytes: 0.8 * GiB },
        ] },
      { id: "caches", label: "缓存", description: "~/Library/Caches 与 ~/.cache，大多可以重新生成", bytes: 6.4 * GiB, paths: [h("Library/Caches"), h(".cache")],
        children: [
          { path: h("Library/Caches/Homebrew"), bytes: 4.6 * GiB },
          { path: h(".cache/codex-runtimes"), bytes: 1.05 * GiB },
          { path: h("Library/Caches/orca-updater"), bytes: 0.5 * GiB },
          { path: h("Library/Caches/Google"), bytes: 0.5 * GiB },
        ] },
      { id: "system_library", label: "系统资源库", description: "/Library：Command Line Tools、驱动、共享组件", bytes: 2.4 * GiB, paths: ["/Library"],
        children: [{ path: "/Library/Developer", bytes: 1.3 * GiB }, { path: "/Library/Application Support", bytes: 0.6 * GiB }] },
      { id: "temp", label: "系统临时文件", description: "/private/var/folders，由系统自动管理", bytes: 1.1 * GiB, paths: ["/private/var/folders"], children: [] },
      { id: "personal", label: "个人文件夹", description: "桌面、文稿、下载、影片、音乐、图片", bytes: 0.95 * GiB, paths: [h("Downloads")],
        children: [{ path: h("Downloads"), bytes: 760 * MiB }, { path: h("Documents"), bytes: 120 * MiB }, { path: h("Desktop"), bytes: 60 * MiB }] },
      { id: "homebrew", label: "Homebrew / /opt", description: "/opt 下安装的命令行工具（Homebrew 等）", bytes: 0.4 * GiB, paths: ["/opt"], children: [{ path: "/opt/homebrew", bytes: 0.4 * GiB }] },
      { id: "other_home", label: "其他个人数据", description: "隐藏目录（.npm、.cargo 等）、~/Library 其余部分、/Users/Shared", bytes: 1.3 * GiB, paths: [DISK_HOME],
        children: [{ path: h("Library/Containers"), bytes: 0.5 * GiB }, { path: h(".npm"), bytes: 0.3 * GiB }] },
    ].map((c) => ({ ...c, bytes: Math.round(c.bytes), children: c.children.map((x) => ({ ...x, bytes: Math.round(x.bytes) })) })),
    unaccounted_bytes: 11_200_000_000,
    top_entries: [
      { path: h("Library/Application Support/Claude"), bytes: Math.round(9.9 * GiB) },
      { path: h("Library/Caches/Homebrew"), bytes: Math.round(4.6 * GiB) },
      { path: h("Library/Application Support/OpenBot"), bytes: Math.round(2.5 * GiB) },
      { path: "/Applications/ChatGPT.app", bytes: Math.round(1.5 * GiB) },
      { path: "/Applications/WeChat.app", bytes: Math.round(1.4 * GiB) },
      { path: "/Library/Developer", bytes: Math.round(1.3 * GiB) },
      { path: "/Applications/GitHub Desktop.app", bytes: Math.round(1.1 * GiB) },
      { path: "/Applications/Claude.app", bytes: Math.round(1.1 * GiB) },
      { path: h(".cache/codex-runtimes"), bytes: Math.round(1.05 * GiB) },
      { path: "/Applications/lghub.app", bytes: Math.round(0.9 * GiB) },
    ],
    compare_mode: isPrev ? "previous" : "baseline",
    compare_to: { id: isPrev ? "2026-12-10_101500" : "baseline", scanned_at: isPrev ? diskPreviousAt : diskBaselineAt, mode: isPrev ? "previous" : "baseline" },
    user_data_delta_bytes: isPrev ? 1_300_000_000 : 5_000_000_000,
    threshold_mb: thresholdMb,
    changes: isPrev ? changes.slice(3) : changes,
    suggestions: [
      { id: "brew_cleanup:h", path: h("Library/Caches/Homebrew"), title: "Homebrew 下载缓存", detail: "运行 brew cleanup --prune=all，只清理旧版本和下载的安装包，已安装的工具不受影响", bytes: Math.round(4.6 * GiB), level: "safe", action: "brew_cleanup" },
      { id: "trash:orca", path: h("Library/Caches/orca-updater"), title: "orca-updater 缓存", detail: "应用缓存，退出该应用后再清理，下次打开会自动重建", bytes: Math.round(0.5 * GiB), level: "safe", action: "trash" },
      { id: "trash:google", path: h("Library/Caches/Google"), title: "Google 缓存", detail: "应用缓存，退出该应用后再清理，下次打开会自动重建", bytes: Math.round(0.5 * GiB), level: "safe", action: "trash" },
      { id: "reveal:claude", path: h("Library/Application Support/Claude"), title: "Claude（应用数据）", detail: "Claude 桌面版数据，其中 vm_bundles 是虚拟机镜像，删了下次使用会重新下载，通常建议保留", bytes: Math.round(9.9 * GiB), level: "review", action: "reveal" },
      { id: "reveal:openbot", path: h("Library/Application Support/OpenBot"), title: "OpenBot（应用数据）", detail: "应用数据，可能包含登录状态、聊天记录、模型或虚拟机镜像。请先确认用途，再在访达中处理", bytes: Math.round(2.5 * GiB), level: "review", action: "reveal" },
      { id: "trash:codex", path: h(".cache/codex-runtimes"), title: "~/.cache/codex-runtimes", detail: "运行时或模型缓存，删掉后下次使用会重新下载；不常用可以清理", bytes: Math.round(1.05 * GiB), level: "review", action: "trash" },
      { id: "reveal:chatgpt", path: "/Applications/ChatGPT.app", title: "ChatGPT（应用）", detail: "如果已经不再使用，可以卸载这个应用", bytes: Math.round(1.5 * GiB), level: "review", action: "reveal" },
    ],
    baseline: mockDiskBaseline(),
    snapshots: mockDiskSnapshots,
  };
}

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
  get_proxy_config: () => ({ ...proxyState }),
  set_proxy_config: (args) => {
    const rawUrl = typeof args.url === "string" ? args.url.trim() : proxyState.url;
    proxyState.url = rawUrl || null;
    proxyState.enabled = Boolean(args.enabled) && Boolean(proxyState.url);
    const snapshot = { ...proxyState };
    void emit("proxy-config-changed", snapshot).catch(() => {});
    return snapshot;
  },
  get_app_runtime_platform: () => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("mode") === "mobile") return "android";
    if (params.get("platform") === "windows") return "windows";
    return "macos";
  },
  get_winget_status: () => {
    const missing = new URLSearchParams(window.location.search).get("winget") === "missing";
    if (missing) {
      return {
        installed: false,
        path: null,
        version: null,
        sources_available: false,
        sources: [],
        source_error: null,
        app_installer_store_url: "ms-windows-store://pdp/?ProductId=9NBLGGH4NNS1",
        guidance:
          "本机没有可用的 winget。请安装 Microsoft App Installer（里面包含 Windows 程序包管理器）。OpenBox 只调用系统里的 winget，不会捆绑 Scoop 或 Chocolatey。",
      };
    }
    return {
      installed: true,
      path: "C:\\Users\\demo\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe",
      version: "1.10.340",
      sources_available: true,
      sources: [
        {
          name: "winget",
          id: "Microsoft.Winget.Source_8wekyb3d8bbwe",
          argument: "https://cdn.winget.microsoft.com/cache",
        },
      ],
      source_error: null,
      app_installer_store_url: "ms-windows-store://pdp/?ProductId=9NBLGGH4NNS1",
      guidance: null,
    };
  },
  open_app_installer: () => null,
  list_installed_winget: () => [
    {
      id: "Google.Chrome",
      name: "Google Chrome",
      version: "131.0.6778.86",
      available: "132.0.6834.84",
      source: "winget",
      manageable: true,
    },
    {
      id: "ARP\\Machine\\X64\\OldApp",
      name: "旧安装记录",
      version: "1.0.0",
      available: "",
      source: "",
      manageable: false,
    },
  ],
  search_winget_catalog: (args) => {
    const q = String(args.query ?? "").toLowerCase();
    const all = [
      {
        id: "Microsoft.VisualStudioCode",
        name: "Visual Studio Code",
        version: "1.96.2",
        source: "winget",
        truncated: false,
      },
      {
        id: "Git.Git",
        name: "Git",
        version: "2.47.1",
        source: "winget",
        truncated: false,
      },
      {
        id: "OpenBox.Fail",
        name: "失败示例包",
        version: "0.0.1",
        source: "winget",
        truncated: false,
      },
    ];
    return all.filter(
      (entry) =>
        !q ||
        entry.name.toLowerCase().includes(q) ||
        entry.id.toLowerCase().includes(q)
    );
  },
  create_pairing_session: () => {
    const pairId = "demoPairId123456";
    const secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    return {
      pair_id: pairId,
      host: "192.168.1.20",
      port: lanStatus.port || 8080,
      qr_payload: `openbox://pair?v=1&h=192.168.1.20&p=${lanStatus.port || 8080}&i=${pairId}&s=${secret}`,
      expires_at_ms: Date.now() + 60_000,
      ttl_seconds: 60,
    };
  },
  create_account_sync_session: (args) => {
    const deviceId = String(args.deviceId || "dev-demo-1");
    const dev = lanStatus.paired_devices.find((d) => d.id === deviceId);
    const syncId = "demoSyncId123456";
    const secret = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
    const syncCode = "482910";
    return {
      sync_id: syncId,
      device_id: deviceId,
      device_name: dev?.name || "Pixel 9 Pro",
      host: "192.168.1.20",
      port: lanStatus.port || 8080,
      sync_code: syncCode,
      qr_payload: `openbox://sync?v=1&h=192.168.1.20&p=${lanStatus.port || 8080}&d=${deviceId}&i=${syncId}&s=${secret}`,
      expires_at_ms: Date.now() + 60_000,
      ttl_seconds: 60,
    };
  },
  list_paired_devices: () => [...lanStatus.paired_devices],
  revoke_paired_device: (args) => {
    const id = String(args.deviceId || "");
    lanStatus.paired_devices = lanStatus.paired_devices.filter((d) => d.id !== id);
    const snapshot = { ...lanStatus, paired_devices: [...lanStatus.paired_devices] };
    void emit("lan-server-status-changed", snapshot).catch(() => {});
    return snapshot;
  },
  mobile_get_paired_mac: () => mockPairedMac,
  mobile_pair_with_mac: (args) => {
    const now = new Date().toISOString();
    mockPairedMac = {
      mac_fingerprint: "mac-demo-fingerprint",
      mac_name: "Demo MacBook Pro",
      host: "192.168.1.20",
      port: 8080,
      device_id: `dev-${Date.now()}`,
      device_name: String(args.deviceName || "Android 手机"),
      paired_at: now,
      last_connected_at: now,
      last_synced_at: now,
      synced_account_count: mockGoogleAccounts.length,
    };
    return mockPairedMac;
  },
  mobile_sync_accounts_by_qr: () => {
    const now = new Date().toISOString();
    if (mockPairedMac) {
      mockPairedMac = {
        ...mockPairedMac,
        last_synced_at: now,
        synced_account_count: mockGoogleAccounts.length,
      };
    }
    return {
      account_count: mockGoogleAccounts.length,
      totp_count: mockGoogleAccounts.filter((a) => a.has_totp).length,
      imap_count: mockGoogleAccounts.filter((a) => a.has_imap_password).length,
      calendar_count: mockGoogleAccounts.filter((a) => a.has_calendar_ics).length,
      synced_at: now,
      mac_name: mockPairedMac?.mac_name || "Demo MacBook Pro",
    };
  },
  mobile_sync_accounts_by_code: () => {
    const now = new Date().toISOString();
    if (mockPairedMac) {
      mockPairedMac = {
        ...mockPairedMac,
        last_synced_at: now,
        synced_account_count: mockGoogleAccounts.length,
      };
    }
    return {
      account_count: mockGoogleAccounts.length,
      totp_count: mockGoogleAccounts.filter((a) => a.has_totp).length,
      imap_count: mockGoogleAccounts.filter((a) => a.has_imap_password).length,
      calendar_count: mockGoogleAccounts.filter((a) => a.has_calendar_ics).length,
      synced_at: now,
      mac_name: mockPairedMac?.mac_name || "Demo MacBook Pro",
    };
  },
  mobile_get_sync_state: () => ({
    last_synced_at: mockPairedMac?.last_synced_at ?? null,
    synced_account_count: mockGoogleAccounts.length,
    totp_count: mockGoogleAccounts.filter((a) => a.has_totp).length,
    imap_count: mockGoogleAccounts.filter((a) => a.has_imap_password).length,
    calendar_count: mockGoogleAccounts.filter((a) => a.has_calendar_ics).length,
    mac_name: mockPairedMac?.mac_name ?? null,
    mac_fingerprint: mockPairedMac?.mac_fingerprint ?? null,
  }),
  mobile_unpair_mac: () => {
    mockPairedMac = null;
    return null;
  },
  mobile_check_mac_status: () =>
    mockPairedMac
      ? {
          paired: true,
          reachable: true,
          revoked: false,
          mac_name: mockPairedMac.mac_name,
          mac_fingerprint: mockPairedMac.mac_fingerprint,
          host: mockPairedMac.host,
          port: mockPairedMac.port,
          allow_upload: true,
          show_hidden: false,
          root_name: "Downloads",
          error: null,
          reconnected_via_mdns: false,
        }
      : {
          paired: false,
          reachable: false,
          revoked: false,
          mac_name: null,
          mac_fingerprint: null,
          host: null,
          port: null,
          allow_upload: false,
          show_hidden: false,
          root_name: null,
          error: null,
          reconnected_via_mdns: false,
        },
  mobile_discover_and_reconnect: () =>
    mockPairedMac
      ? {
          discovered_count: 1,
          matched_mac: {
            instance_name: "OpenBox-Demo",
            fingerprint: mockPairedMac.mac_fingerprint,
            mac_name: mockPairedMac.mac_name,
            host: mockPairedMac.host,
            port: mockPairedMac.port,
            protocol_version: 1,
          },
          reconnected: true,
          updated_host: mockPairedMac.host,
          updated_port: mockPairedMac.port,
          status: {
            paired: true,
            reachable: true,
            revoked: false,
            mac_name: mockPairedMac.mac_name,
            mac_fingerprint: mockPairedMac.mac_fingerprint,
            host: mockPairedMac.host,
            port: mockPairedMac.port,
            allow_upload: true,
            show_hidden: false,
            root_name: "Downloads",
            error: null,
            reconnected_via_mdns: true,
          },
        }
      : {
          discovered_count: 0,
          matched_mac: null,
          reconnected: false,
          updated_host: null,
          updated_port: null,
          status: {
            paired: false,
            reachable: false,
            revoked: false,
            mac_name: null,
            mac_fingerprint: null,
            host: null,
            port: null,
            allow_upload: false,
            show_hidden: false,
            root_name: null,
            error: "尚未配对 Mac",
            reconnected_via_mdns: false,
          },
        },
  mobile_get_settings: () => ({ ...mockMobileSettings }),
  mobile_update_settings: (args) => {
    const next = (args.settings ?? {}) as typeof mockMobileSettings;
    mockMobileSettings = {
      auto_discovery_enabled: Boolean(next.auto_discovery_enabled),
      app_lock_enabled: Boolean(next.app_lock_enabled),
      privacy_shield_enabled: Boolean(next.privacy_shield_enabled),
      lock_timeout_secs: Number(next.lock_timeout_secs || 0),
    };
    return { ...mockMobileSettings };
  },
  mobile_get_pending_share: () => null,
  mobile_clear_pending_share: () => null,
  mobile_get_biometric_capability: () => ({
    available: true,
    biometric_available: true,
    device_credential_available: true,
    status: "biometric_and_credential",
  }),
  mobile_authenticate_biometric: () => ({
    authenticated: true,
    cancelled: false,
    error: null,
  }),
  mobile_set_privacy_screen: (args) => Boolean(args.enabled),
  mobile_set_keep_screen_on: (args) => Boolean(args.enabled),
  mobile_scan_qr: () => ({
    status: "unavailable",
    content: null,
    message: "桌面预览不能打开相机",
  }),
  mobile_list_files: (args) => {
    const p = String(args.path || "/");
    return {
      ok: true,
      path: p,
      parent_path: p === "/" ? null : "/",
      allow_upload: true,
      show_hidden: false,
      entries: mockMobileFiles,
    };
  },
  mobile_fetch_file_preview: () => ({
    kind: "text",
    mime: "text/plain; charset=utf-8",
    size: 42,
    truncated: false,
    data_url: null,
    text_content: "# OpenBox Android Companion\nPreview demo",
  }),
  mobile_download_file: (args) => ({
    saved_path: `/storage/emulated/0/Download/${String(args.filename || "file")}`,
    filename: String(args.filename || "file"),
    size: 128,
  }),
  mobile_upload_file: (args) => ({
    ok: true,
    filename: String(args.filename || "upload.bin"),
    path: `/${String(args.filename || "upload.bin")}`,
    size: 1024,
  }),
  mobile_get_notes: () => [...mockMobileNotes],
  mobile_send_note: (args) => {
    const item: LanNoteItem = {
      id: mockMobileNotes.length + 1,
      time: new Date().toTimeString().slice(0, 8),
      sender: mockPairedMac?.device_name || "Android 手机",
      text: String(args.text || ""),
    };
    mockMobileNotes.unshift(item);
    return item;
  },
  get_lan_server_status: () => ({ ...lanStatus }),
  start_lan_server: (args) => {
    lanStatus.running = true;
    lanStatus.root_dir = String(args.rootDir || lanStatus.root_dir || "/Users/demo/Downloads");
    lanStatus.port = Number(args.port || lanStatus.port || 8080);
    lanStatus.show_hidden = Boolean(args.showHidden);
    lanStatus.serve_index = Boolean(args.serveIndex);
    lanStatus.allow_upload = Boolean(args.allowUpload);
    lanStatus.primary_url = `http://192.168.1.20:${lanStatus.port}`;
    lanStatus.urls = [lanStatus.primary_url, `http://127.0.0.1:${lanStatus.port}`];
    lanStatus.started_at = new Date().toLocaleString();
    const snapshot = { ...lanStatus };
    void emit("lan-server-status-changed", snapshot).catch(() => {});
    return snapshot;
  },
  stop_lan_server: () => {
    lanStatus.running = false;
    lanStatus.urls = [];
    lanStatus.primary_url = null;
    lanStatus.started_at = null;
    const snapshot = { ...lanStatus };
    void emit("lan-server-status-changed", snapshot).catch(() => {});
    return snapshot;
  },
  update_lan_server_config: (args) => {
    if (!lanStatus.running) {
      lanStatus.root_dir =
        typeof args.rootDir === "string" && args.rootDir.trim()
          ? args.rootDir.trim()
          : lanStatus.root_dir;
      lanStatus.port = Number(args.port || lanStatus.port || 8080);
    }
    lanStatus.show_hidden = Boolean(args.showHidden);
    lanStatus.serve_index = Boolean(args.serveIndex);
    lanStatus.allow_upload = Boolean(args.allowUpload);
    const snapshot = { ...lanStatus };
    void emit("lan-server-status-changed", snapshot).catch(() => {});
    return snapshot;
  },
  check_app_update: () => ({
    current_version: __APP_VERSION__,
    latest_version: __APP_VERSION__,
    has_update: false,
    release_url: "https://github.com/starbycove/OpenBox/releases",
  }),
  list_google_accounts: () => [...mockGoogleAccounts],
  save_google_account: (args) => {
    const input = args.input as SaveGoogleAccountInput;
    const now = new Date().toISOString();
    const id = input.id || `acc-${Date.now()}`;
    const existing = mockGoogleAccounts.find((a) => a.id === id);
    const saved: GoogleAccountView = {
      id,
      email: input.email.trim().toLowerCase(),
      label: input.label.trim() || input.email.split("@")[0],
      tags: input.tags ?? [],
      color: input.color || "#2563eb",
      chrome_profile_dir: input.chrome_profile_dir ?? null,
      chrome_profile_name: input.chrome_profile_name ?? null,
      avatar_data_url: input.avatar_data_url ?? null,
      recovery_email: input.recovery_email ?? null,
      subscription_note: input.subscription_note ?? null,
      notes: input.notes ?? null,
      custom_links: input.custom_links ?? [],
      has_totp: input.clear_totp
        ? false
        : Boolean(input.totp_input?.trim() || existing?.has_totp),
      has_imap_password: input.clear_imap_app_password
        ? false
        : Boolean(
            input.imap_app_password?.trim() || existing?.has_imap_password
          ),
      has_calendar_ics: input.clear_calendar_ics_url
        ? false
        : Boolean(
            input.calendar_ics_url?.trim() || existing?.has_calendar_ics
          ),
      drive_local_path: existing?.drive_local_path ?? null,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };
    if (existing) {
      mockGoogleAccounts = mockGoogleAccounts.map((a) =>
        a.id === id ? saved : a
      );
    } else {
      mockGoogleAccounts = [...mockGoogleAccounts, saved];
    }
    return saved;
  },
  delete_google_account: (args) => {
    const id = String(args.id || "");
    mockGoogleAccounts = mockGoogleAccounts.filter((a) => a.id !== id);
    return null;
  },
  reorder_google_accounts: (args) => {
    const ids = (args.orderedIds as string[]) ?? [];
    const byId = new Map(mockGoogleAccounts.map((a) => [a.id, a]));
    const reordered: GoogleAccountView[] = [];
    for (const id of ids) {
      const item = byId.get(id);
      if (item) {
        reordered.push(item);
        byId.delete(id);
      }
    }
    for (const rest of byId.values()) {
      reordered.push(rest);
    }
    mockGoogleAccounts = reordered;
    return [...mockGoogleAccounts];
  },
  sync_google_accounts_from_chrome: () => {
    const permDenied =
      (window as unknown as { __mockChromePermDenied?: boolean })
        .__mockChromePermDenied ?? true;
    if (permDenied) {
      return {
        error_code: "chrome_permission_denied",
        signing_mode: "adhoc",
        accounts: [...mockGoogleAccounts],
        profiles: [],
        message: "读取 Chrome Local State 失败: Operation not permitted (os error 1)",
      };
    }
    return {
      error_code: "ok",
      signing_mode: "adhoc",
      accounts: [...mockGoogleAccounts],
      profiles: [...mockChromeProfiles],
      message: null,
    };
  },
  sync_google_accounts_from_chrome_path: () => ({
    error_code: "ok",
    signing_mode: "adhoc",
    accounts: [...mockGoogleAccounts],
    profiles: [...mockChromeProfiles],
    message: null,
  }),
  get_chrome_picker_default_dir: () =>
    "/Users/demo/Library/Application Support/Google/Chrome",
  get_totp_codes: () => buildMockTotpCodes(),
  fetch_gmail_inbox: () =>
    new Promise((resolve) => {
      setTimeout(() => resolve(buildMockGmailInbox()), 200);
    }),
  fetch_google_calendars: () => {
    const today = new Date();
    const d0 = today.toISOString().slice(0, 10);
    const d1 = new Date(today.getTime() + 86400_000).toISOString().slice(0, 10);
    return {
      statuses: [
        {
          account_id: "acc-work",
          email: "alex.dev@gmail.com",
          label: "主力开发账号",
          event_count: 2,
          error: null,
          fetched_at: today.toISOString(),
        },
      ],
      events: [
        {
          account_id: "acc-work",
          account_email: "alex.dev@gmail.com",
          account_label: "主力开发账号",
          account_color: "#4f5bf0",
          chrome_profile_dir: "Default",
          uid: "mock-evt-1",
          title: "产品周会 · Android M2 同步评审",
          start_iso: `${d0}T10:30:00Z`,
          end_iso: `${d0}T11:15:00Z`,
          all_day: false,
          location: "Google Meet",
        },
        {
          account_id: "acc-personal",
          account_email: "alex.studio@gmail.com",
          account_label: "个人日常",
          account_color: "#0ea5e9",
          chrome_profile_dir: "Profile 1",
          uid: "mock-evt-2",
          title: "牙医复诊",
          start_iso: d1,
          end_iso: null,
          all_day: true,
          location: null,
        },
      ],
      proxy_used: proxyState.enabled && proxyState.url ? proxyState.url : "直连",
    };
  },
  get_cached_google_calendars: () => ({
    cached_at: new Date().toISOString(),
    statuses: [],
    events: [],
    proxy_used: "直连",
  }),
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
  open_system_pane: () => null,
  load_disk_report: (args) =>
    mockDiskReport(String(args.compare ?? "baseline"), Number(args.thresholdMb ?? 100), args.snapshotId),
  scan_disk_usage: async (args) => {
    const steps = ["读取 APFS 卷信息", "扫描个人目录（最久，约 1–2 分钟）", "扫描 /Applications", "扫描 /Library 与 /opt", "扫描系统临时文件"];
    for (let i = 0; i < steps.length; i++) {
      await emit("disk-scan-progress", { step: i + 1, total: steps.length, label: steps[i] });
      await new Promise((r) => setTimeout(r, 500));
    }
    return mockDiskReport(String(args.compare ?? "baseline"), Number(args.thresholdMb ?? 100));
  },
  set_disk_baseline: (args) => {
    mockDiskBaselineSource = String(args.snapshotId);
    return null;
  },
  list_disk_snapshots: () => ({ baseline: mockDiskBaseline(), snapshots: mockDiskSnapshots }),
  delete_disk_snapshot: (args) => {
    const i = mockDiskSnapshots.findIndex((s) => s.id === args.snapshotId);
    if (i >= 0) mockDiskSnapshots.splice(i, 1);
    return null;
  },
  import_disk_baseline: () => null,
  run_disk_cleanup: (args) => ({
    message: args.action === "brew_cleanup" ? "Homebrew 缓存已清理" : "已移到废纸篓（清倒废纸篓后才会释放空间）",
    freed_bytes: 500 * MiB,
  }),
  reveal_disk_path: () => null,
  open_disk_snapshot_dir: () => null,
  open_folder_in_finder: () => null,
  open_in_chrome_profile: (args) => {
    const win = window as unknown as {
      __mockOpenCalls?: Array<{ cmd: string; profileDir?: string; url: string }>;
    };
    if (!Array.isArray(win.__mockOpenCalls)) win.__mockOpenCalls = [];
    win.__mockOpenCalls.push({
      cmd: "open_in_chrome_profile",
      profileDir: String(args.profileDir ?? ""),
      url: String(args.url ?? ""),
    });
    return null;
  },
  "plugin:opener|open_url": (args) => {
    const win = window as unknown as {
      __mockOpenCalls?: Array<{ cmd: string; profileDir?: string; url: string }>;
    };
    if (!Array.isArray(win.__mockOpenCalls)) win.__mockOpenCalls = [];
    win.__mockOpenCalls.push({
      cmd: "plugin:opener|open_url",
      url: String(args.url ?? ""),
    });
    return null;
  },
  open_main_window: () => null,
  open_main_window_tab: () => null,
  hide_tray_popover: () => null,
  resize_tray_popover: () => null,
  get_tray_clock_settings: () => ({ ...mockTrayClockSettings }),
  set_tray_clock_settings: (args) => {
    const raw = (args.settings ?? {}) as Partial<TrayClockSettings>;
    const sanitized = sanitizeTrayClockSettings(raw);
    mockTrayClockSettings = sanitized;
    saveMockTrayClockSettings(sanitized);
    const snapshot = { ...sanitized };
    void emit(TRAY_CLOCK_SETTINGS_CHANGED_EVENT, snapshot).catch(() => {});
    return snapshot;
  },
  get_tray_bubble_settings: () => ({ ...mockTrayBubbleSettings }),
  set_tray_bubble_settings: (args) => {
    const raw = (args.settings ?? {}) as Partial<TrayBubbleSettings>;
    const sanitized = sanitizeTrayBubbleSettings(raw);
    mockTrayBubbleSettings = sanitized;
    saveMockTrayBubbleSettings(sanitized);
    const snapshot = { ...sanitized };
    void emit(TRAY_BUBBLE_SETTINGS_CHANGED_EVENT, snapshot).catch(() => {});
    return snapshot;
  },
  play_tray_bubble_sound: (args) => {
    const win = window as unknown as {
      __mockBubbleSoundCalls?: Array<{
        kind: string;
        preset?: string | null;
        stepIndex?: number;
        intensity?: number;
      }>;
    };
    if (!Array.isArray(win.__mockBubbleSoundCalls)) {
      win.__mockBubbleSoundCalls = [];
    }
    win.__mockBubbleSoundCalls.push({
      kind: String(args.kind ?? "pop"),
      preset: (args.preset as string | null) ?? null,
      stepIndex: typeof args.stepIndex === "number" ? args.stepIndex : 0,
      intensity: typeof args.intensity === "number" ? args.intensity : 1,
    });
    return Boolean(mockTrayBubbleSettings.bubbleSoundEnabled);
  },
  quit_app: () => null,
  get_autostart_enabled: () => mockAutostartEnabled,
  set_autostart_enabled: (args) => {
    mockAutostartEnabled = Boolean(args.enabled);
    return mockAutostartEnabled;
  },
  get_install_concurrency: () => mockInstallConcurrency,
  set_install_concurrency: (args) => {
    const raw = Number(args.value);
    mockInstallConcurrency = Number.isFinite(raw)
      ? Math.min(5, Math.max(1, Math.round(raw)))
      : 5;
    return mockInstallConcurrency;
  },
  scan_google_drives: () => [],
  scan_chrome_profiles: () => [...mockChromeProfiles],
  discover_lan_proxies: () => [],
  install_app: (args) => {
    const item = (args.item ?? {}) as { kind?: string; id?: string; name?: string };
    if (item.kind !== "winget") {
      return new Promise((resolve) => setTimeout(() => resolve(null), 6000));
    }
    const taskId = String(args.taskId ?? "");
    const appId = String(item.id ?? "");
    const fail = appId === "OpenBox.Fail";
    return new Promise((resolve, reject) => {
      const steps = [
        { stage: "start", message: `$ winget install --id ${appId} --exact --accept-package-agreements --accept-source-agreements --disable-interactivity`, progress: 8, replace_last: false },
        { stage: "download", message: "Downloading package", progress: 40, replace_last: false },
        { stage: "download", message: "Downloading package 70%", progress: 70, replace_last: true },
        { stage: "install", message: "Starting package install...", progress: 90, replace_last: false },
      ];
      steps.forEach((step, index) => {
        window.setTimeout(() => {
          void emit("install-progress", {
            task_id: taskId,
            app_id: appId,
            stage: step.stage,
            message: step.message,
            progress: step.progress,
            done: false,
            success: false,
            replace_last: step.replace_last,
          });
        }, 250 * (index + 1));
      });
      window.setTimeout(() => {
        const message = fail ? "Installer failed with exit code 1" : "Successfully installed";
        void emit("install-progress", {
          task_id: taskId,
          app_id: appId,
          stage: fail ? "error" : "done",
          message,
          progress: fail ? 90 : 100,
          done: true,
          success: !fail,
          replace_last: false,
        });
        if (fail) reject(message);
        else resolve(null);
      }, 1400);
    });
  },
  upgrade_app: () => new Promise((resolve) => setTimeout(() => resolve(null), 6000)),
  "plugin:dialog|open": (args) => {
    const options = (args.options ?? {}) as {
      directory?: boolean;
      defaultPath?: string;
      title?: string;
    };
    const isChromePicker =
      Boolean(options.defaultPath?.includes("Chrome")) ||
      Boolean(options.title?.includes("Chrome")) ||
      Boolean(options.title?.includes("Local State"));
    if (isChromePicker) {
      return options.directory
        ? "/Users/demo/Library/Application Support/Google/Chrome"
        : "/Users/demo/Library/Application Support/Google/Chrome/Local State";
    }
    if (options.directory) {
      return "/Users/demo/Pictures/Screenshots";
    }
    return "/Applications/DemoFix.app";
  },
};

export function installTauriMock(windowLabel: string = "main") {
  mockWindows(windowLabel, "main", "tray");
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
