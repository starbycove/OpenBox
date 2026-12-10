//! Mobile companion LAN client commands.
//!
//! Communicates with the paired Mac OpenBox LAN server over direct HTTP using
//! `reqwest` inside Rust so the Android WebView never hits CORS/CSP limits and
//! never exposes the long-term `device_token` in DOM URLs.

#![allow(dead_code)]

use crate::commands::google::storage::{
    app_support_dir, default_master_key_store, load_accounts, load_secrets,
    replace_vault_snapshot_in_dir, MasterKeyStore,
};
use crate::commands::lan_protocol::{
    compute_pair_proof, compute_sync_proof, decode_base64url, decrypt_account_sync_with_ecdh,
    decrypt_account_sync_with_secret, decrypt_pair_response, encode_base64url,
    generate_sync_ephemeral_keypair, parse_pairing_uri, parse_sync_uri, random_bytes,
    select_best_mdns_match, AccountSyncRequest, AccountSyncResponse, LanApiErrorResponse,
    LanApiFilesResponse, LanApiNotesResponse, LanApiPostNoteResponse, LanApiStatusResponse,
    LanApiUploadResponse, LanNoteItem, MdnsDiscoveredMac, PairRequest, PairResponse,
};
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine as _;
use chrono::Utc;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::fs::{self, File};
use tokio::io::AsyncWriteExt;

const PAIRED_MAC_FILE: &str = "paired_mac.json";
const MOBILE_SETTINGS_FILE: &str = "mobile_settings.json";
const DEFAULT_PREVIEW_MAX_BYTES: u64 = 16 * 1024 * 1024; // 16 MiB inline preview safety cap
const TEXT_PREVIEW_MAX_BYTES: u64 = 512 * 1024; // 512 KiB text preview cap
const MDNS_DISCOVERY_TIMEOUT_MS: u32 = 3500;

fn default_true() -> bool {
    true
}

/// Companion-local preferences persisted in `mobile_settings.json` (`0o600`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MobileCompanionSettings {
    #[serde(default = "default_true")]
    pub auto_discovery_enabled: bool,
    #[serde(default)]
    pub app_lock_enabled: bool,
    #[serde(default = "default_true")]
    pub privacy_shield_enabled: bool,
    #[serde(default)]
    pub lock_timeout_secs: u64,
}

impl Default for MobileCompanionSettings {
    fn default() -> Self {
        Self {
            auto_discovery_enabled: true,
            app_lock_enabled: false,
            privacy_shield_enabled: true,
            lock_timeout_secs: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MobileSharedFile {
    pub name: String,
    pub mime: String,
    pub size: u64,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MobileIncomingShare {
    pub id: String,
    /// `"text"` | `"files"` | `"mixed"`
    pub kind: String,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub subject: Option<String>,
    #[serde(default)]
    pub files: Vec<MobileSharedFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MobileBiometricCapability {
    pub available: bool,
    pub biometric_available: bool,
    pub device_credential_available: bool,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MobileBiometricAuthResult {
    pub authenticated: bool,
    #[serde(default)]
    pub cancelled: bool,
    #[serde(default)]
    pub error: Option<String>,
}

/// Result of the Android companion QR screen.
/// `status` is `ok`, `denied`, `cancelled`, or `unavailable`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MobileQrScanResult {
    pub status: String,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileMdnsReconnectResult {
    pub discovered_count: usize,
    pub matched_mac: Option<MdnsDiscoveredMac>,
    pub reconnected: bool,
    pub updated_host: Option<String>,
    pub updated_port: Option<u16>,
    pub status: MobileMacStatus,
}

/// Persisted on disk in the mobile app's private data directory (`0o600`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairedMacConfig {
    pub mac_fingerprint: String,
    pub mac_name: String,
    pub host: String,
    pub port: u16,
    pub device_id: String,
    pub device_name: String,
    pub device_token: String,
    pub paired_at: String,
    pub last_connected_at: Option<String>,
    #[serde(default)]
    pub last_synced_at: Option<String>,
    #[serde(default)]
    pub synced_account_count: Option<usize>,
}

/// Public view returned to the frontend (intentionally omits `device_token`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairedMacView {
    pub mac_fingerprint: String,
    pub mac_name: String,
    pub host: String,
    pub port: u16,
    pub device_id: String,
    pub device_name: String,
    pub paired_at: String,
    pub last_connected_at: Option<String>,
    pub last_synced_at: Option<String>,
    pub synced_account_count: Option<usize>,
}

impl From<&PairedMacConfig> for PairedMacView {
    fn from(cfg: &PairedMacConfig) -> Self {
        Self {
            mac_fingerprint: cfg.mac_fingerprint.clone(),
            mac_name: cfg.mac_name.clone(),
            host: cfg.host.clone(),
            port: cfg.port,
            device_id: cfg.device_id.clone(),
            device_name: cfg.device_name.clone(),
            paired_at: cfg.paired_at.clone(),
            last_connected_at: cfg.last_connected_at.clone(),
            last_synced_at: cfg.last_synced_at.clone(),
            synced_account_count: cfg.synced_account_count,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileAccountSyncResult {
    pub account_count: usize,
    pub totp_count: usize,
    pub imap_count: usize,
    pub calendar_count: usize,
    pub synced_at: String,
    pub mac_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileSyncState {
    pub last_synced_at: Option<String>,
    pub synced_account_count: usize,
    pub totp_count: usize,
    pub imap_count: usize,
    pub calendar_count: usize,
    pub mac_name: Option<String>,
    pub mac_fingerprint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileMacStatus {
    pub paired: bool,
    pub reachable: bool,
    pub revoked: bool,
    pub mac_name: Option<String>,
    pub mac_fingerprint: Option<String>,
    #[serde(default)]
    pub host: Option<String>,
    #[serde(default)]
    pub port: Option<u16>,
    pub allow_upload: bool,
    pub show_hidden: bool,
    pub root_name: Option<String>,
    pub error: Option<String>,
    #[serde(default)]
    pub reconnected_via_mdns: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileFilePreview {
    /// "image" | "text" | "audio" | "video" | "pdf" | "unsupported"
    pub kind: String,
    pub mime: String,
    pub size: u64,
    pub truncated: bool,
    pub data_url: Option<String>,
    pub text_content: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileDownloadResult {
    pub saved_path: String,
    pub filename: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobileTransferProgressEvent {
    pub id: String,
    pub direction: String,
    pub filename: String,
    pub transferred: u64,
    pub total: Option<u64>,
    pub done: bool,
}

fn paired_mac_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用私有数据目录: {e}"))?;
    Ok(dir.join(PAIRED_MAC_FILE))
}

fn mobile_settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用私有数据目录: {e}"))?;
    Ok(dir.join(MOBILE_SETTINGS_FILE))
}

pub fn load_mobile_settings_from_path(path: &Path) -> MobileCompanionSettings {
    if !path.exists() {
        return MobileCompanionSettings::default();
    }
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<MobileCompanionSettings>(&s).ok())
        .unwrap_or_default()
}

pub fn save_mobile_settings_to_path(
    path: &Path,
    settings: &MobileCompanionSettings,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建数据目录失败: {e}"))?;
    }
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    crate::fs_util::atomic_write(path, json, Some(0o600))
        .map_err(|e| format!("保存伴侣端设置失败: {e}"))
}

/// Pure Share Sheet payload normalizer (shared between Android bridge and tests).
pub fn normalize_incoming_share(mut payload: MobileIncomingShare) -> Option<MobileIncomingShare> {
    payload.text = payload
        .text
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    payload.subject = payload
        .subject
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    payload
        .files
        .retain(|f| !f.path.trim().is_empty() && !f.name.trim().is_empty());

    let has_text = payload.text.is_some();
    let has_files = !payload.files.is_empty();
    if !has_text && !has_files {
        return None;
    }

    payload.kind = match (has_files, has_text) {
        (true, true) => "mixed".to_string(),
        (true, false) => "files".to_string(),
        (false, true) => "text".to_string(),
        (false, false) => unreachable!(),
    };
    Some(payload)
}

/// Combine optional Share Sheet subject + text into a clean quick-transfer note body.
pub fn format_shared_note_text(subject: Option<&str>, text: &str) -> String {
    let trimmed_text = text.trim();
    match subject.map(str::trim).filter(|s| !s.is_empty()) {
        Some(subj) if !trimmed_text.contains(subj) => format!("{subj}\n{trimmed_text}"),
        _ => trimmed_text.to_string(),
    }
}

/// Deterministic App Lock & Privacy Shield state machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppLockState {
    pub unlocked: bool,
    pub backgrounded_at_ms: Option<i64>,
}

impl AppLockState {
    pub fn new(settings: &MobileCompanionSettings) -> Self {
        Self {
            unlocked: !settings.app_lock_enabled,
            backgrounded_at_ms: None,
        }
    }

    pub fn is_sensitive_tab(tab: &str) -> bool {
        matches!(tab, "codes" | "calendar")
    }

    pub fn on_background(&mut self, settings: &MobileCompanionSettings, now_ms: i64) {
        if settings.app_lock_enabled {
            self.backgrounded_at_ms = Some(now_ms);
            if settings.lock_timeout_secs == 0 {
                self.unlocked = false;
            }
        }
    }

    pub fn on_foreground(&mut self, settings: &MobileCompanionSettings, now_ms: i64) -> bool {
        if !settings.app_lock_enabled {
            self.unlocked = true;
            self.backgrounded_at_ms = None;
            return false;
        }
        if let Some(bg_ms) = self.backgrounded_at_ms.take() {
            let elapsed_ms = now_ms.saturating_sub(bg_ms);
            let timeout_ms = (settings.lock_timeout_secs as i64).saturating_mul(1000);
            if elapsed_ms >= timeout_ms {
                self.unlocked = false;
            }
        }
        !self.unlocked
    }

    pub fn on_authenticated(&mut self) {
        self.unlocked = true;
        self.backgrounded_at_ms = None;
    }

    pub fn on_lock_toggled(&mut self, enabled: bool) {
        self.backgrounded_at_ms = None;
        // Enabling lock keeps the current verified session unlocked until next background/re-entry;
        // disabling lock immediately unlocks.
        if !enabled {
            self.unlocked = true;
        }
    }

    pub fn should_block_view(&self, settings: &MobileCompanionSettings) -> bool {
        settings.app_lock_enabled && !self.unlocked
    }

    pub fn should_enable_flag_secure(
        &self,
        settings: &MobileCompanionSettings,
        active_tab: &str,
    ) -> bool {
        if settings.privacy_shield_enabled {
            return true;
        }
        settings.app_lock_enabled && (!self.unlocked || Self::is_sensitive_tab(active_tab))
    }
}

fn load_paired_mac_from_path(path: &Path) -> Result<Option<PairedMacConfig>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let content = std::fs::read_to_string(path).map_err(|e| format!("读取已配对 Mac 配置失败: {e}"))?;
    let cfg = serde_json::from_str::<PairedMacConfig>(&content)
        .map_err(|e| format!("解析已配对 Mac 配置失败: {e}"))?;
    Ok(Some(cfg))
}

fn save_paired_mac_to_path(path: &Path, cfg: &PairedMacConfig) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建数据目录失败: {e}"))?;
    }
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    crate::fs_util::atomic_write(path, json, Some(0o600))
        .map_err(|e| format!("保存已配对 Mac 配置失败: {e}"))
}

fn load_required_paired_mac(app: &AppHandle) -> Result<PairedMacConfig, String> {
    let path = paired_mac_path(app)?;
    load_paired_mac_from_path(&path)?.ok_or_else(|| "尚未配对 Mac，请先扫码配对".to_string())
}

fn build_lan_http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("初始化局域网 HTTP 客户端失败: {e}"))
}

fn base_url(cfg: &PairedMacConfig) -> String {
    format!("http://{}:{}", cfg.host, cfg.port)
}

fn default_mobile_device_name() -> String {
    #[cfg(target_os = "android")]
    {
        "Android 手机".to_string()
    }
    #[cfg(target_os = "ios")]
    {
        "iPhone".to_string()
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        "OpenBox 伴侣端".to_string()
    }
}

fn current_platform_name() -> &'static str {
    #[cfg(target_os = "android")]
    {
        "android"
    }
    #[cfg(target_os = "ios")]
    {
        "ios"
    }
    #[cfg(target_os = "macos")]
    {
        "macos"
    }
    #[cfg(target_os = "windows")]
    {
        "windows"
    }
    #[cfg(target_os = "linux")]
    {
        "linux"
    }
    #[cfg(not(any(
        target_os = "android",
        target_os = "ios",
        target_os = "macos",
        target_os = "windows",
        target_os = "linux"
    )))]
    {
        "unknown"
    }
}

