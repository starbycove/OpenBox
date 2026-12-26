export interface EnvStatus {
  arch: string;
  macos_version: string;
  xcode_clt_installed: boolean;
  brew_installed: boolean;
  brew_path: string | null;
  brew_version: string | null;
  mirror_preset: "tsinghua" | "ustc" | "aliyun" | "official" | string;
  icloud_available: boolean;
  icloud_path: string | null;
}

export interface AppItem {
  id: string;
  name: string;
  group: string;
  description?: string | null;
  kind: "cask" | "formula" | "github" | "direct" | "system" | "winget" | string;
  brew_casks: string[];
  brew_formula?: string | null;
  github_repo?: string | null;
  website?: string | null;
  dock_apps: string[];
  icon_url?: string | null;
  winget_id?: string | null;
  winget_source?: string | null;
}

export interface WingetSourceInfo {
  name: string;
  id: string;
  argument: string;
}

export interface WingetStatus {
  installed: boolean;
  path: string | null;
  version: string | null;
  sources_available: boolean;
  sources: WingetSourceInfo[];
  source_error: string | null;
  app_installer_store_url: string;
  guidance: string | null;
}

export interface WingetPackage {
  id: string;
  name: string;
  version: string;
  source: string;
  truncated: boolean;
}

export interface WingetInstalledPackage {
  id: string;
  name: string;
  version: string;
  available: string;
  source: string;
  manageable: boolean;
}

export interface InstalledInfo {
  id: string;
  installed: boolean;
  via_brew: boolean;
  app_path: string | null;
  outdated: boolean;
  icon_data_url?: string | null;
}

export interface CatalogEntry {
  token: string;
  name: string;
  desc: string;
  homepage: string;
  version: string;
  kind: "cask" | "formula";
  app_name: string | null;
}

export interface FeaturedApp {
  id: string;
  name: string;
  region?: "cn" | "global";
  category: string;
  description: string;
  tags?: string[];
  kind: "cask" | "formula" | "github" | "direct";
  brew_casks?: string[];
  brew_formula?: string | null;
  github_repo?: string | null;
  website?: string | null;
  dock_apps?: string[];
  icon_url?: string | null;
}

export interface StarterPackGroup {
  group: string;
  apps: string[];
}

export interface FeaturedCatalog {
  version: number;
  updated_at: string;
  categories: string[];
  starter_pack?: StarterPackGroup[];
  apps: FeaturedApp[];
}

export interface GitHubReleaseInfo {
  repo: string;
  tag_name: string;
  release_name: string;
  html_url: string;
  asset_name: string | null;
  asset_url: string | null;
  asset_size: number | null;
}

export interface InstallProgressEvent {
  task_id: string;
  app_id: string;
  stage: string;
  message: string;
  progress: number | null;
  done: boolean;
  success: boolean;
  replace_last?: boolean;
}

export interface EnvLogEvent {
  line: string;
  done: boolean;
  success: boolean;
}

export interface DockBackup {
  filename: string;
  path: string;
  created_at: string;
  size_bytes: number;
}

export interface DockApplyResult {
  backup_path: string;
  added_count: number;
  missing_apps: string[];
}

export interface InitFoldersResult {
  base_dir: string;
  created: string[];
  renamed: string[];
  existed: string[];
}

export interface UpdateCheckResult {
  current_version: string;
  latest_version: string;
  has_update: boolean;
  release_url: string;
  download_url?: string | null;
  asset_name?: string | null;
  asset_size?: number | null;
  release_notes?: string | null;
}

export interface SelfUpdateProgressEvent {
  stage: string;
  message: string;
  progress: number;
  done: boolean;
  success: boolean;
}

export interface LocalAppCandidate {
  id: string;
  name: string;
  app_name: string;
  app_path: string;
  brew_cask: string | null;
  outdated?: boolean;
  icon_data_url?: string | null;
}

export interface ToastNotice {
  id: string;
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
}

