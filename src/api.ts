import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import type {
  AppItem,
  CatalogEntry,
  DockApplyResult,
  DockBackup,
  EnvStatus,
  GitHubReleaseInfo,
  InstalledInfo,
  OpenBoxProfile,
} from "./types";

export const api = {
  getEnvStatus: () => invoke<EnvStatus>("get_env_status"),
  setBrewMirror: (preset: string) => invoke<string>("set_brew_mirror", { preset }),
  installHomebrew: (mirrorPreset: string) =>
    invoke<void>("install_homebrew", { mirrorPreset }),
  cancelHomebrewInstall: () => invoke<void>("cancel_homebrew_install"),
  getAutostartEnabled: () => invoke<boolean>("get_autostart_enabled"),
  setAutostartEnabled: (enabled: boolean) =>
    invoke<boolean>("set_autostart_enabled", { enabled }),
  getInstallConcurrency: () => invoke<number>("get_install_concurrency"),
  setInstallConcurrency: (value: number) =>
    invoke<number>("set_install_concurrency", { value }),
  checkAppUpdate: () =>
    invoke<import("./types").UpdateCheckResult>("check_app_update"),
  installAppUpdate: (downloadUrl: string) =>
    invoke<void>("install_app_update", { downloadUrl }),
  initWorkspaceFolders: (folders: string[]) =>
    invoke<import("./types").InitFoldersResult>("init_workspace_folders", {
      folders,
    }),

  getWingetStatus: () => invoke<import("./types").WingetStatus>("get_winget_status"),
  openAppInstaller: () => invoke<void>("open_app_installer"),
  searchWingetCatalog: (query: string, limit = 40) =>
    invoke<import("./types").WingetPackage[]>("search_winget_catalog", { query, limit }),
  listInstalledWinget: () =>
    invoke<import("./types").WingetInstalledPackage[]>("list_installed_winget"),

  searchBrewCatalog: (
    query: string,
    kind: string = "all",
    limit: number = 40,
    forceRefresh: boolean = false
  ) =>
    invoke<CatalogEntry[]>("search_brew_catalog", {
      query,
      kind,
      limit,
      forceRefresh,
    }),

  inspectGithubRepo: (repoInput: string) =>
    invoke<GitHubReleaseInfo>("inspect_github_repo", { repoInput }),

  fetchFeaturedCatalog: (forceRefresh: boolean = false) =>
    invoke<import("./types").FeaturedCatalog>("fetch_featured_catalog", {
      forceRefresh,
    }),

  /** `force` drops the cached `brew outdated` result for a fully fresh check. */
  scanInstalledApps: (apps: AppItem[], force = false) =>
    invoke<InstalledInfo[]>("scan_installed_apps", { apps, force }),

  installApp: (taskId: string, item: AppItem, mirrorPreset: string) =>
    invoke<void>("install_app", { taskId, item, mirrorPreset }),

  upgradeApp: (taskId: string, item: AppItem, mirrorPreset: string) =>
    invoke<void>("upgrade_app", { taskId, item, mirrorPreset }),

  uninstallApp: (taskId: string, item: AppItem) =>
    invoke<void>("uninstall_app", { taskId, item }),

  cancelInstallTask: (taskId: string) =>
    invoke<void>("cancel_install_task", { taskId }),

  openInstalledApp: (appPath: string) =>
    invoke<void>("open_installed_app", { appPath }),

  discoverLocalApps: () =>
    invoke<import("./types").LocalAppCandidate[]>("discover_local_apps"),

  listDockBackups: () => invoke<DockBackup[]>("list_dock_backups"),

  applyDockLayout: (
    groups: string[],
    apps: AppItem[],
    systemApps: string[]
  ) =>
    invoke<DockApplyResult>("apply_dock_layout", {
      groups,
      apps,
      systemApps,
    }),

  restoreDockBackup: (backupPath: string) =>
    invoke<void>("restore_dock_backup", { backupPath }),

  loadProfile: () => invoke<OpenBoxProfile>("load_profile"),
  saveProfile: (profile: OpenBoxProfile) =>
    invoke<OpenBoxProfile>("save_profile", { profile }),
  resetDefaultProfile: () => invoke<OpenBoxProfile>("reset_default_profile"),

  exportProfileDialog: async (profile: OpenBoxProfile): Promise<string | null> => {
    const path = await saveDialog({
      title: "导出 OpenBox 配置文件",
      defaultPath: "openbox-profile.json",
      filters: [{ name: "OpenBox 配置", extensions: ["json"] }],
    });
    if (!path) return null;
    await invoke<void>("export_profile_to_path", { path, profile });
    return path;
  },

  importProfileDialog: async (): Promise<OpenBoxProfile | null> => {
    const selected = await openDialog({
      title: "导入 OpenBox 配置文件",
      multiple: false,
      filters: [{ name: "OpenBox 配置", extensions: ["json"] }],
    });
    if (!selected || Array.isArray(selected)) return null;
    return invoke<OpenBoxProfile>("import_profile_from_path", { path: selected });
  },

  syncProfileIcloud: (direction: "push" | "pull", profile?: OpenBoxProfile) =>
    invoke<OpenBoxProfile>("sync_profile_icloud", {
      direction,
      profile: profile ?? null,
    }),

  getProxyConfig: () =>
    invoke<import("./types").ProxyConfig>("get_proxy_config"),
  setProxyConfig: (enabled: boolean, url: string | null) =>
    invoke<import("./types").ProxyConfig>("set_proxy_config", { enabled, url }),
  testProxy: (url: string) =>
    invoke<import("./types").ProxyTestResult>("test_proxy", { url }),
  discoverLanProxies: () =>
    invoke<import("./types").DiscoveredProxy[]>("discover_lan_proxies"),

  getLanServerStatus: () =>
    invoke<import("./types").LanServerStatus>("get_lan_server_status"),
  startLanServer: (params: {
    rootDir: string;
    port: number;
    showHidden: boolean;
    serveIndex: boolean;
    allowUpload: boolean;
  }) => invoke<import("./types").LanServerStatus>("start_lan_server", params),
  stopLanServer: () =>
    invoke<import("./types").LanServerStatus>("stop_lan_server"),
  updateLanServerConfig: (params: {
    rootDir: string | null;
    port: number;
    showHidden: boolean;
    serveIndex: boolean;
    allowUpload: boolean;
  }) =>
    invoke<import("./types").LanServerStatus>("update_lan_server_config", params),
  clearLanServerLogs: () =>
    invoke<import("./types").LanServerStatus>("clear_lan_server_logs"),
  addLanNote: (text: string) =>
    invoke<import("./types").LanServerStatus>("add_lan_note", { text }),
  clearLanNotes: () =>
    invoke<import("./types").LanServerStatus>("clear_lan_notes"),
  openFolderInFinder: (path: string) =>
    invoke<void>("open_folder_in_finder", { path }),
  createPairingSession: (host?: string | null) =>
    invoke<import("./types").PairingSessionInfo>("create_pairing_session", {
      host: host ?? null,
    }),
  createAccountSyncSession: (deviceId: string, host?: string | null) =>
    invoke<import("./types").AccountSyncSessionInfo>(
      "create_account_sync_session",
      {
        deviceId,
        host: host ?? null,
      }
    ),
  listPairedDevices: () =>
    invoke<import("./types").PairedDeviceView[]>("list_paired_devices"),
  revokePairedDevice: (deviceId: string) =>
    invoke<import("./types").LanServerStatus>("revoke_paired_device", {
      deviceId,
    }),

  getAppRuntimePlatform: () => invoke<string>("get_app_runtime_platform"),
  mobileGetPairedMac: () =>
    invoke<import("./types").PairedMacView | null>("mobile_get_paired_mac"),
  mobilePairWithMac: (qrPayload: string, deviceName?: string | null) =>
    invoke<import("./types").PairedMacView>("mobile_pair_with_mac", {
      qrPayload,
      deviceName: deviceName ?? null,
    }),
  mobileUnpairMac: () => invoke<void>("mobile_unpair_mac"),
  mobileCheckMacStatus: (allowMdns?: boolean | null) =>
    invoke<import("./types").MobileMacStatus>("mobile_check_mac_status", {
      allowMdns: allowMdns ?? null,
    }),
  mobileDiscoverAndReconnect: () =>
    invoke<import("./types").MobileMdnsReconnectResult>(
      "mobile_discover_and_reconnect"
    ),
  mobileGetSettings: () =>
    invoke<import("./types").MobileCompanionSettings>("mobile_get_settings"),
  mobileUpdateSettings: (
    settings: import("./types").MobileCompanionSettings
  ) =>
    invoke<import("./types").MobileCompanionSettings>(
      "mobile_update_settings",
      { settings }
    ),
  mobileGetPendingShare: () =>
    invoke<import("./types").MobileIncomingShare | null>(
      "mobile_get_pending_share"
    ),
  mobileClearPendingShare: () => invoke<void>("mobile_clear_pending_share"),
  mobileGetBiometricCapability: () =>
    invoke<import("./types").MobileBiometricCapability>(
      "mobile_get_biometric_capability"
    ),
  mobileAuthenticateBiometric: (
    title?: string | null,
    subtitle?: string | null
  ) =>
    invoke<import("./types").MobileBiometricAuthResult>(
      "mobile_authenticate_biometric",
      {
        title: title ?? null,
        subtitle: subtitle ?? null,
      }
    ),
  mobileSetPrivacyScreen: (enabled: boolean) =>
    invoke<boolean>("mobile_set_privacy_screen", { enabled }),
  mobileSetKeepScreenOn: (enabled: boolean) =>
    invoke<boolean>("mobile_set_keep_screen_on", { enabled }),
  mobileScanQr: () =>
    invoke<import("./types").MobileQrScanResult>("mobile_scan_qr"),
  mobileSyncAccountsByQr: (qrPayload: string) =>
    invoke<import("./types").MobileAccountSyncResult>(
      "mobile_sync_accounts_by_qr",
      { qrPayload }
    ),
  mobileSyncAccountsByCode: (syncCode: string) =>
    invoke<import("./types").MobileAccountSyncResult>(
      "mobile_sync_accounts_by_code",
      { syncCode }
    ),
  mobileGetSyncState: () =>
    invoke<import("./types").MobileSyncState>("mobile_get_sync_state"),
  mobileListFiles: (path: string = "/") =>
    invoke<import("./types").LanApiFilesResponse>("mobile_list_files", {
      path,
    }),
  mobileFetchFilePreview: (path: string, maxBytes?: number | null) =>
    invoke<import("./types").MobileFilePreview>("mobile_fetch_file_preview", {
      path,
      maxBytes: maxBytes ?? null,
    }),
  mobileDownloadFile: (path: string, filename: string) =>
    invoke<import("./types").MobileDownloadResult>("mobile_download_file", {
      path,
      filename,
    }),
  mobileUploadFile: (params: {
    dir: string;
    filename: string;
    filePath?: string | null;
    contentBase64?: string | null;
  }) =>
    invoke<import("./types").LanApiUploadResponse>("mobile_upload_file", {
      dir: params.dir,
      filename: params.filename,
      filePath: params.filePath ?? null,
      contentBase64: params.contentBase64 ?? null,
    }),
  mobileGetNotes: () =>
    invoke<import("./types").LanNoteItem[]>("mobile_get_notes"),
  mobileSendNote: (text: string) =>
    invoke<import("./types").LanNoteItem>("mobile_send_note", { text }),
  pickDirectoryDialog: async (
    defaultPath?: string,
    title: string = "选择局域网共享目录"
  ): Promise<string | null> => {
    const selected = await openDialog({
      title,
      directory: true,
      multiple: false,
      defaultPath: defaultPath || undefined,
    });
    if (!selected || Array.isArray(selected)) return null;
    return selected;
  },
  pickAppBundleDialog: async (): Promise<string | null> => {
    const selected = await openDialog({
      title: "选择需要解除隔离的应用程序 (.app)",
      directory: false,
      multiple: false,
      defaultPath: "/Applications",
      filters: [{ name: "macOS 应用程序", extensions: ["app"] }],
    });
    if (!selected || Array.isArray(selected)) return null;
    return selected;
  },

  getMacTweaks: () =>
    invoke<import("./types").MacTweaksStatus>("get_mac_tweaks"),
  setMacTweak: (key: import("./types").MacTweakKey, enabled: boolean) =>
    invoke<import("./types").MacTweaksStatus>("set_mac_tweak", {
      key,
      enabled,
    }),
  getKeepAwakeStatus: () => invoke<boolean>("get_keep_awake_status"),
  setKeepAwake: (enabled: boolean) =>
    invoke<boolean>("set_keep_awake", { enabled }),
  scanQuarantinedApps: () =>
    invoke<import("./types").QuarantinedApp[]>("scan_quarantined_apps"),
  removeAppQuarantine: (appPath: string) =>
    invoke<import("./types").QuarantineFixResult>("remove_app_quarantine", {
      appPath,
    }),
  resolveAppBundleByName: (appName: string) =>
    invoke<string | null>("resolve_app_bundle_by_name", { appName }),
  openSystemPane: (pane: string) =>
    invoke<void>("open_system_pane", { pane }),

  scanDiskUsage: (compare: import("./types").DiskCompareMode, thresholdMb: number) =>
    invoke<import("./types").DiskReport>("scan_disk_usage", { compare, thresholdMb }),
  loadDiskReport: (
    compare: import("./types").DiskCompareMode,
    thresholdMb: number,
    snapshotId: string | null = null
  ) =>
    invoke<import("./types").DiskReport | null>("load_disk_report", {
      compare,
      thresholdMb,
      snapshotId,
    }),
  setDiskBaseline: (snapshotId: string) =>
    invoke<void>("set_disk_baseline", { snapshotId }),
  pickAndImportDiskBaseline: async (): Promise<boolean> => {
    const selected = await openDialog({
      title: "导入基线快照（disk_scan.sh 生成的 .tsv）",
      multiple: false,
      filters: [{ name: "磁盘快照", extensions: ["tsv", "txt"] }],
    });
    if (!selected || Array.isArray(selected)) return false;
    await invoke<void>("import_disk_baseline", { path: selected });
    return true;
  },
  runDiskCleanup: (action: "brew_cleanup" | "trash", path: string) =>
    invoke<import("./types").DiskCleanupResult>("run_disk_cleanup", { action, path }),
  revealDiskPath: (path: string) => invoke<void>("reveal_disk_path", { path }),
  openDiskSnapshotDir: () => invoke<void>("open_disk_snapshot_dir"),
  listDiskSnapshots: () => invoke<import("./types").DiskHistory>("list_disk_snapshots"),
  deleteDiskSnapshot: (snapshotId: string) =>
    invoke<void>("delete_disk_snapshot", { snapshotId }),

  listGoogleAccounts: () =>
    invoke<import("./types").GoogleAccountView[]>("list_google_accounts"),
  syncGoogleAccountsFromChrome: () =>
    invoke<import("./types").ChromeSyncResult>(
      "sync_google_accounts_from_chrome"
    ),
  syncGoogleAccountsFromChromePath: (path: string) =>
    invoke<import("./types").ChromeSyncResult>(
      "sync_google_accounts_from_chrome_path",
      { path }
    ),
  getChromePickerDefaultDir: () =>
    invoke<string>("get_chrome_picker_default_dir"),
  pickChromeDirectoryDialog: async (
    defaultPath?: string
  ): Promise<string | null> => {
    const selected = await openDialog({
      title: "选择 Chrome 资料目录（默认位于 Google/Chrome）",
      directory: true,
      multiple: false,
      recursive: true,
      canCreateDirectories: false,
      defaultPath: defaultPath || undefined,
    });
    if (!selected || Array.isArray(selected)) return null;
    return selected;
  },
  pickChromeLocalStateFileDialog: async (
    defaultPath?: string
  ): Promise<string | null> => {
    const selected = await openDialog({
      title: "选择 Chrome 的 Local State 文件",
      directory: false,
      multiple: false,
      defaultPath: defaultPath || undefined,
    });
    if (!selected || Array.isArray(selected)) return null;
    return selected;
  },
  reorderGoogleAccounts: (orderedIds: string[]) =>
    invoke<import("./types").GoogleAccountView[]>("reorder_google_accounts", {
      orderedIds,
    }),
  saveGoogleAccount: (input: import("./types").SaveGoogleAccountInput) =>
    invoke<import("./types").GoogleAccountView>("save_google_account", { input }),
  deleteGoogleAccount: (id: string) =>
    invoke<void>("delete_google_account", { id }),
  scanChromeProfiles: () =>
    invoke<import("./types").ChromeProfileInfo[]>("scan_chrome_profiles"),
  openInChromeProfile: (profileDir: string, url: string) =>
    invoke<void>("open_in_chrome_profile", { profileDir, url }),
  getTotpCodes: () =>
    invoke<import("./types").TotpCodeView[]>("get_totp_codes"),
  testGmailImap: (params: {
    accountId?: string | null;
    email?: string | null;
    appPassword?: string | null;
  }) =>
    invoke<import("./types").ImapTestResult>("test_gmail_imap", {
      accountId: params.accountId ?? null,
      email: params.email ?? null,
      appPassword: params.appPassword ?? null,
    }),
  fetchGmailInbox: (limitPerAccount?: number) =>
    invoke<import("./types").GmailFetchResult>("fetch_gmail_inbox", {
      limitPerAccount: limitPerAccount ?? null,
    }),
  testCalendarIcs: (params: {
    accountId?: string | null;
    icsUrl?: string | null;
  }) =>
    invoke<import("./types").CalendarTestResult>("test_calendar_ics", {
      accountId: params.accountId ?? null,
      icsUrl: params.icsUrl ?? null,
    }),
  fetchGoogleCalendars: (daysAhead?: number) =>
    invoke<import("./types").CalendarFetchResult>("fetch_google_calendars", {
      daysAhead: daysAhead ?? null,
    }),
  getCachedGoogleCalendars: () =>
    invoke<import("./types").CachedCalendarResult>(
      "get_cached_google_calendars"
    ),
  scanGoogleDrives: () =>
    invoke<import("./types").LocalGoogleDrive[]>("scan_google_drives"),
  syncProfileGoogleDrive: (
    myDrivePath: string,
    direction: "push" | "pull",
    profile?: OpenBoxProfile
  ) =>
    invoke<OpenBoxProfile>("sync_profile_google_drive", {
      myDrivePath,
      direction,
      profile: profile ?? null,
    }),

  openMainWindow: () => invoke<void>("open_main_window"),
  openMainWindowTab: (tab?: import("./types").NavTab | null) =>
    invoke<void>("open_main_window_tab", { tab: tab ?? null }),
  hideTrayPopover: () => invoke<void>("hide_tray_popover"),
  resizeTrayPopover: (height: number) =>
    invoke<void>("resize_tray_popover", { height }),
  getTrayClockSettings: () =>
    invoke<import("./types").TrayClockSettings>("get_tray_clock_settings"),
  setTrayClockSettings: (settings: import("./types").TrayClockSettings) =>
    invoke<import("./types").TrayClockSettings>("set_tray_clock_settings", {
      settings,
    }),
  getTrayBubbleSettings: () =>
    invoke<import("./types").TrayBubbleSettings>("get_tray_bubble_settings"),
  setTrayBubbleSettings: (settings: import("./types").TrayBubbleSettings) =>
    invoke<import("./types").TrayBubbleSettings>("set_tray_bubble_settings", {
      settings,
    }),
  playTrayBubbleSound: (params: {
    kind: import("./types").BubbleSoundEventKind;
    preset?: import("./types").BubbleSoundPreset;
    stepIndex?: number;
    intensity?: number;
  }) =>
    invoke<boolean>("play_tray_bubble_sound", {
      kind: params.kind,
      preset: params.preset ?? null,
      stepIndex: params.stepIndex ?? 0,
      intensity: params.intensity ?? 1,
    }),
  quitApp: () => invoke<void>("quit_app"),

  openExternal: async (url: string) => {
    try {
      await openUrl(url);
    } catch {
      window.open(url, "_blank");
    }
  },
};