fn parse_error_body(status: reqwest::StatusCode, body_text: &str) -> String {
    if let Ok(err) = serde_json::from_str::<LanApiErrorResponse>(body_text) {
        if !err.error.trim().is_empty() {
            if status == reqwest::StatusCode::UNAUTHORIZED {
                return format!("UNAUTHORIZED:{}", err.error);
            }
            return err.error;
        }
    }
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return "UNAUTHORIZED:设备授权已失效或已被 Mac 撤销，请重新扫码配对".to_string();
    }
    format!("Mac 服务返回错误 ({}): {}", status.as_u16(), body_text.trim())
}

/// Core pairing flow decoupled from `AppHandle` so it can be unit- and integration-tested directly.
pub async fn pair_with_mac_to_path(
    store_path: &Path,
    qr_payload: &str,
    device_name: Option<String>,
) -> Result<PairedMacConfig, String> {
    pair_with_mac_and_initial_sync(store_path, None, qr_payload, device_name).await
}

/// Pairing flow that also automatically pulls the one-time initial E2E encrypted
/// Google account snapshot when `vault_target` is provided and Mac returns an
/// initial sync grant inside the encrypted pair response.
pub async fn pair_with_mac_and_initial_sync(
    store_path: &Path,
    vault_target: Option<(&Path, &dyn MasterKeyStore)>,
    qr_payload: &str,
    device_name: Option<String>,
) -> Result<PairedMacConfig, String> {
    let uri = parse_pairing_uri(qr_payload)?;
    let chosen_name = device_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(default_mobile_device_name);
    let platform = if cfg!(target_os = "ios") {
        "ios".to_string()
    } else {
        "android".to_string()
    };

    let nonce_bytes = random_bytes::<16>()?;
    let client_nonce = encode_base64url(&nonce_bytes);
    let proof = compute_pair_proof(
        &uri.pair_secret,
        &uri.pair_id,
        &client_nonce,
        &chosen_name,
        &platform,
    );

    let req_body = PairRequest {
        pair_id: uri.pair_id.clone(),
        device_name: chosen_name.clone(),
        platform,
        client_nonce: client_nonce.clone(),
        proof,
    };

    let client = build_lan_http_client(12)?;
    let url = format!("http://{}:{}/api/v1/pair", uri.host, uri.port);
    let resp = client
        .post(&url)
        .json(&req_body)
        .send()
        .await
        .map_err(|e| format!("无法连接 Mac ({}:{}): 请确认在同一 Wi-Fi 下且服务已启动 ({e})", uri.host, uri.port))?;

    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取配对响应失败: {e}"))?;

    if !status.is_success() {
        return Err(parse_error_body(status, &text));
    }

    let pair_resp = serde_json::from_str::<PairResponse>(&text)
        .map_err(|e| format!("解析 Mac 配对响应失败: {e}"))?;
    let secret_payload =
        decrypt_pair_response(&uri.pair_secret, &uri.pair_id, &client_nonce, &pair_resp)?;

    let now = Utc::now().to_rfc3339();
    let mut config = PairedMacConfig {
        mac_fingerprint: secret_payload.mac_fingerprint,
        mac_name: secret_payload.mac_name,
        host: uri.host,
        port: uri.port,
        device_id: secret_payload.device_id,
        device_name: chosen_name,
        device_token: secret_payload.device_token,
        paired_at: now.clone(),
        last_connected_at: Some(now),
        last_synced_at: None,
        synced_account_count: None,
    };

    // Save paired config first so pairing is persisted even if initial sync encounters a transient issue.
    save_paired_mac_to_path(store_path, &config)?;

    if let (
        Some((vault_dir, key_store)),
        Some(init_sync_id),
        Some(init_sync_secret_b64),
    ) = (
        vault_target,
        secret_payload.initial_sync_id.as_deref(),
        secret_payload.initial_sync_secret.as_deref(),
    ) {
        if let Ok(secret_raw) = decode_base64url(init_sync_secret_b64) {
            if secret_raw.len() == 32 {
                let mut sync_secret = [0u8; 32];
                sync_secret.copy_from_slice(&secret_raw);
                if let Ok(sync_res) = sync_accounts_with_session_secret(
                    &config,
                    vault_dir,
                    key_store,
                    init_sync_id,
                    &sync_secret,
                    None,
                )
                .await
                {
                    config.last_synced_at = Some(sync_res.synced_at);
                    config.synced_account_count = Some(sync_res.account_count);
                    let _ = save_paired_mac_to_path(store_path, &config);
                }
            }
        }
    }

    Ok(config)
}