export interface OpenBoxProfile {
  version: number;
  updated_at: string;
  mirror_preset: string;
  install_concurrency?: number;
  groups: string[];
  apps: AppItem[];
  dock_system_apps: string[];
}

export type TaskStatus = "queued" | "running" | "success" | "error";

export interface InstallTask {
  task_id: string;
  app: AppItem;
  action: "install" | "upgrade" | "uninstall";
  status: TaskStatus;
  progress: number;
  stage: string;
  logs: string[];
  error?: string;
  proxy_url?: string | null;
}

export type ThemeMode = "light" | "dark";

export type NavTab =
  | "starter"
  | "discover"
  | "apps"
  | "proxy"
  | "lan_server"
  | "google_accounts"
  | "dock"
  | "tweaks"
  | "tweaks_finder"
  | "tweaks_repair"
  | "disk"
  | "env"
  | "settings"
  | "queue";

export type ScreenshotFormat = "png" | "jpg" | "webp";

export interface DiskVolume {
  name: string;
  /** System / Data / Preboot / Recovery / VM / Update */
  role: string;
  used_bytes: number;
}

export interface DiskEntry {
  path: string;
  bytes: number;
}

export interface DiskCategory {
  id: string;
  label: string;
  description: string;
  bytes: number;
  paths: string[];
  children: DiskEntry[];
}

export interface DiskChange {
  path: string;
  old_bytes: number;
  new_bytes: number;
  delta_bytes: number;
  status: "grown" | "shrunk" | "new" | "gone";
  redundant: boolean;
}

export interface DiskCleanupSuggestion {
  id: string;
  path: string;
  title: string;
  detail: string;
  bytes: number;
  level: "safe" | "review";
  action: "brew_cleanup" | "trash" | "reveal";
}

export interface DiskSnapshotInfo {
  id: string;
  scanned_at: string;
  /** 「你的数据」（Data 卷占用）；拿不到时为 0。 */
  user_data_bytes: number;
  disk_total_bytes: number;
  disk_free_bytes: number;
  /** 基线来自哪次扫描；null 表示从文件导入（普通扫描记录也为 null）。 */
  source_id: string | null;
}

export interface DiskHistory {
  baseline: DiskSnapshotInfo | null;
  /** 全部扫描记录，新到旧。 */
  snapshots: DiskSnapshotInfo[];
}

export type DiskCompareMode = "baseline" | "previous";

export interface DiskReport {
  snapshot_id: string;
  scanned_at: string;
  disk_total_bytes: number;
  disk_free_bytes: number;
  volumes: DiskVolume[];
  system_bytes: number;
  user_data_bytes: number;
  categories: DiskCategory[];
  unaccounted_bytes: number;
  top_entries: DiskEntry[];
  compare_mode: DiskCompareMode;
  compare_to: { id: string; scanned_at: string; mode: DiskCompareMode } | null;
  user_data_delta_bytes: number | null;
  threshold_mb: number;
  changes: DiskChange[];
  suggestions: DiskCleanupSuggestion[];
  baseline: DiskSnapshotInfo | null;
  snapshots: DiskSnapshotInfo[];
}

export interface DiskScanProgress {
  step: number;
  total: number;
  label: string;
}

export interface DiskCleanupResult {
  message: string;
  freed_bytes: number;
}

export interface MacTweaksStatus {
  natural_scroll: boolean;
  key_repeat: boolean;
  three_finger_drag: boolean;
  keep_awake: boolean;
  night_shift: boolean;
  menubar_compact: boolean;
  show_hidden_files: boolean;
  show_all_extensions: boolean;
  finder_bars: boolean;
  no_ds_store: boolean;
  dock_autohide_fast: boolean;
  screencapture_no_shadow: boolean;
  screenshot_format: ScreenshotFormat | string;
  screenshot_location: string;
}

