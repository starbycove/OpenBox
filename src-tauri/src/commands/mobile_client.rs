//! Mobile companion LAN client commands.
//!
//! Communicates with the paired Mac OpenBox LAN server over direct HTTP using
//! `reqwest` inside Rust so the Android WebView never hits CORS/CSP limits and
//! never exposes the long-term `device_token` in DOM URLs.

#![cfg_attr(target_os = "macos", allow(dead_code))]

use crate::commands::google::storage::{
    app_support_dir, default_master_key_store, load_accounts, load_secrets,
    replace_vault_snapshot_in_dir, MasterKeyStore,
};
use crate::commands::lan_protocol::{
    compute_pair_proof, compute_sync_proof, decode_base64url, decrypt_account_sync_with_ecdh,
    decrypt_account_sync_with_secret, decrypt_pair_response, encode_base64url,
    generate_sync_ephemeral_keypair, parse_pairing_uri, parse_sync_uri, random_bytes,
    AccountSyncRequest, AccountSyncResponse, LanApiErrorResponse, LanApiFilesResponse,
    LanApiNotesResponse, LanApiPostNoteResponse, LanApiStatusResponse, LanApiUploadResponse,
    LanNoteItem, PairRequest, PairResponse,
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
const DEFAULT_PREVIEW_MAX_BYTES: u64 = 16 * 1024 * 1024; // 16 MiB inline preview safety cap
const TEXT_PREVIEW_MAX_BYTES: u64 = 512 * 1024; // 512 KiB text preview cap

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
    pub allow_upload: bool,
    pub show_hidden: bool,
    pub root_name: Option<String>,
    pub error: Option<String>,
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

#[tauri::command]
pub async fn mobile_check_mac_status(app: AppHandle) -> Result<MobileMacStatus, String> {
    let path = paired_mac_path(&app)?;
    let Some(mut cfg) = load_paired_mac_from_path(&path)? else {
        return Ok(MobileMacStatus {
            paired: false,
            reachable: false,
            revoked: false,
            mac_name: None,
            mac_fingerprint: None,
            allow_upload: false,
            show_hidden: false,
            root_name: None,
            error: None,
        });
    };

    let client = build_lan_http_client(6)?;
    let url = format!("{}/api/v1/status", base_url(&cfg));
    match client.get(&url).bearer_auth(&cfg.device_token).send().await {
        Ok(resp) => {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if status == reqwest::StatusCode::UNAUTHORIZED {
                return Ok(MobileMacStatus {
                    paired: true,
                    reachable: true,
                    revoked: true,
                    mac_name: Some(cfg.mac_name),
                    mac_fingerprint: Some(cfg.mac_fingerprint),
                    allow_upload: false,
                    show_hidden: false,
                    root_name: None,
                    error: Some("设备授权已被 Mac 撤销，请重新扫码配对".to_string()),
                });
            }
            if !status.is_success() {
                return Ok(MobileMacStatus {
                    paired: true,
                    reachable: false,
                    revoked: false,
                    mac_name: Some(cfg.mac_name),
                    mac_fingerprint: Some(cfg.mac_fingerprint),
                    allow_upload: false,
                    show_hidden: false,
                    root_name: None,
                    error: Some(parse_error_body(status, &text)),
                });
            }
            match serde_json::from_str::<LanApiStatusResponse>(&text) {
                Ok(info) => {
                    cfg.mac_name = info.mac_name.clone();
                    cfg.last_connected_at = Some(Utc::now().to_rfc3339());
                    let _ = save_paired_mac_to_path(&path, &cfg);
                    Ok(MobileMacStatus {
                        paired: true,
                        reachable: true,
                        revoked: false,
                        mac_name: Some(info.mac_name),
                        mac_fingerprint: Some(info.mac_fingerprint),
                        allow_upload: info.allow_upload,
                        show_hidden: info.show_hidden,
                        root_name: Some(info.root_name),
                        error: None,
                    })
                }
                Err(e) => Ok(MobileMacStatus {
                    paired: true,
                    reachable: false,
                    revoked: false,
                    mac_name: Some(cfg.mac_name),
                    mac_fingerprint: Some(cfg.mac_fingerprint),
                    allow_upload: false,
                    show_hidden: false,
                    root_name: None,
                    error: Some(format!("解析 Mac 状态失败: {e}")),
                }),
            }
        }
        Err(e) => Ok(MobileMacStatus {
            paired: true,
            reachable: false,
            revoked: false,
            mac_name: Some(cfg.mac_name),
            mac_fingerprint: Some(cfg.mac_fingerprint),
            allow_upload: false,
            show_hidden: false,
            root_name: None,
            error: Some(format!("无法连接 Mac ({}:{}): {e}", cfg.host, cfg.port)),
        }),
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

        let stream = tokio_util_file_stream(file);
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
        return serde_json::from_str::<LanApiUploadResponse>(&text)
            .map_err(|e| format!("解析上传响应失败: {e}"));
    }

    Err("缺少上传文件内容或本地路径".to_string())
}

/// Minimal async file chunk stream (avoids adding `tokio-util` dependency).
fn tokio_util_file_stream(
    file: File,
) -> impl futures_util::Stream<Item = Result<Vec<u8>, std::io::Error>> {
    use tokio::io::AsyncReadExt;
    futures_util::stream::unfold(file, |mut f| async move {
        let mut buf = vec![0u8; 64 * 1024];
        match f.read(&mut buf).await {
            Ok(0) => None,
            Ok(n) => {
                buf.truncate(n);
                Some((Ok(buf), f))
            }
            Err(e) => Some((Err(e), f)),
        }
    })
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
}