fn summarize_snapshot_counts(
    snapshot: &crate::commands::lan_protocol::AccountSyncSnapshot,
) -> MobileAccountSyncResult {
    let mut totp_count = 0usize;
    let mut imap_count = 0usize;
    let mut calendar_count = 0usize;
    for acc in &snapshot.accounts {
        if let Some(sec) = snapshot.secrets.get(&acc.id) {
            if sec.totp_secret.is_some() {
                totp_count += 1;
            }
            if sec.imap_app_password.is_some() {
                imap_count += 1;
            }
            if sec.calendar_ics_url.is_some() {
                calendar_count += 1;
            }
        }
    }
    MobileAccountSyncResult {
        account_count: snapshot.accounts.len(),
        totp_count,
        imap_count,
        calendar_count,
        synced_at: snapshot.synced_at.clone(),
        mac_name: snapshot.mac_name.clone(),
    }
}

/// Pull an E2E encrypted Google accounts snapshot from Mac using a `session_secret`
/// (either the one-time initial pairing grant or a scanned `openbox://sync?...` QR),
/// decrypt it with the session key, and re-encrypt it at rest using `key_store`.
pub async fn sync_accounts_with_session_secret(
    cfg: &PairedMacConfig,
    vault_dir: &Path,
    key_store: &dyn MasterKeyStore,
    sync_id: &str,
    sync_secret: &[u8; 32],
    host_override: Option<(&str, u16)>,
) -> Result<MobileAccountSyncResult, String> {
    let nonce_bytes = random_bytes::<16>()?;
    let client_nonce = encode_base64url(&nonce_bytes);
    let proof = compute_sync_proof(sync_secret, sync_id, &cfg.device_id, &client_nonce);

    let req_body = AccountSyncRequest {
        mode: "session_secret".to_string(),
        client_nonce: client_nonce.clone(),
        sync_id: Some(sync_id.to_string()),
        proof: Some(proof),
        sync_code: None,
        client_ephemeral_pub: None,
    };

    let (host, port) = host_override.unwrap_or((cfg.host.as_str(), cfg.port));
    let client = build_lan_http_client(15)?;
    let url = format!("http://{host}:{port}/api/v1/sync/accounts");
    let resp = client
        .post(&url)
        .bearer_auth(&cfg.device_token)
        .json(&req_body)
        .send()
        .await
        .map_err(|e| format!("无法连接 Mac ({host}:{port}) 同步账号: {e}"))?;

    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取账号同步响应失败: {e}"))?;
    if !status.is_success() {
        return Err(parse_error_body(status, &text));
    }

    let sync_resp = serde_json::from_str::<AccountSyncResponse>(&text)
        .map_err(|e| format!("解析 Mac 账号同步响应失败: {e}"))?;
    let snapshot =
        decrypt_account_sync_with_secret(sync_secret, &cfg.device_id, &client_nonce, &sync_resp)?;

    replace_vault_snapshot_in_dir(vault_dir, key_store, &snapshot.accounts, &snapshot.secrets)?;
    Ok(summarize_snapshot_counts(&snapshot))
}

/// Pull an E2E encrypted Google accounts snapshot from Mac using a Mac-displayed
/// 6-digit confirmation code + ephemeral X25519 ECDH, then re-encrypt at rest with `key_store`.
pub async fn sync_accounts_with_confirm_code(
    cfg: &PairedMacConfig,
    vault_dir: &Path,
    key_store: &dyn MasterKeyStore,
    sync_code: &str,
) -> Result<MobileAccountSyncResult, String> {
    let cleaned_code: String = sync_code.chars().filter(|c| c.is_ascii_digit()).collect();
    if cleaned_code.len() != 6 {
        return Err("请输入 Mac 上显示的 6 位数字同步确认码".to_string());
    }

    let nonce_bytes = random_bytes::<16>()?;
    let client_nonce = encode_base64url(&nonce_bytes);
    let ephemeral = generate_sync_ephemeral_keypair()?;

    let req_body = AccountSyncRequest {
        mode: "confirm_code".to_string(),
        client_nonce: client_nonce.clone(),
        sync_id: None,
        proof: None,
        sync_code: Some(cleaned_code.clone()),
        client_ephemeral_pub: Some(ephemeral.public_b64.clone()),
    };

    let client = build_lan_http_client(15)?;
    let url = format!("{}/api/v1/sync/accounts", base_url(cfg));
    let resp = client
        .post(&url)
        .bearer_auth(&cfg.device_token)
        .json(&req_body)
        .send()
        .await
        .map_err(|e| format!("无法连接 Mac ({}:{}) 同步账号: {e}", cfg.host, cfg.port))?;

    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取账号同步响应失败: {e}"))?;
    if !status.is_success() {
        return Err(parse_error_body(status, &text));
    }

    let sync_resp = serde_json::from_str::<AccountSyncResponse>(&text)
        .map_err(|e| format!("解析 Mac 账号同步响应失败: {e}"))?;
    let snapshot = decrypt_account_sync_with_ecdh(
        ephemeral,
        &cleaned_code,
        &cfg.device_id,
        &client_nonce,
        &sync_resp,
    )?;

    replace_vault_snapshot_in_dir(vault_dir, key_store, &snapshot.accounts, &snapshot.secrets)?;
    Ok(summarize_snapshot_counts(&snapshot))
}

pub async fn list_files_with_config(
    cfg: &PairedMacConfig,
    path: &str,
) -> Result<LanApiFilesResponse, String> {
    let client = build_lan_http_client(15)?;
    let mut url = reqwest::Url::parse(&format!("{}/api/v1/files", base_url(cfg)))
        .map_err(|e| format!("无效的服务地址: {e}"))?;
    let clean_path = if path.trim().is_empty() { "/" } else { path.trim() };
    url.query_pairs_mut().append_pair("path", clean_path);

    let resp = client
        .get(url)
        .bearer_auth(&cfg.device_token)
        .send()
        .await
        .map_err(|e| format!("连接 Mac 获取文件列表失败: {e}"))?;

    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取目录响应失败: {e}"))?;
    if !status.is_success() {
        return Err(parse_error_body(status, &text));
    }
    serde_json::from_str::<LanApiFilesResponse>(&text)
        .map_err(|e| format!("解析文件列表 JSON 失败: {e}"))
}

pub async fn get_notes_with_config(cfg: &PairedMacConfig) -> Result<Vec<LanNoteItem>, String> {
    let client = build_lan_http_client(12)?;
    let url = format!("{}/api/v1/notes", base_url(cfg));
    let resp = client
        .get(&url)
        .bearer_auth(&cfg.device_token)
        .send()
        .await
        .map_err(|e| format!("获取快传文本失败: {e}"))?;

    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取快传文本失败: {e}"))?;
    if !status.is_success() {
        return Err(parse_error_body(status, &text));
    }
    let parsed = serde_json::from_str::<LanApiNotesResponse>(&text)
        .map_err(|e| format!("解析快传文本 JSON 失败: {e}"))?;
    Ok(parsed.notes)
}

pub async fn send_note_with_config(
    cfg: &PairedMacConfig,
    text_body: &str,
) -> Result<LanNoteItem, String> {
    let trimmed = text_body.trim();
    if trimmed.is_empty() {
        return Err("发送内容不能为空".to_string());
    }
    let client = build_lan_http_client(12)?;
    let url = format!("{}/api/v1/notes", base_url(cfg));
    let resp = client
        .post(&url)
        .bearer_auth(&cfg.device_token)
        .json(&serde_json::json!({
            "text": trimmed,
            "sender": cfg.device_name,
        }))
        .send()
        .await
        .map_err(|e| format!("发送快传文本失败: {e}"))?;

    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取发送响应失败: {e}"))?;
    if !status.is_success() {
        return Err(parse_error_body(status, &text));
    }
    let parsed = serde_json::from_str::<LanApiPostNoteResponse>(&text)
        .map_err(|e| format!("解析发送结果失败: {e}"))?;
    Ok(parsed.note)
}