export type MacTweakKey =
  | "natural_scroll"
  | "key_repeat"
  | "three_finger_drag"
  | "keep_awake"
  | "night_shift"
  | "menubar_compact"
  | "show_hidden_files"
  | "show_all_extensions"
  | "finder_bars"
  | "no_ds_store"
  | "dock_autohide_fast"
  | "screencapture_no_shadow";

export interface QuarantinedApp {
  name: string;
  app_name: string;
  app_path: string;
  quarantine_info: string | null;
  icon_data_url: string | null;
}

export interface QuarantineFixResult {
  app_path: string;
  app_name: string;
  used_admin: boolean;
  message: string;
}

export interface ProxyConfig {
  enabled: boolean;
  url: string | null;
}

export interface DiscoveredProxy {
  url: string;
  host: string;
  port: number;
  protocol: string;
  source: "system" | "local" | "lan" | string;
  hint: string;
  latency_ms: number;
}

export interface ProxyTestResult {
  ok: boolean;
  latency_ms: number | null;
  error: string | null;
}

export interface LanServerLogEntry {
  id: number;
  time: string;
  client_ip: string;
  method: string;
  path: string;
  status: number;
  detail: string | null;
}

export interface LanNoteItem {
  id: number;
  time: string;
  sender: string;
  text: string;
}

export interface PairedDeviceView {
  id: string;
  name: string;
  platform: string;
  paired_at: string;
  last_seen_at: string;
  last_ip: string | null;
  online: boolean;
  last_synced_at: string | null;
}

export interface PairingSessionInfo {
  pair_id: string;
  host: string;
  port: number;
  qr_payload: string;
  expires_at_ms: number;
  ttl_seconds: number;
}

export interface AccountSyncSessionInfo {
  sync_id: string;
  device_id: string;
  device_name: string;
  host: string;
  port: number;
  sync_code: string;
  qr_payload: string;
  expires_at_ms: number;
  ttl_seconds: number;
}

export interface LanServerStatus {
  running: boolean;
  root_dir: string | null;
  port: number;
  show_hidden: boolean;
  serve_index: boolean;
  allow_upload: boolean;
  urls: string[];
  primary_url: string | null;
  started_at: string | null;
  request_count: number;
  recent_logs: LanServerLogEntry[];
  notes: LanNoteItem[];
  paired_devices: PairedDeviceView[];
  mdns_active?: boolean;
  mdns_service_name?: string | null;
}

export interface PairedMacView {
  mac_fingerprint: string;
  mac_name: string;
  host: string;
  port: number;
  device_id: string;
  device_name: string;
  paired_at: string;
  last_connected_at: string | null;
  last_synced_at: string | null;
  synced_account_count: number | null;
}

export interface MobileAccountSyncResult {
  account_count: number;
  totp_count: number;
  imap_count: number;
  calendar_count: number;
  synced_at: string;
  mac_name: string;
}

export interface MobileSyncState {
  last_synced_at: string | null;
  synced_account_count: number;
  totp_count: number;
  imap_count: number;
  calendar_count: number;
  mac_name: string | null;
  mac_fingerprint: string | null;
}

export interface MobileMacStatus {
  paired: boolean;
  reachable: boolean;
  revoked: boolean;
  mac_name: string | null;
  mac_fingerprint: string | null;
  host?: string | null;
  port?: number | null;
  allow_upload: boolean;
  show_hidden: boolean;
  root_name: string | null;
  error: string | null;
  reconnected_via_mdns?: boolean;
}

export interface MobileCompanionSettings {
  auto_discovery_enabled: boolean;
  app_lock_enabled: boolean;
  privacy_shield_enabled: boolean;
  lock_timeout_secs: number;
}

export interface MdnsDiscoveredMac {
  instance_name: string;
  fingerprint: string;
  mac_name: string;
  host: string;
  port: number;
  protocol_version: number;
}

export interface MobileMdnsReconnectResult {
  discovered_count: number;
  matched_mac: MdnsDiscoveredMac | null;
  reconnected: boolean;
  updated_host: string | null;
  updated_port: number | null;
  status: MobileMacStatus;
}