pub async fn upload_bytes_with_config(
    cfg: &PairedMacConfig,
    dir: &str,
    filename: &str,
    bytes: Vec<u8>,
) -> Result<LanApiUploadResponse, String> {
    let client = build_lan_http_client(300)?;
    let mut url = reqwest::Url::parse(&format!("{}/api/v1/upload", base_url(cfg)))
        .map_err(|e| format!("无效上传地址: {e}"))?;
    let clean_dir = if dir.trim().is_empty() { "/" } else { dir.trim() };
    url.query_pairs_mut()
        .append_pair("dir", clean_dir)
        .append_pair("name", filename.trim());

    let content_len = bytes.len() as u64;
    let resp = client
        .post(url)
        .bearer_auth(&cfg.device_token)
        .header(reqwest::header::CONTENT_LENGTH, content_len)
        .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
        .body(bytes)
        .send()
        .await
        .map_err(|e| format!("上传文件失败: {e}"))?;

    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取上传响应失败: {e}"))?;
    if !status.is_success() {
        return Err(parse_error_body(status, &text));
    }
    serde_json::from_str::<LanApiUploadResponse>(&text)
        .map_err(|e| format!("解析上传响应失败: {e}"))
}

#[tauri::command]
pub fn get_app_runtime_platform() -> String {
    current_platform_name().to_string()
}

#[tauri::command]
pub async fn mobile_get_paired_mac(app: AppHandle) -> Result<Option<PairedMacView>, String> {
    let path = paired_mac_path(&app)?;
    let cfg = load_paired_mac_from_path(&path)?;
    Ok(cfg.as_ref().map(PairedMacView::from))
}

#[tauri::command]
pub async fn mobile_pair_with_mac(
    app: AppHandle,
    qr_payload: String,
    device_name: Option<String>,
) -> Result<PairedMacView, String> {
    let path = paired_mac_path(&app)?;
    let vault_dir = app_support_dir();
    let key_store = default_master_key_store().ok();
    let cfg = match key_store.as_deref() {
        Some(store) => {
            pair_with_mac_and_initial_sync(&path, Some((&vault_dir, store)), &qr_payload, device_name)
                .await?
        }
        None => pair_with_mac_and_initial_sync(&path, None, &qr_payload, device_name).await?,
    };
    Ok(PairedMacView::from(&cfg))
}

#[tauri::command]
pub async fn mobile_sync_accounts_by_qr(
    app: AppHandle,
    qr_payload: String,
) -> Result<MobileAccountSyncResult, String> {
    let path = paired_mac_path(&app)?;
    let mut cfg = load_required_paired_mac(&app)?;
    let uri = parse_sync_uri(&qr_payload)?;
    if uri.device_id != cfg.device_id {
        return Err(
            "该同步二维码不是为本机生成的，请在 Mac「已配对设备」中选择当前设备后重新发起同步"
                .to_string(),
        );
    }

    let key_store = default_master_key_store()?;
    let vault_dir = app_support_dir();
    let res = sync_accounts_with_session_secret(
        &cfg,
        &vault_dir,
        key_store.as_ref(),
        &uri.sync_id,
        &uri.sync_secret,
        Some((uri.host.as_str(), uri.port)),
    )
    .await?;

    cfg.host = uri.host;
    cfg.port = uri.port;
    cfg.mac_name = res.mac_name.clone();
    cfg.last_connected_at = Some(Utc::now().to_rfc3339());
    cfg.last_synced_at = Some(res.synced_at.clone());
    cfg.synced_account_count = Some(res.account_count);
    let _ = save_paired_mac_to_path(&path, &cfg);
    Ok(res)
}

#[tauri::command]
pub async fn mobile_sync_accounts_by_code(
    app: AppHandle,
    sync_code: String,
) -> Result<MobileAccountSyncResult, String> {
    let path = paired_mac_path(&app)?;
    let mut cfg = load_required_paired_mac(&app)?;
    let key_store = default_master_key_store()?;
    let vault_dir = app_support_dir();
    let res =
        sync_accounts_with_confirm_code(&cfg, &vault_dir, key_store.as_ref(), &sync_code).await?;

    cfg.mac_name = res.mac_name.clone();
    cfg.last_connected_at = Some(Utc::now().to_rfc3339());
    cfg.last_synced_at = Some(res.synced_at.clone());
    cfg.synced_account_count = Some(res.account_count);
    let _ = save_paired_mac_to_path(&path, &cfg);
    Ok(res)
}

#[tauri::command]
pub async fn mobile_get_sync_state(app: AppHandle) -> Result<MobileSyncState, String> {
    let path = paired_mac_path(&app)?;
    let cfg = load_paired_mac_from_path(&path)?;
    let accounts = load_accounts().unwrap_or_default();
    let secrets = if accounts.is_empty() {
        std::collections::HashMap::new()
    } else {
        load_secrets().unwrap_or_default()
    };

    let mut totp_count = 0usize;
    let mut imap_count = 0usize;
    let mut calendar_count = 0usize;
    for acc in &accounts {
        if let Some(sec) = secrets.get(&acc.id) {
            if sec.totp_secret.is_some() {
                totp_count += 1;
            }
            if sec.imap_app_password.is_some() {
                imap_count += 1;
            }
            if sec.calendar_ics_url.is_some() {
                calendar_count += 1;
            }
        }
    }

    Ok(MobileSyncState {
        last_synced_at: cfg.as_ref().and_then(|c| c.last_synced_at.clone()),
        synced_account_count: accounts.len(),
        totp_count,
        imap_count,
        calendar_count,
        mac_name: cfg.as_ref().map(|c| c.mac_name.clone()),
        mac_fingerprint: cfg.as_ref().map(|c| c.mac_fingerprint.clone()),
    })
}

#[tauri::command]
pub async fn mobile_unpair_mac(app: AppHandle) -> Result<(), String> {
    let path = paired_mac_path(&app)?;
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| format!("解除配对失败: {e}"))?;
    }
    Ok(())
}

async fn probe_mac_status_endpoint(
    cfg: &PairedMacConfig,
    host: &str,
    port: u16,
    timeout_secs: u64,
) -> Result<MobileMacStatus, String> {
    let client = build_lan_http_client(timeout_secs)?;
    let url = format!("http://{host}:{port}/api/v1/status");
    match client.get(&url).bearer_auth(&cfg.device_token).send().await {
        Ok(resp) => {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if status == reqwest::StatusCode::UNAUTHORIZED {
                return Ok(MobileMacStatus {
                    paired: true,
                    reachable: true,
                    revoked: true,
                    mac_name: Some(cfg.mac_name.clone()),
                    mac_fingerprint: Some(cfg.mac_fingerprint.clone()),
                    host: Some(host.to_string()),
                    port: Some(port),
                    allow_upload: false,
                    show_hidden: false,
                    root_name: None,
                    error: Some("设备授权已被 Mac 撤销，请重新扫码配对".to_string()),
                    reconnected_via_mdns: false,
                });
            }
            if !status.is_success() {
                return Ok(MobileMacStatus {
                    paired: true,
                    reachable: false,
                    revoked: false,
                    mac_name: Some(cfg.mac_name.clone()),
                    mac_fingerprint: Some(cfg.mac_fingerprint.clone()),
                    host: Some(host.to_string()),
                    port: Some(port),
                    allow_upload: false,
                    show_hidden: false,
                    root_name: None,
                    error: Some(parse_error_body(status, &text)),
                    reconnected_via_mdns: false,
                });
            }
            match serde_json::from_str::<LanApiStatusResponse>(&text) {
                Ok(info) => Ok(MobileMacStatus {
                    paired: true,
                    reachable: true,
                    revoked: false,
                    mac_name: Some(info.mac_name),
                    mac_fingerprint: Some(info.mac_fingerprint),
                    host: Some(host.to_string()),
                    port: Some(port),
                    allow_upload: info.allow_upload,
                    show_hidden: info.show_hidden,
                    root_name: Some(info.root_name),
                    error: None,
                    reconnected_via_mdns: false,
                }),
                Err(e) => Ok(MobileMacStatus {
                    paired: true,
                    reachable: false,
                    revoked: false,
                    mac_name: Some(cfg.mac_name.clone()),
                    mac_fingerprint: Some(cfg.mac_fingerprint.clone()),
                    host: Some(host.to_string()),
                    port: Some(port),
                    allow_upload: false,
                    show_hidden: false,
                    root_name: None,
                    error: Some(format!("解析 Mac 状态失败: {e}")),
                    reconnected_via_mdns: false,
                }),
            }
        }
        Err(e) => Ok(MobileMacStatus {
            paired: true,
            reachable: false,
            revoked: false,
            mac_name: Some(cfg.mac_name.clone()),
            mac_fingerprint: Some(cfg.mac_fingerprint.clone()),
            host: Some(host.to_string()),
            port: Some(port),
            allow_upload: false,
            show_hidden: false,
            root_name: None,
            error: Some(format!("无法连接 Mac ({host}:{port}): {e}")),
            reconnected_via_mdns: false,
        }),
    }
}

/// Match mDNS candidates against `cfg.mac_fingerprint`, probe the discovered LAN IP/port
/// with `device_token`, verify the server's `mac_fingerprint` matches, and persist the
/// refreshed IP/port on success.
pub async fn attempt_mdns_silent_reconnect_with_candidates(
    store_path: &Path,
    cfg: &mut PairedMacConfig,
    candidates: &[MdnsDiscoveredMac],
) -> Option<(MdnsDiscoveredMac, MobileMacStatus)> {
    let matched = select_best_mdns_match(candidates, &cfg.mac_fingerprint)?.clone();
    let mut probed = probe_mac_status_endpoint(cfg, &matched.host, matched.port, 4)
        .await
        .ok()?;

    if probed.revoked {
        return Some((matched, probed));
    }
    if !probed.reachable {
        return None;
    }
    // Security check: confirm the responding Mac actually owns our paired fingerprint
    if probed.mac_fingerprint.as_deref() != Some(cfg.mac_fingerprint.as_str()) {
        return None;
    }

    cfg.host = matched.host.clone();
    cfg.port = matched.port;
    if let Some(ref name) = probed.mac_name {
        cfg.mac_name = name.clone();
    }
    cfg.last_connected_at = Some(Utc::now().to_rfc3339());
    let _ = save_paired_mac_to_path(store_path, cfg);

    probed.reconnected_via_mdns = true;
    Some((matched, probed))
}

async fn discover_mdns_mac_candidates(
    app: &AppHandle,
    target_fingerprint: Option<String>,
) -> Vec<MdnsDiscoveredMac> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_openbox_android::OpenboxAndroidExt;
        let app_clone = app.clone();
        let services = tokio::task::spawn_blocking(move || {
            app_clone
                .openbox_android()
                .discover_mac_services(MDNS_DISCOVERY_TIMEOUT_MS, target_fingerprint.as_deref())
        })
        .await
        .ok()
        .and_then(|r| r.ok())
        .unwrap_or_default();

        services
            .into_iter()
            .map(|s| MdnsDiscoveredMac {
                instance_name: s.instance_name,
                fingerprint: s.fingerprint,
                mac_name: s.mac_name,
                host: s.host,
                port: s.port,
                protocol_version: s.protocol_version,
            })
            .collect()
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, target_fingerprint);
        Vec::new()
    }
}

#[tauri::command]
pub async fn mobile_check_mac_status(
    app: AppHandle,
    allow_mdns: Option<bool>,
) -> Result<MobileMacStatus, String> {
    let path = paired_mac_path(&app)?;
    let Some(mut cfg) = load_paired_mac_from_path(&path)? else {
        return Ok(MobileMacStatus {
            paired: false,
            reachable: false,
            revoked: false,
            mac_name: None,
            mac_fingerprint: None,
            host: None,
            port: None,
            allow_upload: false,
            show_hidden: false,
            root_name: None,
            error: None,
            reconnected_via_mdns: false,
        });
    };

    let settings = mobile_settings_path(&app)
        .map(|p| load_mobile_settings_from_path(&p))
        .unwrap_or_default();
    let should_try_mdns = allow_mdns.unwrap_or(settings.auto_discovery_enabled);
    let initial_timeout = if should_try_mdns { 3 } else { 6 };

    let initial = probe_mac_status_endpoint(&cfg, &cfg.host, cfg.port, initial_timeout).await?;
    if initial.reachable && !initial.revoked {
        if let Some(ref name) = initial.mac_name {
            cfg.mac_name = name.clone();
        }
        cfg.last_connected_at = Some(Utc::now().to_rfc3339());
        let _ = save_paired_mac_to_path(&path, &cfg);
        return Ok(initial);
    }
    if initial.revoked || !should_try_mdns {
        return Ok(initial);
    }

    // Current saved IP is unreachable and auto-discovery is enabled: query mDNS `_openbox._tcp.local.`
    let candidates =
        discover_mdns_mac_candidates(&app, Some(cfg.mac_fingerprint.clone())).await;
    if let Some((_, reconnected)) =
        attempt_mdns_silent_reconnect_with_candidates(&path, &mut cfg, &candidates).await
    {
        return Ok(reconnected);
    }

    Ok(initial)
}

#[tauri::command]
pub async fn mobile_discover_and_reconnect(
    app: AppHandle,
) -> Result<MobileMdnsReconnectResult, String> {
    let path = paired_mac_path(&app)?;
    let Some(mut cfg) = load_paired_mac_from_path(&path)? else {
        return Ok(MobileMdnsReconnectResult {
            discovered_count: 0,
            matched_mac: None,
            reconnected: false,
            updated_host: None,
            updated_port: None,
            status: MobileMacStatus {
                paired: false,
                reachable: false,
                revoked: false,
                mac_name: None,
                mac_fingerprint: None,
                host: None,
                port: None,
                allow_upload: false,
                show_hidden: false,
                root_name: None,
                error: Some("尚未配对 Mac".to_string()),
                reconnected_via_mdns: false,
            },
        });
    };

    let candidates =
        discover_mdns_mac_candidates(&app, Some(cfg.mac_fingerprint.clone())).await;
    let discovered_count = candidates.len();

    if let Some((matched, status)) =
        attempt_mdns_silent_reconnect_with_candidates(&path, &mut cfg, &candidates).await
    {
        let reconnected = status.reachable && !status.revoked;
        return Ok(MobileMdnsReconnectResult {
            discovered_count,
            updated_host: reconnected.then(|| matched.host.clone()),
            updated_port: reconnected.then_some(matched.port),
            matched_mac: Some(matched),
            reconnected,
            status,
        });
    }

    // Fallback to direct probe of saved host:port
    let direct = probe_mac_status_endpoint(&cfg, &cfg.host, cfg.port, 4).await?;
    let direct_ok = direct.reachable && !direct.revoked;
    if direct_ok {
        cfg.last_connected_at = Some(Utc::now().to_rfc3339());
        let _ = save_paired_mac_to_path(&path, &cfg);
    }
    Ok(MobileMdnsReconnectResult {
        discovered_count,
        matched_mac: None,
        reconnected: direct_ok,
        updated_host: direct_ok.then(|| cfg.host.clone()),
        updated_port: direct_ok.then_some(cfg.port),
        status: direct,
    })
}

#[tauri::command]
pub async fn mobile_get_settings(app: AppHandle) -> Result<MobileCompanionSettings, String> {
    let path = mobile_settings_path(&app)?;
    Ok(load_mobile_settings_from_path(&path))
}

#[tauri::command]
pub async fn mobile_update_settings(
    app: AppHandle,
    settings: MobileCompanionSettings,
) -> Result<MobileCompanionSettings, String> {
    let path = mobile_settings_path(&app)?;
    save_mobile_settings_to_path(&path, &settings)?;
    Ok(settings)
}

#[tauri::command]
pub async fn mobile_get_pending_share(
    app: AppHandle,
) -> Result<Option<MobileIncomingShare>, String> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_openbox_android::OpenboxAndroidExt;
        let app_clone = app.clone();
        let res = tokio::task::spawn_blocking(move || app_clone.openbox_android().get_pending_share())
            .await
            .map_err(|e| format!("后台读取分享任务异常: {e}"))??;
        Ok(res.and_then(|p| {
            normalize_incoming_share(MobileIncomingShare {
                id: p.id,
                kind: p.kind,
                text: p.text,
                subject: p.subject,
                files: p
                    .files
                    .into_iter()
                    .map(|f| MobileSharedFile {
                        name: f.name,
                        mime: f.mime,
                        size: f.size,
                        path: f.path,
                    })
                    .collect(),
            })
        }))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(None)
    }
}

#[tauri::command]
pub async fn mobile_clear_pending_share(app: AppHandle) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_openbox_android::OpenboxAndroidExt;
        let app_clone = app.clone();
        tokio::task::spawn_blocking(move || app_clone.openbox_android().clear_pending_share())
            .await
            .map_err(|e| format!("后台清理分享任务异常: {e}"))??;
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
    }
    Ok(())
}