export interface MobileSharedFile {
  name: string;
  mime: string;
  size: number;
  path: string;
}

export interface MobileIncomingShare {
  id: string;
  kind: "text" | "files" | "mixed" | string;
  text: string | null;
  subject: string | null;
  files: MobileSharedFile[];
}

export interface MobileBiometricCapability {
  available: boolean;
  biometric_available: boolean;
  device_credential_available: boolean;
  status: string;
}

export interface MobileBiometricAuthResult {
  authenticated: boolean;
  cancelled: boolean;
  error: string | null;
}

export interface MobileQrScanResult {
  status: "ok" | "denied" | "cancelled" | "unavailable" | string;
  content?: string | null;
  message?: string | null;
}

export interface LanApiFileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  kind: "dir" | "img" | "vid" | "aud" | "doc" | "arc" | "code" | "file" | string;
  type_label: string;
  mime: string | null;
  size: number;
  size_text: string;
  modified_ms: number;
  modified_text: string;
  preview: "image" | "video" | "audio" | "pdf" | "text" | null;
}

export interface LanApiFilesResponse {
  ok: boolean;
  path: string;
  parent_path: string | null;
  allow_upload: boolean;
  show_hidden: boolean;
  entries: LanApiFileEntry[];
}

export interface LanApiUploadResponse {
  ok: boolean;
  filename: string;
  path: string;
  size: number;
}

export interface MobileFilePreview {
  kind: "image" | "text" | "audio" | "video" | "pdf" | "unsupported" | string;
  mime: string;
  size: number;
  truncated: boolean;
  data_url: string | null;
  text_content: string | null;
}

export interface MobileDownloadResult {
  saved_path: string;
  filename: string;
  size: number;
}

export interface MobileTransferProgressEvent {
  id: string;
  direction: "download" | "upload" | string;
  filename: string;
  transferred: number;
  total: number | null;
  done: boolean;
}

export interface GoogleQuickLink {
  id: string;
  label: string;
  url: string;
}

export interface GoogleAccountView {
  id: string;
  email: string;
  label: string;
  tags: string[];
  color: string;
  chrome_profile_dir: string | null;
  chrome_profile_name: string | null;
  avatar_data_url: string | null;
  recovery_email: string | null;
  subscription_note: string | null;
  notes: string | null;
  custom_links: GoogleQuickLink[];
  has_totp: boolean;
  has_imap_password: boolean;
  has_calendar_ics: boolean;
  drive_local_path: string | null;
  created_at: string;
  updated_at: string;
}

export interface SaveGoogleAccountInput {
  id?: string | null;
  email: string;
  label: string;
  tags: string[];
  color: string;
  chrome_profile_dir?: string | null;
  chrome_profile_name?: string | null;
  avatar_data_url?: string | null;
  recovery_email?: string | null;
  subscription_note?: string | null;
  notes?: string | null;
  custom_links: GoogleQuickLink[];
  totp_input?: string | null;
  clear_totp?: boolean;
  imap_app_password?: string | null;
  clear_imap_app_password?: boolean;
  calendar_ics_url?: string | null;
  clear_calendar_ics_url?: boolean;
}

export interface ChromeProfileInfo {
  profile_dir: string;
  name: string;
  gaia_name: string | null;
  email: string | null;
  avatar_data_url: string | null;
  is_using_default_name: boolean;
}

export type ChromeSyncErrorCode =
  | "ok"
  | "chrome_permission_denied"
  | "chrome_not_found"
  | "error";

export type AppSigningMode = "adhoc" | "signed" | "unknown";

export interface ChromeSyncResult {
  error_code: ChromeSyncErrorCode;
  signing_mode: AppSigningMode;
  accounts: GoogleAccountView[];
  profiles: ChromeProfileInfo[];
  message: string | null;
}