#[tauri::command]
pub async fn mobile_get_biometric_capability(
    app: AppHandle,
) -> Result<MobileBiometricCapability, String> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_openbox_android::OpenboxAndroidExt;
        let app_clone = app.clone();
        let cap = tokio::task::spawn_blocking(move || {
            app_clone.openbox_android().get_biometric_capability()
        })
        .await
        .map_err(|e| format!("后台查询生物识别异常: {e}"))??;
        Ok(MobileBiometricCapability {
            available: cap.available,
            biometric_available: cap.biometric_available,
            device_credential_available: cap.device_credential_available,
            status: cap.status,
        })
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(MobileBiometricCapability {
            available: false,
            biometric_available: false,
            device_credential_available: false,
            status: "unsupported_platform".to_string(),
        })
    }
}

#[tauri::command]
pub async fn mobile_authenticate_biometric(
    app: AppHandle,
    title: Option<String>,
    subtitle: Option<String>,
) -> Result<MobileBiometricAuthResult, String> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_openbox_android::OpenboxAndroidExt;
        let app_clone = app.clone();
        let res = tokio::task::spawn_blocking(move || {
            app_clone
                .openbox_android()
                .authenticate_biometric(title.as_deref(), subtitle.as_deref(), None)
        })
        .await
        .map_err(|e| format!("后台生物识别认证异常: {e}"))??;
        Ok(MobileBiometricAuthResult {
            authenticated: res.authenticated,
            cancelled: res.cancelled,
            error: res.error,
        })
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, title, subtitle);
        Ok(MobileBiometricAuthResult {
            authenticated: true,
            cancelled: false,
            error: None,
        })
    }
}

#[tauri::command]
pub async fn mobile_set_privacy_screen(app: AppHandle, enabled: bool) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_openbox_android::OpenboxAndroidExt;
        let app_clone = app.clone();
        tokio::task::spawn_blocking(move || app_clone.openbox_android().set_privacy_screen(enabled))
            .await
            .map_err(|e| format!("后台切换防窥状态异常: {e}"))?
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(enabled)
    }
}

fn parse_mobile_qr_scan(value: &serde_json::Value) -> MobileQrScanResult {
    let status = value
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("unavailable")
        .to_string();
    let content = value
        .get("content")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let message = value
        .get("message")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    MobileQrScanResult {
        status,
        content,
        message,
    }
}

#[tauri::command]
pub async fn mobile_scan_qr(app: AppHandle) -> Result<MobileQrScanResult, String> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_openbox_android::OpenboxAndroidExt;
        let app_clone = app.clone();
        let value = tokio::task::spawn_blocking(move || app_clone.openbox_android().scan_qr())
            .await
            .map_err(|e| format!("后台扫码任务异常: {e}"))??;
        return Ok(parse_mobile_qr_scan(&value));
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(MobileQrScanResult {
            status: "unavailable".to_string(),
            content: None,
            message: Some("扫码仅在安卓伴侣端可用".to_string()),
        })
    }
}

#[tauri::command]
pub async fn mobile_set_keep_screen_on(app: AppHandle, enabled: bool) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_openbox_android::OpenboxAndroidExt;
        let app_clone = app.clone();
        tokio::task::spawn_blocking(move || app_clone.openbox_android().set_keep_screen_on(enabled))
            .await
            .map_err(|e| format!("后台切换屏幕常亮异常: {e}"))?
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(enabled)
    }
}

#[tauri::command]
pub async fn mobile_list_files(
    app: AppHandle,
    path: String,
) -> Result<LanApiFilesResponse, String> {
    let cfg = load_required_paired_mac(&app)?;
    list_files_with_config(&cfg, &path).await
}

fn classify_preview_mime(mime: &str) -> &'static str {
    let lower = mime.split(';').next().unwrap_or(mime).trim().to_ascii_lowercase();
    if lower.starts_with("image/") {
        "image"
    } else if lower.starts_with("video/") {
        "video"
    } else if lower.starts_with("audio/") {
        "audio"
    } else if lower == "application/pdf" {
        "pdf"
    } else if lower.starts_with("text/")
        || matches!(
            lower.as_str(),
            "application/json" | "application/javascript" | "application/xml"
        )
    {
        "text"
    } else {
        "unsupported"
    }
}

#[tauri::command]
pub async fn mobile_fetch_file_preview(
    app: AppHandle,
    path: String,
    max_bytes: Option<u64>,
) -> Result<MobileFilePreview, String> {
    let cfg = load_required_paired_mac(&app)?;
    let client = build_lan_http_client(45)?;
    let mut url = reqwest::Url::parse(&format!("{}/api/v1/download", base_url(&cfg)))
        .map_err(|e| format!("无效下载地址: {e}"))?;
    url.query_pairs_mut().append_pair("path", path.trim());

    let resp = client
        .get(url)
        .bearer_auth(&cfg.device_token)
        .send()
        .await
        .map_err(|e| format!("获取文件预览失败: {e}"))?;

    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(parse_error_body(status, &text));
    }

    let mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let kind = classify_preview_mime(&mime);
    let content_len = resp.content_length().unwrap_or(0);

    if kind == "unsupported" {
        return Ok(MobileFilePreview {
            kind: "unsupported".to_string(),
            mime,
            size: content_len,
            truncated: false,
            data_url: None,
            text_content: None,
        });
    }

    let cap = match kind {
        "text" => max_bytes.unwrap_or(TEXT_PREVIEW_MAX_BYTES).min(TEXT_PREVIEW_MAX_BYTES),
        _ => max_bytes.unwrap_or(DEFAULT_PREVIEW_MAX_BYTES).min(32 * 1024 * 1024),
    };

    if kind != "text" && content_len > cap {
        return Err(format!(
            "文件体积较大（{:.1} MB），超过在线预览上限，请点击「保存到本机」流式下载查看",
            content_len as f64 / (1024.0 * 1024.0)
        ));
    }

    let mut stream = resp.bytes_stream();
    let mut buf = Vec::new();
    let mut truncated = false;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("读取预览数据流失败: {e}"))?;
        let remaining = (cap as usize).saturating_sub(buf.len());
        if chunk.len() > remaining {
            if kind == "text" {
                buf.extend_from_slice(&chunk[..remaining]);
                truncated = true;
                break;
            } else {
                return Err("文件体积超过在线预览上限，请点击「保存到本机」流式下载".to_string());
            }
        }
        buf.extend_from_slice(&chunk);
    }

    let actual_size = if content_len > 0 {
        content_len
    } else {
        buf.len() as u64
    };

    if kind == "text" {
        let text = String::from_utf8_lossy(&buf).to_string();
        return Ok(MobileFilePreview {
            kind: "text".to_string(),
            mime,
            size: actual_size,
            truncated,
            data_url: None,
            text_content: Some(text),
        });
    }

    let clean_mime = mime.split(';').next().unwrap_or(&mime).trim();
    let b64 = BASE64_STD.encode(&buf);
    Ok(MobileFilePreview {
        kind: kind.to_string(),
        mime: clean_mime.to_string(),
        size: actual_size,
        truncated: false,
        data_url: Some(format!("data:{clean_mime};base64,{b64}")),
        text_content: None,
    })
}

fn choose_download_target_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(dir) = app.path().download_dir() {
        if std::fs::create_dir_all(&dir).is_ok() {
            return Ok(dir);
        }
    }
    let fallback = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取下载目录: {e}"))?
        .join("downloads");
    std::fs::create_dir_all(&fallback).map_err(|e| format!("创建下载目录失败: {e}"))?;
    Ok(fallback)
}

fn sanitize_filename(name: &str) -> String {
    let cleaned: String = name
        .trim()
        .chars()
        .map(|c| match c {
            '/' | '\\' | '\0' => '_',
            _ => c,
        })
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        format!("openbox-download-{}", Utc::now().timestamp())
    } else {
        cleaned
    }
}

fn unique_target_path(dir: &Path, filename: &str) -> PathBuf {
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let p = Path::new(filename);
    let stem = p
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| filename.to_string());
    let ext = p
        .extension()
        .map(|s| format!(".{}", s.to_string_lossy()))
        .unwrap_or_default();
    for i in 1..1000 {
        let alt = dir.join(format!("{stem} ({i}){ext}"));
        if !alt.exists() {
            return alt;
        }
    }
    dir.join(format!("{stem}-{}{ext}", Utc::now().timestamp()))
}

#[tauri::command]
pub async fn mobile_download_file(
    app: AppHandle,
    path: String,
    filename: String,
) -> Result<MobileDownloadResult, String> {
    let cfg = load_required_paired_mac(&app)?;
    let client = build_lan_http_client(3600)?;
    let mut url = reqwest::Url::parse(&format!("{}/api/v1/download", base_url(&cfg)))
        .map_err(|e| format!("无效下载地址: {e}"))?;
    url.query_pairs_mut()
        .append_pair("path", path.trim())
        .append_pair("download", "1");

    let resp = client
        .get(url)
        .bearer_auth(&cfg.device_token)
        .send()
        .await
        .map_err(|e| format!("请求下载失败: {e}"))?;

    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(parse_error_body(status, &text));
    }

    let total = resp.content_length();
    let target_dir = choose_download_target_dir(&app)?;
    let safe_name = sanitize_filename(&filename);
    let final_path = unique_target_path(&target_dir, &safe_name);
    let final_name = final_path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or(safe_name);

    let mut file = File::create(&final_path)
        .await
        .map_err(|e| format!("创建本地文件失败: {e}"))?;

    let transfer_id = uuid::Uuid::new_v4().to_string();
    let mut transferred: u64 = 0;
    let mut last_emit: u64 = 0;
    let mut stream = resp.bytes_stream();

    while let Some(chunk) = stream.next().await {
        let chunk = match chunk {
            Ok(c) => c,
            Err(e) => {
                let _ = fs::remove_file(&final_path).await;
                return Err(format!("下载流中断: {e}"));
            }
        };
        if let Err(e) = file.write_all(&chunk).await {
            let _ = fs::remove_file(&final_path).await;
            return Err(format!("写入本地文件失败: {e}"));
        }
        transferred += chunk.len() as u64;
        if transferred.saturating_sub(last_emit) >= 128 * 1024 {
            last_emit = transferred;
            let _ = app.emit(
                "mobile-transfer-progress",
                MobileTransferProgressEvent {
                    id: transfer_id.clone(),
                    direction: "download".to_string(),
                    filename: final_name.clone(),
                    transferred,
                    total,
                    done: false,
                },
            );
        }
    }

    file.flush()
        .await
        .map_err(|e| format!("刷新文件缓存失败: {e}"))?;

    let _ = app.emit(
        "mobile-transfer-progress",
        MobileTransferProgressEvent {
            id: transfer_id,
            direction: "download".to_string(),
            filename: final_name.clone(),
            transferred,
            total: total.or(Some(transferred)),
            done: true,
        },
    );

    Ok(MobileDownloadResult {
        saved_path: final_path.to_string_lossy().to_string(),
        filename: final_name,
        size: transferred,
    })
}

#[tauri::command]
pub async fn mobile_upload_file(
    app: AppHandle,
    dir: String,
    filename: String,
    file_path: Option<String>,
    content_base64: Option<String>,
) -> Result<LanApiUploadResponse, String> {
    let cfg = load_required_paired_mac(&app)?;
    let safe_name = sanitize_filename(&filename);

    if let Some(b64) = content_base64 {
        let bytes = BASE64_STD
            .decode(b64.trim())
            .map_err(|_| "上传文件内容编码无效".to_string())?;
        return upload_bytes_with_config(&cfg, &dir, &safe_name, bytes).await;
    }

    if let Some(local_path) = file_path {
        let meta = fs::metadata(&local_path)
            .await
            .map_err(|e| format!("无法读取本地文件信息: {e}"))?;
        let file_len = meta.len();
        let file = File::open(&local_path)
            .await
            .map_err(|e| format!("打开本地文件失败: {e}"))?;

        let client = build_lan_http_client(3600)?;
        let mut url = reqwest::Url::parse(&format!("{}/api/v1/upload", base_url(&cfg)))
            .map_err(|e| format!("无效上传地址: {e}"))?;
        let clean_dir = if dir.trim().is_empty() { "/" } else { dir.trim() };
        url.query_pairs_mut()
            .append_pair("dir", clean_dir)
            .append_pair("name", &safe_name);

        let transfer_id = uuid::Uuid::new_v4().to_string();
        let stream = tokio_util_file_stream(
            file,
            app.clone(),
            transfer_id.clone(),
            safe_name.clone(),
            file_len,
        );
        let resp = client
            .post(url)
            .bearer_auth(&cfg.device_token)
            .header(reqwest::header::CONTENT_LENGTH, file_len)
            .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
            .body(reqwest::Body::wrap_stream(stream))
            .send()
            .await
            .map_err(|e| format!("流式上传文件失败: {e}"))?;

        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| format!("读取上传响应失败: {e}"))?;
        if !status.is_success() {
            return Err(parse_error_body(status, &text));
        }
        let parsed = serde_json::from_str::<LanApiUploadResponse>(&text)
            .map_err(|e| format!("解析上传响应失败: {e}"))?;
        let _ = app.emit(
            "mobile-transfer-progress",
            MobileTransferProgressEvent {
                id: transfer_id,
                direction: "upload".to_string(),
                filename: safe_name,
                transferred: file_len,
                total: Some(file_len),
                done: true,
            },
        );
        return Ok(parsed);
    }

    Err("缺少上传文件内容或本地路径".to_string())
}

/// Minimal async file chunk stream emitting real-time upload progress events.
fn tokio_util_file_stream(
    file: File,
    app: AppHandle,
    transfer_id: String,
    filename: String,
    total: u64,
) -> impl futures_util::Stream<Item = Result<Vec<u8>, std::io::Error>> {
    use tokio::io::AsyncReadExt;
    futures_util::stream::unfold(
        (file, 0u64, 0u64, app, transfer_id, filename, total),
        |(mut f, mut sent, mut last_emit, app, id, name, total)| async move {
            let mut buf = vec![0u8; 64 * 1024];
            match f.read(&mut buf).await {
                Ok(0) => None,
                Ok(n) => {
                    buf.truncate(n);
                    sent = sent.saturating_add(n as u64);
                    if sent == total || sent.saturating_sub(last_emit) >= 64 * 1024 {
                        last_emit = sent;
                        let _ = app.emit(
                            "mobile-transfer-progress",
                            MobileTransferProgressEvent {
                                id: id.clone(),
                                direction: "upload".to_string(),
                                filename: name.clone(),
                                transferred: sent,
                                total: Some(total),
                                done: false,
                            },
                        );
                    }
                    Some((Ok(buf), (f, sent, last_emit, app, id, name, total)))
                }
                Err(e) => Some((Err(e), (f, sent, last_emit, app, id, name, total))),
            }
        },
    )
}

#[tauri::command]
pub async fn mobile_get_notes(app: AppHandle) -> Result<Vec<LanNoteItem>, String> {
    let cfg = load_required_paired_mac(&app)?;
    get_notes_with_config(&cfg).await
}