export interface TotpCodeView {
  account_id: string;
  code: string;
  remaining_seconds: number;
  period: number;
}

export interface MailSummary {
  account_id: string;
  account_email: string;
  account_label: string;
  account_color: string;
  chrome_profile_dir: string | null;
  uid: number;
  from: string;
  subject: string;
  date_iso: string;
  unread: boolean;
  snippet: string;
  extracted_code: string | null;
}

export interface AccountInboxStatus {
  account_id: string;
  email: string;
  label: string;
  unread_count: number;
  total_messages: number;
  error: string | null;
  fetched_at: string;
}

export interface GmailFetchResult {
  statuses: AccountInboxStatus[];
  messages: MailSummary[];
  verification_codes: MailSummary[];
  proxy_used: string;
}

export interface ImapTestResult {
  ok: boolean;
  unread_count: number;
  total_messages: number;
  proxy_used: string;
  error: string | null;
}

export interface CalendarEventItem {
  account_id: string;
  account_email: string;
  account_label: string;
  account_color: string;
  chrome_profile_dir: string | null;
  uid: string;
  title: string;
  start_iso: string;
  end_iso: string | null;
  all_day: boolean;
  location: string | null;
}

export interface CalendarAccountStatus {
  account_id: string;
  email: string;
  label: string;
  event_count: number;
  error: string | null;
  fetched_at: string;
}

export interface CalendarFetchResult {
  statuses: CalendarAccountStatus[];
  events: CalendarEventItem[];
  proxy_used: string;
}

export interface CachedCalendarResult {
  cached_at: string | null;
  statuses: CalendarAccountStatus[];
  events: CalendarEventItem[];
  proxy_used: string;
}

export interface CalendarTestResult {
  ok: boolean;
  event_count: number;
  proxy_used: string;
  error: string | null;
}

export interface LocalGoogleDrive {
  email: string;
  mount_path: string;
  my_drive_path: string;
  openbox_profile_exists: boolean;
  openbox_profile_updated_at: string | null;
}

export interface TrayTaskItem {
  task_id: string;
  app_name: string;
  action: InstallTask["action"];
  status: "queued" | "running";
  progress: number;
  stage: string;
}

export interface TrayTaskSummary {
  active_count: number;
  running_count: number;
  queued_count: number;
  average_progress: number;
  items: TrayTaskItem[];
}

export type TrayClockFormatPreset =
  | "hm"
  | "hms"
  | "md_hm"
  | "weekday_hm"
  | "md_weekday_hm"
  | "prefix_hm"
  | "h12_hm"
  | "custom";

export interface TrayClockSettings {
  show_beijing_clock: boolean;
  format_preset: TrayClockFormatPreset;
  custom_format: string;
}

export type BubbleSoundPreset = "droplet" | "marimba";

export type BubbleSoundEventKind = "pop" | "hover" | "collide" | "click";

/** A user-managed quick-launch site, shared by every Google account. */
export interface QuickSite {
  id: string;
  label: string;
  url: string;
  /** Built-in brand icon key such as "gmail"; null shows the site's favicon. */
  icon: string | null;
  /** Append ?authuser=<email> when opening for a Google account. */
  supportsAuthUser: boolean;
  /** Group id from QUICK_SITE_GROUPS; lists saved before groups existed are inferred. */
  group: string;
}

/** How the quick-site wheel opens: swept in like a clock hand, or straight out ring by ring. */
export type WheelStyle = "counterclockwise" | "burst";

export interface TrayBubbleSettings {
  bubbleStaggerMs: number;
  bubbleSoundEnabled: boolean;
  bubbleSoundPreset: BubbleSoundPreset;
  wheelStyle: WheelStyle;
  /** Icon diameter on a 600px tall wheel; the wheel scales with the card. */
  wheelIconSize: number;
  /** Shared quick-launch sites; absent or null means the built-in defaults. */
  quickSites?: QuickSite[] | null;
}