#[tauri::command]
pub async fn mobile_send_note(app: AppHandle, text: String) -> Result<LanNoteItem, String> {
    let cfg = load_required_paired_mac(&app)?;
    send_note_with_config(&cfg, &text).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn qr_scan_result_keeps_denial_and_drops_blank_content() {
        let denied = parse_mobile_qr_scan(&serde_json::json!({
            "status": "denied",
            "message": "  未授予相机权限  "
        }));
        assert_eq!(denied.status, "denied");
        assert_eq!(denied.content, None);
        assert_eq!(denied.message.as_deref(), Some("未授予相机权限"));

        let blank = parse_mobile_qr_scan(&serde_json::json!({
            "status": "ok",
            "content": "   "
        }));
        assert_eq!(blank.status, "ok");
        assert_eq!(blank.content, None);

        let missing = parse_mobile_qr_scan(&serde_json::json!({}));
        assert_eq!(missing.status, "unavailable");
        assert_eq!(missing.content, None);
        assert_eq!(missing.message, None);
    }

    #[test]
    fn sanitize_and_mime_classification() {
        assert_eq!(sanitize_filename("../foo/bar.png"), ".._foo_bar.png");
        assert!(sanitize_filename("").starts_with("openbox-download-"));
        assert_eq!(classify_preview_mime("image/jpeg"), "image");
        assert_eq!(classify_preview_mime("text/plain; charset=utf-8"), "text");
        assert_eq!(classify_preview_mime("application/json; charset=utf-8"), "text");
        assert_eq!(classify_preview_mime("application/pdf"), "pdf");
        assert_eq!(classify_preview_mime("video/mp4"), "video");
        assert_eq!(classify_preview_mime("audio/mpeg"), "audio");
        assert_eq!(classify_preview_mime("application/octet-stream"), "unsupported");
    }

    #[test]
    fn paired_mac_config_persists_with_restricted_mode() {
        let tmp = std::env::temp_dir().join(format!("openbox-mobile-cfg-{}", uuid::Uuid::new_v4()));
        let path = tmp.join(PAIRED_MAC_FILE);
        assert!(load_paired_mac_from_path(&path).unwrap().is_none());

        let cfg = PairedMacConfig {
            mac_fingerprint: "fp-123".to_string(),
            mac_name: "Test Mac".to_string(),
            host: "192.168.1.50".to_string(),
            port: 8080,
            device_id: "dev-1".to_string(),
            device_name: "Pixel".to_string(),
            device_token: "secret-token".to_string(),
            paired_at: "2026-12-09T10:00:00Z".to_string(),
            last_connected_at: None,
            last_synced_at: None,
            synced_account_count: None,
        };
        save_paired_mac_to_path(&path, &cfg).unwrap();
        let loaded = load_paired_mac_from_path(&path).unwrap().unwrap();
        assert_eq!(loaded.mac_fingerprint, "fp-123");
        assert_eq!(loaded.device_token, "secret-token");

        let view = PairedMacView::from(&loaded);
        assert_eq!(view.mac_name, "Test Mac");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn mobile_settings_roundtrip_and_share_payload_normalization() {
        let tmp = std::env::temp_dir().join(format!("openbox-m3-settings-{}", uuid::Uuid::new_v4()));
        let settings_path = tmp.join(MOBILE_SETTINGS_FILE);

        let def = load_mobile_settings_from_path(&settings_path);
        assert!(def.auto_discovery_enabled);
        assert!(!def.app_lock_enabled);
        assert!(def.privacy_shield_enabled);

        let updated = MobileCompanionSettings {
            auto_discovery_enabled: false,
            app_lock_enabled: true,
            privacy_shield_enabled: true,
            lock_timeout_secs: 30,
        };
        save_mobile_settings_to_path(&settings_path, &updated).unwrap();
        assert_eq!(load_mobile_settings_from_path(&settings_path), updated);

        // Share Sheet payload normalization & note formatting
        assert!(normalize_incoming_share(MobileIncomingShare {
            id: "empty".to_string(),
            kind: "text".to_string(),
            text: Some("   ".to_string()),
            subject: None,
            files: vec![],
        })
        .is_none());

        let normalized_mixed = normalize_incoming_share(MobileIncomingShare {
            id: "mix".to_string(),
            kind: "files".to_string(),
            text: Some("  https://openbox.app  ".to_string()),
            subject: Some("OpenBox Repo".to_string()),
            files: vec![
                MobileSharedFile {
                    name: "img.png".to_string(),
                    mime: "image/png".to_string(),
                    size: 4096,
                    path: "/cache/img.png".to_string(),
                },
                MobileSharedFile {
                    name: "".to_string(),
                    mime: "image/png".to_string(),
                    size: 0,
                    path: "".to_string(),
                },
            ],
        })
        .unwrap();
        assert_eq!(normalized_mixed.kind, "mixed");
        assert_eq!(normalized_mixed.files.len(), 1);
        assert_eq!(
            format_shared_note_text(
                normalized_mixed.subject.as_deref(),
                normalized_mixed.text.as_deref().unwrap()
            ),
            "OpenBox Repo\nhttps://openbox.app"
        );
        assert_eq!(
            format_shared_note_text(Some("https://openbox.app"), "https://openbox.app"),
            "https://openbox.app"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn app_lock_state_machine_and_privacy_flag_rules() {
        let mut settings = MobileCompanionSettings {
            auto_discovery_enabled: true,
            app_lock_enabled: true,
            privacy_shield_enabled: false,
            lock_timeout_secs: 0,
        };

        // Cold launch with lock enabled starts locked
        let mut state = AppLockState::new(&settings);
        assert!(state.should_block_view(&settings));
        assert!(state.should_enable_flag_secure(&settings, "transfer"));

        // Unlocking clears lock block; FLAG_SECURE stays active on sensitive tabs
        state.on_authenticated();
        assert!(!state.should_block_view(&settings));
        assert!(!state.should_enable_flag_secure(&settings, "transfer"));
        assert!(state.should_enable_flag_secure(&settings, "codes"));
        assert!(state.should_enable_flag_secure(&settings, "calendar"));

        // Immediate re-lock when backgrounded with timeout=0
        state.on_background(&settings, 10_000);
        assert!(state.on_foreground(&settings, 10_500));
        assert!(state.should_block_view(&settings));

        // Configurable grace period (30s)
        settings.lock_timeout_secs = 30;
        state.on_authenticated();
        state.on_background(&settings, 20_000);
        assert!(!state.on_foreground(&settings, 35_000)); // 15s < 30s -> stays unlocked
        state.on_background(&settings, 40_000);
        assert!(state.on_foreground(&settings, 75_000)); // 35s >= 30s -> re-locked

        // Global privacy shield enforces FLAG_SECURE on every tab
        settings.privacy_shield_enabled = true;
        state.on_authenticated();
        assert!(state.should_enable_flag_secure(&settings, "transfer"));
        assert!(state.should_enable_flag_secure(&settings, "device"));

        // Turning off app lock immediately unlocks
        settings.app_lock_enabled = false;
        state.on_lock_toggled(false);
        assert!(!state.should_block_view(&settings));
    }

    #[tokio::test]
    async fn mdns_silent_reconnect_updates_host_and_rejects_mismatched_fingerprint() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let new_port = listener.local_addr().unwrap().port();

        let server = tokio::spawn(async move {
            // Serve two probes: first matching fingerprint, second mismatched fingerprint
            for fp in ["mac-fp-expected", "mac-fp-spoofed"] {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 2048];
                let _ = sock.read(&mut buf).await;
                let body = serde_json::json!({
                    "ok": true,
                    "mac_fingerprint": fp,
                    "mac_name": "Star's New IP Mac",
                    "allow_upload": true,
                    "show_hidden": false,
                    "root_name": "Downloads",
                    "device_id": "dev-1",
                    "device_name": "Pixel 9",
                    "server_version": "0.0.16"
                })
                .to_string();
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });

        let tmp = std::env::temp_dir().join(format!("openbox-mdns-reconn-{}", uuid::Uuid::new_v4()));
        let store_path = tmp.join(PAIRED_MAC_FILE);
        let mut cfg = PairedMacConfig {
            mac_fingerprint: "mac-fp-expected".to_string(),
            mac_name: "Old Mac Name".to_string(),
            host: "192.168.1.250".to_string(), // stale router IP
            port: 8080,
            device_id: "dev-1".to_string(),
            device_name: "Pixel 9".to_string(),
            device_token: "long-term-token".to_string(),
            paired_at: "2026-12-09T10:00:00Z".to_string(),
            last_connected_at: None,
            last_synced_at: None,
            synced_account_count: None,
        };
        save_paired_mac_to_path(&store_path, &cfg).unwrap();

        let candidates = vec![
            MdnsDiscoveredMac {
                instance_name: "OtherMac".to_string(),
                fingerprint: "mac-other".to_string(),
                mac_name: "Other".to_string(),
                host: "127.0.0.1".to_string(),
                port: new_port,
                protocol_version: 1,
            },
            MdnsDiscoveredMac {
                instance_name: "OpenBox-Star".to_string(),
                fingerprint: "mac-fp-expected".to_string(),
                mac_name: "Star's New IP Mac".to_string(),
                host: "127.0.0.1".to_string(),
                port: new_port,
                protocol_version: 1,
            },
        ];

        let (matched, status) =
            attempt_mdns_silent_reconnect_with_candidates(&store_path, &mut cfg, &candidates)
                .await
                .expect("should silently reconnect via mDNS candidate");
        assert_eq!(matched.port, new_port);
        assert!(status.reachable);
        assert!(status.reconnected_via_mdns);
        assert_eq!(cfg.host, "127.0.0.1");
        assert_eq!(cfg.port, new_port);
        assert_eq!(cfg.mac_name, "Star's New IP Mac");

        let reloaded = load_paired_mac_from_path(&store_path).unwrap().unwrap();
        assert_eq!(reloaded.host, "127.0.0.1");
        assert_eq!(reloaded.port, new_port);

        // Second probe returns a spoofed fingerprint in HTTP /status -> must reject update
        cfg.host = "10.0.0.99".to_string();
        let rejected =
            attempt_mdns_silent_reconnect_with_candidates(&store_path, &mut cfg, &candidates).await;
        assert!(rejected.is_none());
        assert_eq!(cfg.host, "10.0.0.99");

        let _ = server.await;
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
