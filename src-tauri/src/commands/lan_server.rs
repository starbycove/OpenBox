use crate::commands::google::storage::{
    export_vault_snapshot, AccountSecret, GoogleAccountRecord,
};
use crate::commands::lan_protocol::{
    build_mdns_instance_name, build_mdns_txt_records, build_pairing_uri, build_sync_uri,
    constant_time_eq, encrypt_account_sync_with_ecdh, encrypt_account_sync_with_secret,
    encrypt_pair_response, encode_base64url, generate_6_digit_sync_code, random_bytes, sha256_hex,
    verify_pair_proof, verify_sync_proof, AccountSyncRequest, AccountSyncResponse,
    AccountSyncSnapshot, LanApiFileEntry, LanApiFilesResponse, LanApiStatusResponse,
    LanApiUploadResponse, PairRequest, PairSecretPayload, ACCOUNT_SYNC_SNAPSHOT_VERSION,
    INITIAL_PAIR_SYNC_TTL_SECONDS, MDNS_SERVICE_DOMAIN, MDNS_SERVICE_TYPE,
    PAIR_SESSION_TTL_SECONDS, SYNC_SESSION_TTL_SECONDS,
};
pub use crate::commands::lan_protocol::LanNoteItem;
use crate::commands::proxy::detect_local_lan_ipv4s;
use chrono::{DateTime, Local, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, RwLock};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Emitter};
use tokio::fs::{self, File};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt, SeekFrom};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::task::JoinHandle;

const DEFAULT_PORT: u16 = 8080;
const MAX_HEADER_BYTES: usize = 32 * 1024;
const MAX_UPLOAD_BYTES: u64 = 10 * 1024 * 1024 * 1024; // 10 GiB safety cap
const MAX_NOTE_BODY_BYTES: usize = 64 * 1024; // 64 KiB max per quick-transfer note
const MAX_PAIR_BODY_BYTES: usize = 16 * 1024; // 16 KiB max for pairing request JSON
const MAX_SYNC_BODY_BYTES: usize = 16 * 1024; // 16 KiB max for account sync request JSON
const MAX_SYNC_CODE_ATTEMPTS: u8 = 3;
const MAX_RECENT_LOGS: usize = 120;
const MAX_NOTES: usize = 50;
const STREAM_CHUNK_SIZE: usize = 64 * 1024;
const ONLINE_WINDOW_SECS: i64 = 180;
const LAST_SEEN_PERSIST_INTERVAL_SECS: u64 = 30;
const WEB_UI_TEMPLATE: &str = include_str!("lan_web_ui.html");
const UNAUTHORIZED_HTML: &str = "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>需要访问码</title></head><body style=\"font-family:-apple-system,sans-serif;max-width:480px;margin:15vh auto;padding:0 24px;color:#333\"><h2>需要访问码</h2><p>请扫描 OpenBox 中显示的二维码，或使用其中显示的完整链接（含 <code>?t=</code> 访问码）打开。</p></body></html>";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanServerConfig {
    pub root_dir: Option<String>,
    pub port: u16,
    pub show_hidden: bool,
    pub serve_index: bool,
    pub allow_upload: bool,
}

impl Default for LanServerConfig {
    fn default() -> Self {
        Self {
            root_dir: None,
            port: DEFAULT_PORT,
            show_hidden: false,
            serve_index: false,
            allow_upload: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanServerLogEntry {
    pub id: u64,
    pub time: String,
    pub client_ip: String,
    pub method: String,
    pub path: String,
    pub status: u16,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairedDeviceRecord {
    pub id: String,
    pub name: String,
    pub platform: String,
    pub paired_at: String,
    pub last_seen_at: String,
    pub last_ip: Option<String>,
    pub token_hash: String,
    #[serde(default)]
    pub last_synced_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairedDeviceView {
    pub id: String,
    pub name: String,
    pub platform: String,
    pub paired_at: String,
    pub last_seen_at: String,
    pub last_ip: Option<String>,
    pub online: bool,
    pub last_synced_at: Option<String>,
}

impl PairedDeviceRecord {
    fn to_view(&self, now: DateTime<Utc>) -> PairedDeviceView {
        let online = DateTime::parse_from_rfc3339(&self.last_seen_at)
            .map(|dt| (now - dt.with_timezone(&Utc)).num_seconds() <= ONLINE_WINDOW_SECS)
            .unwrap_or(false);
        PairedDeviceView {
            id: self.id.clone(),
            name: self.name.clone(),
            platform: self.platform.clone(),
            paired_at: self.paired_at.clone(),
            last_seen_at: self.last_seen_at.clone(),
            last_ip: self.last_ip.clone(),
            online,
            last_synced_at: self.last_synced_at.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PairedDevicesDiskStore {
    mac_fingerprint: String,
    #[serde(default)]
    devices: Vec<PairedDeviceRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairingSessionInfo {
    pub pair_id: String,
    pub host: String,
    pub port: u16,
    pub qr_payload: String,
    pub expires_at_ms: i64,
    pub ttl_seconds: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountSyncSessionInfo {
    pub sync_id: String,
    pub device_id: String,
    pub device_name: String,
    pub host: String,
    pub port: u16,
    pub sync_code: String,
    pub qr_payload: String,
    pub expires_at_ms: i64,
    pub ttl_seconds: u64,
}

#[derive(Debug, Clone)]
struct PairingSession {
    pair_secret: [u8; 32],
    expires_at: Instant,
    used: bool,
}

#[derive(Debug, Clone)]
struct AccountSyncSession {
    device_id: String,
    sync_secret: [u8; 32],
    /// Present only for explicit Mac-initiated re-sync authorizations (6-digit code).
    /// Initial pairing sync grants only allow `session_secret` mode.
    sync_code: Option<String>,
    expires_at: Instant,
    used: bool,
    failed_code_attempts: u8,
}

struct PairingState {
    store_path: PathBuf,
    mac_fingerprint: String,
    mac_name: String,
    devices: Vec<PairedDeviceRecord>,
    sessions: HashMap<String, PairingSession>,
    sync_sessions: HashMap<String, AccountSyncSession>,
    last_persisted_seen: HashMap<String, Instant>,
}

impl PairingState {
    fn load(store_path: PathBuf) -> Self {
        let mac_name = detect_mac_computer_name();
        if let Ok(raw) = std::fs::read_to_string(&store_path) {
            if let Ok(disk) = serde_json::from_str::<PairedDevicesDiskStore>(&raw) {
                if !disk.mac_fingerprint.trim().is_empty() {
                    return Self {
                        store_path,
                        mac_fingerprint: disk.mac_fingerprint,
                        mac_name,
                        devices: disk.devices,
                        sessions: HashMap::new(),
                        sync_sessions: HashMap::new(),
                        last_persisted_seen: HashMap::new(),
                    };
                }
            }
        }
        let fingerprint = format!("mac-{}", uuid::Uuid::new_v4().simple());
        let state = Self {
            store_path,
            mac_fingerprint: fingerprint,
            mac_name,
            devices: Vec::new(),
            sessions: HashMap::new(),
            sync_sessions: HashMap::new(),
            last_persisted_seen: HashMap::new(),
        };
        let _ = state.persist();
        state
    }

    fn persist(&self) -> Result<(), String> {
        if let Some(parent) = self.store_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建配对设备目录失败: {e}"))?;
        }
        let disk = PairedDevicesDiskStore {
            mac_fingerprint: self.mac_fingerprint.clone(),
            devices: self.devices.clone(),
        };
        let json = serde_json::to_string_pretty(&disk).map_err(|e| e.to_string())?;
        crate::fs_util::atomic_write(&self.store_path, json, Some(0o600))
            .map_err(|e| format!("保存已配对设备失败: {e}"))
    }

    fn cleanup_expired_sessions(&mut self, now: Instant) {
        // Keep recently used sessions briefly (up to 5 minutes) so duplicate replay attempts return 409 Conflict instead of 401.
        self.sessions.retain(|_, s| {
            if s.used {
                now.saturating_duration_since(s.expires_at) < Duration::from_secs(300)
            } else {
                now <= s.expires_at + Duration::from_secs(30)
            }
        });
        self.sync_sessions.retain(|_, s| {
            if s.used {
                now.saturating_duration_since(s.expires_at) < Duration::from_secs(300)
            } else {
                now <= s.expires_at + Duration::from_secs(30)
            }
        });
    }

    fn create_session_with_ttl(
        &mut self,
        host: String,
        port: u16,
        ttl: Duration,
    ) -> Result<PairingSessionInfo, String> {
        let now_inst = Instant::now();
        self.cleanup_expired_sessions(now_inst);

        let id_bytes = random_bytes::<12>()?;
        let pair_id = encode_base64url(&id_bytes);
        let pair_secret = random_bytes::<32>()?;
        let qr_payload = build_pairing_uri(&host, port, &pair_id, &pair_secret);
        let expires_at = now_inst + ttl;
        let expires_at_ms = Utc::now().timestamp_millis() + ttl.as_millis() as i64;

        self.sessions.insert(
            pair_id.clone(),
            PairingSession {
                pair_secret,
                expires_at,
                used: false,
            },
        );

        Ok(PairingSessionInfo {
            pair_id,
            host,
            port,
            qr_payload,
            expires_at_ms,
            ttl_seconds: ttl.as_secs(),
        })
    }

    fn complete_pairing(
        &mut self,
        req: &PairRequest,
        client_ip: &str,
        now_inst: Instant,
    ) -> Result<(crate::commands::lan_protocol::PairResponse, PairedDeviceRecord), (u16, String)>
    {
        let pair_id = req.pair_id.trim();
        let device_name = req.device_name.trim();
        let platform = req.platform.trim();
        let client_nonce = req.client_nonce.trim();

        if pair_id.is_empty()
            || device_name.is_empty()
            || platform.is_empty()
            || client_nonce.is_empty()
            || req.proof.trim().is_empty()
        {
            return Err((400, "配对请求缺少必要字段".to_string()));
        }

        let Some(session) = self.sessions.get_mut(pair_id) else {
            return Err((401, "配对会话不存在或已失效，请在 Mac 上重新生成二维码".to_string()));
        };

        if session.used {
            return Err((409, "该配对二维码已被使用，请重新生成".to_string()));
        }

        if now_inst > session.expires_at {
            self.sessions.remove(pair_id);
            return Err((410, "配对二维码已过期，请在 Mac 上重新生成".to_string()));
        }

        if !verify_pair_proof(
            &session.pair_secret,
            pair_id,
            client_nonce,
            device_name,
            platform,
            &req.proof,
        ) {
            return Err((401, "配对密钥校验失败".to_string()));
        }

        let pair_secret = session.pair_secret;
        session.used = true;

        let token_bytes = random_bytes::<32>().map_err(|e| (500u16, e))?;
        let device_token = encode_base64url(&token_bytes);
        let token_hash = sha256_hex(device_token.as_bytes());
        let device_id = uuid::Uuid::new_v4().to_string();
        let now_iso = Utc::now().to_rfc3339();

        let record = PairedDeviceRecord {
            id: device_id.clone(),
            name: device_name.chars().take(64).collect(),
            platform: platform.chars().take(32).collect(),
            paired_at: now_iso.clone(),
            last_seen_at: now_iso,
            last_ip: Some(client_ip.to_string()),
            token_hash,
            last_synced_at: None,
        };

        // Grant a short-lived one-time initial account sync session bound to this device
        // and deliver its secret exclusively inside the AES-256-GCM encrypted pair response.
        let initial_sync_id_bytes = random_bytes::<12>().map_err(|e| (500u16, e))?;
        let initial_sync_id = encode_base64url(&initial_sync_id_bytes);
        let initial_sync_secret = random_bytes::<32>().map_err(|e| (500u16, e))?;
        let initial_sync_secret_b64 = encode_base64url(&initial_sync_secret);

        let secret_payload = PairSecretPayload {
            device_id: device_id.clone(),
            device_token,
            mac_fingerprint: self.mac_fingerprint.clone(),
            mac_name: self.mac_name.clone(),
            server_version: env!("CARGO_PKG_VERSION").to_string(),
            initial_sync_id: Some(initial_sync_id.clone()),
            initial_sync_secret: Some(initial_sync_secret_b64),
        };

        let encrypted = encrypt_pair_response(&pair_secret, pair_id, client_nonce, &secret_payload)
            .map_err(|e| (500u16, e))?;

        self.sync_sessions.insert(
            initial_sync_id,
            AccountSyncSession {
                device_id,
                sync_secret: initial_sync_secret,
                sync_code: None,
                expires_at: now_inst + Duration::from_secs(INITIAL_PAIR_SYNC_TTL_SECONDS),
                used: false,
                failed_code_attempts: 0,
            },
        );

        self.devices.insert(0, record.clone());
        self.last_persisted_seen.insert(record.id.clone(), now_inst);
        self.persist().map_err(|e| (500u16, e))?;

        Ok((encrypted, record))
    }

    fn create_account_sync_session_with_ttl(
        &mut self,
        device_id: &str,
        host: String,
        port: u16,
        ttl: Duration,
    ) -> Result<AccountSyncSessionInfo, String> {
        let now_inst = Instant::now();
        self.cleanup_expired_sessions(now_inst);

        let device_name = self
            .devices
            .iter()
            .find(|d| d.id == device_id)
            .map(|d| d.name.clone())
            .ok_or_else(|| "未找到指定的已配对设备，请刷新设备列表后重试".to_string())?;

        // Invalidate any older pending manual sync authorization for the same device.
        self.sync_sessions
            .retain(|_, s| !(s.device_id == device_id && s.sync_code.is_some() && !s.used));

        let id_bytes = random_bytes::<12>()?;
        let sync_id = encode_base64url(&id_bytes);
        let sync_secret = random_bytes::<32>()?;
        let sync_code = generate_6_digit_sync_code()?;
        let qr_payload = build_sync_uri(&host, port, device_id, &sync_id, &sync_secret);
        let expires_at = now_inst + ttl;
        let expires_at_ms = Utc::now().timestamp_millis() + ttl.as_millis() as i64;

        self.sync_sessions.insert(
            sync_id.clone(),
            AccountSyncSession {
                device_id: device_id.to_string(),
                sync_secret,
                sync_code: Some(sync_code.clone()),
                expires_at,
                used: false,
                failed_code_attempts: 0,
            },
        );

        Ok(AccountSyncSessionInfo {
            sync_id,
            device_id: device_id.to_string(),
            device_name,
            host,
            port,
            sync_code,
            qr_payload,
            expires_at_ms,
            ttl_seconds: ttl.as_secs(),
        })
    }

    fn redeem_account_sync(
        &mut self,
        device_id: &str,
        req: &AccountSyncRequest,
        snapshot: &AccountSyncSnapshot,
        now_inst: Instant,
    ) -> Result<AccountSyncResponse, (u16, String, &'static str)> {
        self.cleanup_expired_sessions(now_inst);

        let client_nonce = req.client_nonce.trim();
        if client_nonce.is_empty() {
            return Err((400, "同步请求缺少 client_nonce".to_string(), "invalid_request"));
        }

        let response = match req.mode.trim() {
            "session_secret" => {
                let sync_id = req.sync_id.as_deref().map(str::trim).unwrap_or("");
                let proof = req.proof.as_deref().map(str::trim).unwrap_or("");
                if sync_id.is_empty() || proof.is_empty() {
                    return Err((
                        403,
                        "需要 Mac 端确认账号同步授权，请在 Mac「局域网服务 → 已配对设备」中点击「同步账号」"
                            .to_string(),
                        "sync_confirmation_required",
                    ));
                }

                let Some(session) = self.sync_sessions.get_mut(sync_id) else {
                    return Err((
                        403,
                        "需要 Mac 端确认账号同步授权，请在 Mac「局域网服务 → 已配对设备」中点击「同步账号」"
                            .to_string(),
                        "sync_confirmation_required",
                    ));
                };

                if session.device_id != device_id {
                    return Err((
                        403,
                        "同步授权与当前设备不匹配，请在 Mac 上为本机重新发起同步".to_string(),
                        "sync_device_mismatch",
                    ));
                }

                if session.used {
                    return Err((
                        409,
                        "该同步授权已被使用，请在 Mac 上重新发起同步".to_string(),
                        "sync_already_used",
                    ));
                }

                if now_inst > session.expires_at {
                    self.sync_sessions.remove(sync_id);
                    return Err((
                        410,
                        "同步授权已过期，请在 Mac 上重新发起同步".to_string(),
                        "sync_expired",
                    ));
                }

                if !verify_sync_proof(&session.sync_secret, sync_id, device_id, client_nonce, proof) {
                    return Err((
                        401,
                        "同步会话密钥校验失败".to_string(),
                        "sync_proof_invalid",
                    ));
                }

                let sync_secret = session.sync_secret;
                session.used = true;

                encrypt_account_sync_with_secret(
                    &sync_secret,
                    sync_id,
                    device_id,
                    client_nonce,
                    snapshot,
                )
                .map_err(|e| (500u16, e, "encrypt_failed"))?
            }
            "confirm_code" => {
                let raw_code = req.sync_code.as_deref().map(str::trim).unwrap_or("");
                let cleaned_code: String = raw_code.chars().filter(|c| c.is_ascii_digit()).collect();
                let client_pub = req
                    .client_ephemeral_pub
                    .as_deref()
                    .map(str::trim)
                    .unwrap_or("");
                if cleaned_code.len() != 6 || client_pub.is_empty() {
                    return Err((
                        403,
                        "请输入 Mac 上显示的 6 位一次性同步确认码".to_string(),
                        "sync_confirmation_required",
                    ));
                }

                let matching_sync_id = self
                    .sync_sessions
                    .iter()
                    .find(|(_, s)| {
                        s.device_id == device_id
                            && s.sync_code.is_some()
                            && !s.used
                            && now_inst <= s.expires_at
                    })
                    .map(|(k, _)| k.clone());

                let Some(sync_id) = matching_sync_id else {
                    return Err((
                        403,
                        "Mac 尚未批准本次账号同步（或授权已过期），请先在 Mac「已配对设备」中点击「同步账号」"
                            .to_string(),
                        "sync_confirmation_required",
                    ));
                };

                let session = self.sync_sessions.get_mut(&sync_id).unwrap();
                let expected_code = session.sync_code.as_deref().unwrap_or("");
                if !constant_time_eq(expected_code.as_bytes(), cleaned_code.as_bytes()) {
                    session.failed_code_attempts = session.failed_code_attempts.saturating_add(1);
                    if session.failed_code_attempts >= MAX_SYNC_CODE_ATTEMPTS {
                        session.used = true;
                        return Err((
                            403,
                            "同步确认码多次错误，本次授权已作废，请在 Mac 上重新发起同步".to_string(),
                            "sync_code_locked",
                        ));
                    }
                    return Err((
                        401,
                        "同步确认码不正确，请核对 Mac 上显示的 6 位数字".to_string(),
                        "sync_code_invalid",
                    ));
                }

                session.used = true;

                encrypt_account_sync_with_ecdh(
                    &cleaned_code,
                    &sync_id,
                    device_id,
                    client_nonce,
                    client_pub,
                    snapshot,
                )
                .map_err(|e| (500u16, e, "encrypt_failed"))?
            }
            _ => {
                return Err((
                    403,
                    "长期设备令牌无权直接拉取 Google 凭据，请先在 Mac 端显式确认同步授权".to_string(),
                    "sync_confirmation_required",
                ));
            }
        };

        if let Some(dev) = self.devices.iter_mut().find(|d| d.id == device_id) {
            dev.last_synced_at = Some(snapshot.synced_at.clone());
            let _ = self.persist();
        }

        Ok(response)
    }

    fn verify_device_token(&mut self, token: &str, client_ip: &str) -> Option<(String, String)> {
        let provided_hash = sha256_hex(token.as_bytes());
        let matched_idx = self
            .devices
            .iter()
            .position(|d| constant_time_eq(d.token_hash.as_bytes(), provided_hash.as_bytes()))?;

        let now_iso = Utc::now().to_rfc3339();
        let now_inst = Instant::now();
        let (device_id, device_name) = {
            let rec = &mut self.devices[matched_idx];
            rec.last_seen_at = now_iso;
            rec.last_ip = Some(client_ip.to_string());
            (rec.id.clone(), rec.name.clone())
        };

        let should_persist = self
            .last_persisted_seen
            .get(&device_id)
            .map(|last| now_inst.saturating_duration_since(*last) >= Duration::from_secs(LAST_SEEN_PERSIST_INTERVAL_SECS))
            .unwrap_or(true);
        if should_persist {
            self.last_persisted_seen.insert(device_id.clone(), now_inst);
            let _ = self.persist();
        }
        Some((device_id, device_name))
    }

    fn revoke_device(&mut self, device_id: &str) -> Result<bool, String> {
        let before = self.devices.len();
        self.devices.retain(|d| d.id != device_id);
        self.last_persisted_seen.remove(device_id);
        self.sync_sessions.retain(|_, s| s.device_id != device_id);
        let removed = self.devices.len() != before;
        if removed {
            self.persist()?;
        }
        Ok(removed)
    }

    fn list_views(&self) -> Vec<PairedDeviceView> {
        let now = Utc::now();
        self.devices.iter().map(|d| d.to_view(now)).collect()
    }
}

fn detect_mac_computer_name() -> String {
    // The wire field stays `mac_name` and new fingerprints stay `mac-…` so the
    // Android companion protocol does not change on Windows.
    #[cfg(target_os = "macos")]
    {
        if let Ok(out) = std::process::Command::new("/usr/sbin/scutil")
            .args(["--get", "ComputerName"])
            .output()
        {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !s.is_empty() {
                    return s;
                }
            }
        }
        if let Ok(out) = std::process::Command::new("/bin/hostname").arg("-s").output() {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !s.is_empty() {
                    return s;
                }
            }
        }
        return "OpenBox Mac".to_string();
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(name) = std::env::var("COMPUTERNAME") {
            let name = name.trim();
            if !name.is_empty() {
                return name.to_string();
            }
        }
        if let Ok(out) = std::process::Command::new("hostname").output() {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !s.is_empty() {
                    return s;
                }
            }
        }
        return "OpenBox".to_string();
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        "OpenBox".to_string()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanServerStatus {
    pub running: bool,
    pub root_dir: Option<String>,
    pub port: u16,
    pub show_hidden: bool,
    pub serve_index: bool,
    pub allow_upload: bool,
    pub urls: Vec<String>,
    pub primary_url: Option<String>,
    pub started_at: Option<String>,
    pub request_count: u64,
    pub recent_logs: Vec<LanServerLogEntry>,
    pub notes: Vec<LanNoteItem>,
    pub paired_devices: Vec<PairedDeviceView>,
    #[serde(default)]
    pub mdns_active: bool,
    #[serde(default)]
    pub mdns_service_name: Option<String>,
}

/// Manages macOS Bonjour/mDNS registration (`_openbox._tcp.local.`) via `/usr/bin/dns-sd`.
///
/// Using system `mDNSResponder` automatically updates announced LAN IPs across Wi-Fi/DHCP
/// changes without port 5353 conflicts or firewall prompts, and killing the child process
/// cleanly sends mDNS goodbye packets to unregister the service on stop/exit.
struct MdnsBroadcaster {
    instance_name: String,
    #[cfg(target_os = "macos")]
    child: Option<std::process::Child>,
    #[cfg(target_os = "windows")]
    registration: Option<crate::windows_mdns::Registration>,
}

fn build_dns_sd_register_args(
    device_fingerprint: &str,
    mac_name: &str,
    port: u16,
) -> (String, Vec<String>) {
    let instance_name = build_mdns_instance_name(mac_name, device_fingerprint);
    let txt_pairs = build_mdns_txt_records(device_fingerprint, mac_name, port);
    let mut args = vec![
        "-R".to_string(),
        instance_name.clone(),
        MDNS_SERVICE_TYPE.to_string(),
        MDNS_SERVICE_DOMAIN.to_string(),
        port.to_string(),
    ];
    for (k, v) in txt_pairs {
        args.push(format!("{k}={v}"));
    }
    (instance_name, args)
}

impl MdnsBroadcaster {
    fn start(device_fingerprint: &str, mac_name: &str, port: u16) -> Result<Self, String> {
        let (instance_name, args) = build_dns_sd_register_args(device_fingerprint, mac_name, port);
        #[cfg(target_os = "macos")]
        {
            let child = std::process::Command::new("/usr/bin/dns-sd")
                .args(&args)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .map_err(|e| format!("启动 mDNS 广播 (/usr/bin/dns-sd) 失败: {e}"))?;
            return Ok(Self {
                instance_name,
                child: Some(child),
            });
        }
        #[cfg(target_os = "windows")]
        {
            let txt = build_mdns_txt_records(device_fingerprint, mac_name, port);
            let registration = crate::windows_mdns::Registration::start(
                &instance_name,
                mac_name,
                port,
                &txt,
            )?;
            let _ = args;
            return Ok(Self {
                instance_name,
                registration: Some(registration),
            });
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let _ = args;
            Err("当前系统不能启动局域网广播".to_string())
        }
    }

    #[cfg(all(test, target_os = "macos"))]
    fn is_alive(&mut self) -> bool {
        match self.child.as_mut() {
            Some(child) => matches!(child.try_wait(), Ok(None)),
            None => false,
        }
    }

    fn stop(&mut self) {
        #[cfg(target_os = "macos")]
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        #[cfg(target_os = "windows")]
        if let Some(mut registration) = self.registration.take() {
            registration.stop();
        }
    }
}

impl Drop for MdnsBroadcaster {
    fn drop(&mut self) {
        self.stop();
    }
}

struct ServerRuntime {
    config: LanServerConfig,
    running: bool,
    urls: Vec<String>,
    primary_url: Option<String>,
    started_at: Option<String>,
    request_count: u64,
    log_seq: u64,
    recent_logs: VecDeque<LanServerLogEntry>,
    note_seq: u64,
    notes: VecDeque<LanNoteItem>,
    shutdown_tx: Option<watch::Sender<bool>>,
    accept_handle: Option<JoinHandle<()>>,
    /// Random per-start access token. Every HTTP request must carry it, either
    /// as `?t=<token>` or via the cookie set after the first visit.
    access_token: Option<String>,
    /// Active Bonjour/mDNS `_openbox._tcp.local.` advertiser while server is running.
    mdns_broadcaster: Option<MdnsBroadcaster>,
}

impl ServerRuntime {
    fn new(config: LanServerConfig) -> Self {
        Self {
            config,
            running: false,
            urls: Vec::new(),
            primary_url: None,
            started_at: None,
            request_count: 0,
            log_seq: 0,
            recent_logs: VecDeque::with_capacity(MAX_RECENT_LOGS),
            note_seq: 0,
            notes: VecDeque::with_capacity(MAX_NOTES),
            shutdown_tx: None,
            accept_handle: None,
            access_token: None,
            mdns_broadcaster: None,
        }
    }

    fn snapshot(&self) -> LanServerStatus {
        let paired_devices = pairing_state()
            .read()
            .map(|p| p.list_views())
            .unwrap_or_default();
        let mdns_service_name = self
            .mdns_broadcaster
            .as_ref()
            .map(|m| m.instance_name.clone());
        LanServerStatus {
            running: self.running,
            root_dir: self.config.root_dir.clone(),
            port: self.config.port,
            show_hidden: self.config.show_hidden,
            serve_index: self.config.serve_index,
            allow_upload: self.config.allow_upload,
            urls: self.urls.clone(),
            primary_url: self.primary_url.clone(),
            started_at: self.started_at.clone(),
            request_count: self.request_count,
            recent_logs: self.recent_logs.iter().cloned().collect(),
            notes: self.notes.iter().cloned().collect(),
            paired_devices,
            mdns_active: self.running && mdns_service_name.is_some(),
            mdns_service_name,
        }
    }
}

static SERVER_STATE: OnceLock<Arc<RwLock<ServerRuntime>>> = OnceLock::new();
static PAIRING_STATE: OnceLock<Arc<RwLock<PairingState>>> = OnceLock::new();
static LAN_DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn set_lan_data_dir(dir: PathBuf) {
    let _ = LAN_DATA_DIR.set(dir);
}

fn app_support_dir() -> PathBuf {
    if let Some(dir) = LAN_DATA_DIR.get() {
        return dir.clone();
    }
    #[cfg(target_os = "macos")]
    {
        return crate::commands::env::home_dir()
            .join("Library/Application Support/com.starbycove.openbox");
    }
    #[cfg(not(target_os = "macos"))]
    {
        std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
            .join("com.starbycove.openbox")
    }
}

fn config_path() -> PathBuf {
    app_support_dir().join("lan_server.json")
}

fn paired_devices_path() -> PathBuf {
    app_support_dir().join("paired_devices.json")
}

fn pairing_state() -> &'static Arc<RwLock<PairingState>> {
    PAIRING_STATE.get_or_init(|| Arc::new(RwLock::new(PairingState::load(paired_devices_path()))))
}

fn load_config_from_disk() -> LanServerConfig {
    let mut cfg = std::fs::read_to_string(config_path())
        .ok()
        .and_then(|s| serde_json::from_str::<LanServerConfig>(&s).ok())
        .unwrap_or_default();
    if cfg.port == 0 {
        cfg.port = DEFAULT_PORT;
    }
    cfg
}

fn save_config_to_disk(cfg: &LanServerConfig) -> Result<(), String> {
    let path = config_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;
    }
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    crate::fs_util::atomic_write(&path, json, None).map_err(|e| format!("保存局域网服务器配置失败: {e}"))
}

fn runtime_state() -> &'static Arc<RwLock<ServerRuntime>> {
    SERVER_STATE.get_or_init(|| Arc::new(RwLock::new(ServerRuntime::new(load_config_from_disk()))))
}

fn record_log_with(
    runtime: &Arc<RwLock<ServerRuntime>>,
    app: Option<&AppHandle>,
    client_ip: &str,
    method: &str,
    path: &str,
    status: u16,
    detail: Option<String>,
) {
    let entry = {
        let mut guard = match runtime.write() {
            Ok(g) => g,
            Err(_) => return,
        };
        guard.request_count = guard.request_count.saturating_add(1);
        guard.log_seq = guard.log_seq.saturating_add(1);
        let entry = LanServerLogEntry {
            id: guard.log_seq,
            time: Local::now().format("%H:%M:%S").to_string(),
            client_ip: client_ip.to_string(),
            method: method.to_string(),
            path: path.to_string(),
            status,
            detail,
        };
        guard.recent_logs.push_front(entry.clone());
        while guard.recent_logs.len() > MAX_RECENT_LOGS {
            guard.recent_logs.pop_back();
        }
        entry
    };
    if let Some(app_handle) = app {
        let _ = app_handle.emit("lan-server-log", &entry);
    }
}

fn validate_port(port: u16) -> Result<u16, String> {
    if port < 1024 {
        return Err("端口请设置在 1024 ~ 65535 之间（避免需要管理员权限的系统保留端口）".to_string());
    }
    Ok(port)
}

async fn stop_running_server_internal() {
    let (tx, handle, mdns) = {
        let mut guard = match runtime_state().write() {
            Ok(g) => g,
            Err(_) => return,
        };
        guard.running = false;
        guard.urls.clear();
        guard.primary_url = None;
        guard.started_at = None;
        guard.access_token = None;
        (
            guard.shutdown_tx.take(),
            guard.accept_handle.take(),
            guard.mdns_broadcaster.take(),
        )
    };

    if let Some(mut broadcaster) = mdns {
        broadcaster.stop();
    }
    if let Some(tx) = tx {
        let _ = tx.send(true);
    }
    if let Some(handle) = handle {
        let _ = tokio::time::timeout(Duration::from_secs(2), handle).await;
    }
}

async fn build_access_urls(port: u16, token: &str) -> (Vec<String>, Option<String>) {
    let lan_ips = detect_local_lan_ipv4s().await;
    let mut urls: Vec<String> = lan_ips
        .into_iter()
        .map(|ip| format!("http://{ip}:{port}/?t={token}"))
        .collect();
    let local = format!("http://127.0.0.1:{port}/?t={token}");
    let primary = urls.first().cloned().or_else(|| Some(local.clone()));
    urls.push(local);
    (urls, primary)
}

fn generate_access_token() -> Result<String, String> {
    use ring::rand::SecureRandom;
    let mut bytes = [0u8; 12];
    ring::rand::SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "生成访问码失败".to_string())?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

fn token_cookie_name(port: u16) -> String {
    format!("openbox_lan_t_{port}")
}

fn tokens_match(expected: &str, provided: &str) -> bool {
    // Constant-time comparison so the token can't be guessed byte by byte from response timing.
    let (a, b) = (expected.as_bytes(), provided.as_bytes());
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn cookie_value<'a>(headers: &'a HashMap<String, String>, name: &str) -> Option<&'a str> {
    headers.get("cookie")?.split(';').find_map(|pair| {
        let (k, v) = pair.trim().split_once('=')?;
        (k == name).then_some(v)
    })
}

#[tauri::command]
pub async fn get_lan_server_status() -> Result<LanServerStatus, String> {
    let mut snapshot = runtime_state()
        .read()
        .map_err(|e| e.to_string())?
        .snapshot();

    let token = runtime_state()
        .read()
        .ok()
        .and_then(|g| g.access_token.clone());
    if let (true, Some(token)) = (snapshot.running, token) {
        let (urls, primary_url) = build_access_urls(snapshot.port, &token).await;
        if let Ok(mut guard) = runtime_state().write() {
            if guard.running {
                guard.urls = urls.clone();
                guard.primary_url = primary_url.clone();
            }
        }
        snapshot.urls = urls;
        snapshot.primary_url = primary_url;
    }
    Ok(snapshot)
}

#[tauri::command]
pub async fn update_lan_server_config(
    app: AppHandle,
    root_dir: Option<String>,
    port: u16,
    show_hidden: bool,
    serve_index: bool,
    allow_upload: bool,
) -> Result<LanServerStatus, String> {
    let port = validate_port(port)?;
    let normalized_root = root_dir
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let snapshot = {
        let mut guard = runtime_state().write().map_err(|e| e.to_string())?;
        // Only update root_dir and port in config when not running, or save desired values
        if !guard.running {
            guard.config.root_dir = normalized_root;
            guard.config.port = port;
        }
        guard.config.show_hidden = show_hidden;
        guard.config.serve_index = serve_index;
        guard.config.allow_upload = allow_upload;
        save_config_to_disk(&guard.config)?;
        guard.snapshot()
    };
    let _ = app.emit("lan-server-status-changed", &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub async fn start_lan_server(
    app: AppHandle,
    root_dir: String,
    port: u16,
    show_hidden: bool,
    serve_index: bool,
    allow_upload: bool,
) -> Result<LanServerStatus, String> {
    let port = validate_port(port)?;
    let trimmed_root = root_dir.trim().to_string();
    if trimmed_root.is_empty() {
        return Err("请先选择要展示的本地目录".to_string());
    }

    let root_path = PathBuf::from(&trimmed_root);
    let meta = fs::metadata(&root_path)
        .await
        .map_err(|_| format!("目录不存在或无权限访问：{trimmed_root}"))?;
    if !meta.is_dir() {
        return Err(format!("所选路径不是有效目录：{trimmed_root}"));
    }
    let canonical_root = fs::canonicalize(&root_path)
        .await
        .map_err(|e| format!("解析目录路径失败: {e}"))?;

    // Stop any previous server instance cleanly so the port is released
    stop_running_server_internal().await;

    let bind_addr = SocketAddr::from(([0, 0, 0, 0], port));
    let listener = TcpListener::bind(bind_addr).await.map_err(|e| {
        if e.kind() == std::io::ErrorKind::AddrInUse {
            format!("端口 {port} 已被其他程序占用，请更换端口后重试")
        } else {
            format!("启动监听 0.0.0.0:{port} 失败: {e}")
        }
    })?;

    let access_token = generate_access_token()?;
    let (urls, primary_url) = build_access_urls(port, &access_token).await;
    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

    let canonical_for_loop = canonical_root.clone();
    let token_for_loop: Arc<str> = Arc::from(access_token.as_str());
    let app_for_loop = app.clone();
    let runtime_for_loop = runtime_state().clone();
    let pairing_for_loop = pairing_state().clone();
    let snapshot_loader: AccountSnapshotLoader = Arc::new(export_vault_snapshot);
    let accept_handle = tokio::spawn(async move {
        loop {
            tokio::select! {
                changed = shutdown_rx.changed() => {
                    if changed.is_err() || *shutdown_rx.borrow() {
                        break;
                    }
                }
                accepted = listener.accept() => {
                    match accepted {
                        Ok((stream, peer_addr)) => {
                            let ctx = ConnectionContext {
                                canonical_root: canonical_for_loop.clone(),
                                access_token: token_for_loop.clone(),
                                port,
                                app: Some(app_for_loop.clone()),
                                runtime: runtime_for_loop.clone(),
                                pairing: pairing_for_loop.clone(),
                                snapshot_loader: snapshot_loader.clone(),
                            };
                            tokio::spawn(async move {
                                handle_connection(stream, peer_addr, ctx).await;
                            });
                        }
                        Err(_) => {
                            tokio::time::sleep(Duration::from_millis(50)).await;
                        }
                    }
                }
            }
        }
    });

    let cfg = LanServerConfig {
        root_dir: Some(trimmed_root),
        port,
        show_hidden,
        serve_index,
        allow_upload,
    };
    let _ = save_config_to_disk(&cfg);

    let mdns_broadcaster = {
        let (mac_fp, mac_name) = pairing_state()
            .read()
            .map(|p| (p.mac_fingerprint.clone(), p.mac_name.clone()))
            .unwrap_or_else(|_| (String::new(), "OpenBox Mac".to_string()));
        if mac_fp.is_empty() {
            None
        } else {
            MdnsBroadcaster::start(&mac_fp, &mac_name, port).ok()
        }
    };

    let snapshot = {
        let mut guard = runtime_state().write().map_err(|e| e.to_string())?;
        guard.config = cfg;
        guard.running = true;
        guard.urls = urls;
        guard.primary_url = primary_url;
        guard.started_at = Some(Local::now().format("%Y-%m-%d %H:%M:%S").to_string());
        guard.request_count = 0;
        guard.recent_logs.clear();
        guard.shutdown_tx = Some(shutdown_tx);
        guard.accept_handle = Some(accept_handle);
        guard.access_token = Some(access_token);
        guard.mdns_broadcaster = mdns_broadcaster;
        guard.snapshot()
    };

    let _ = app.emit("lan-server-status-changed", &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub async fn stop_lan_server(app: AppHandle) -> Result<LanServerStatus, String> {
    stop_running_server_internal().await;
    let snapshot = runtime_state()
        .read()
        .map_err(|e| e.to_string())?
        .snapshot();
    let _ = app.emit("lan-server-status-changed", &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub async fn clear_lan_server_logs() -> Result<LanServerStatus, String> {
    let snapshot = {
        let mut guard = runtime_state().write().map_err(|e| e.to_string())?;
        guard.recent_logs.clear();
        guard.snapshot()
    };
    Ok(snapshot)
}

fn push_note_into(
    runtime: &Arc<RwLock<ServerRuntime>>,
    app: Option<&AppHandle>,
    sender: &str,
    text: String,
) -> Result<LanNoteItem, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("发送内容不能为空".to_string());
    }
    if trimmed.len() > MAX_NOTE_BODY_BYTES {
        return Err("文本长度超过 64 KB 上限".to_string());
    }
    let item = {
        let mut guard = runtime.write().map_err(|e| e.to_string())?;
        guard.note_seq = guard.note_seq.saturating_add(1);
        let item = LanNoteItem {
            id: guard.note_seq,
            time: Local::now().format("%H:%M:%S").to_string(),
            sender: sender.to_string(),
            text: trimmed.to_string(),
        };
        guard.notes.push_front(item.clone());
        while guard.notes.len() > MAX_NOTES {
            guard.notes.pop_back();
        }
        item
    };
    if let Some(app_handle) = app {
        let _ = app_handle.emit("lan-server-note", &item);
    }
    Ok(item)
}

#[tauri::command]
pub async fn add_lan_note(app: AppHandle, text: String) -> Result<LanServerStatus, String> {
    push_note_into(runtime_state(), Some(&app), "本机 Mac", text)?;
    let snapshot = runtime_state()
        .read()
        .map_err(|e| e.to_string())?
        .snapshot();
    Ok(snapshot)
}

#[tauri::command]
pub async fn clear_lan_notes() -> Result<LanServerStatus, String> {
    let snapshot = {
        let mut guard = runtime_state().write().map_err(|e| e.to_string())?;
        guard.notes.clear();
        guard.snapshot()
    };
    Ok(snapshot)
}

fn extract_host_from_url_or_raw(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(parsed) = url::Url::parse(trimmed) {
        if let Some(host) = parsed.host_str() {
            return Some(host.to_string());
        }
    }
    Some(trimmed.to_string())
}

#[tauri::command]
pub async fn create_pairing_session(host: Option<String>) -> Result<PairingSessionInfo, String> {
    let (running, port, urls) = {
        let guard = runtime_state().read().map_err(|e| e.to_string())?;
        (guard.running, guard.config.port, guard.urls.clone())
    };
    if !running {
        return Err("请先启动局域网服务器，再生成伴侣端配对二维码".to_string());
    }

    let chosen_host = host
        .as_deref()
        .and_then(extract_host_from_url_or_raw)
        .or_else(|| {
            urls.iter()
                .filter_map(|u| extract_host_from_url_or_raw(u))
                .find(|h| h != "127.0.0.1" && h != "localhost")
        })
        .or_else(|| {
            urls.first()
                .and_then(|u| extract_host_from_url_or_raw(u))
        });

    let chosen_host = match chosen_host {
        Some(h) => h,
        None => {
            let lan_ips = detect_local_lan_ipv4s().await;
            lan_ips
                .into_iter()
                .next()
                .map(|ip| ip.to_string())
                .unwrap_or_else(|| "127.0.0.1".to_string())
        }
    };

    let mut guard = pairing_state().write().map_err(|e| e.to_string())?;
    guard.create_session_with_ttl(
        chosen_host,
        port,
        Duration::from_secs(PAIR_SESSION_TTL_SECONDS),
    )
}

#[tauri::command]
pub async fn create_account_sync_session(
    device_id: String,
    host: Option<String>,
) -> Result<AccountSyncSessionInfo, String> {
    let trimmed_id = device_id.trim();
    if trimmed_id.is_empty() {
        return Err("缺少目标设备 ID".to_string());
    }
    let (running, port, urls) = {
        let guard = runtime_state().read().map_err(|e| e.to_string())?;
        (guard.running, guard.config.port, guard.urls.clone())
    };
    if !running {
        return Err("请先启动局域网服务器，再向伴侣端同步账号数据".to_string());
    }

    let chosen_host = host
        .as_deref()
        .and_then(extract_host_from_url_or_raw)
        .or_else(|| {
            urls.iter()
                .filter_map(|u| extract_host_from_url_or_raw(u))
                .find(|h| h != "127.0.0.1" && h != "localhost")
        })
        .or_else(|| {
            urls.first()
                .and_then(|u| extract_host_from_url_or_raw(u))
        });

    let chosen_host = match chosen_host {
        Some(h) => h,
        None => {
            let lan_ips = detect_local_lan_ipv4s().await;
            lan_ips
                .into_iter()
                .next()
                .map(|ip| ip.to_string())
                .unwrap_or_else(|| "127.0.0.1".to_string())
        }
    };

    let mut guard = pairing_state().write().map_err(|e| e.to_string())?;
    guard.create_account_sync_session_with_ttl(
        trimmed_id,
        chosen_host,
        port,
        Duration::from_secs(SYNC_SESSION_TTL_SECONDS),
    )
}

#[tauri::command]
pub async fn list_paired_devices() -> Result<Vec<PairedDeviceView>, String> {
    let guard = pairing_state().read().map_err(|e| e.to_string())?;
    Ok(guard.list_views())
}

#[tauri::command]
pub async fn revoke_paired_device(
    app: AppHandle,
    device_id: String,
) -> Result<LanServerStatus, String> {
    {
        let mut guard = pairing_state().write().map_err(|e| e.to_string())?;
        guard.revoke_device(device_id.trim())?;
    }
    let snapshot = runtime_state()
        .read()
        .map_err(|e| e.to_string())?
        .snapshot();
    let _ = app.emit("lan-server-status-changed", &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub async fn open_folder_in_finder(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("目录路径为空".to_string());
    }
    #[cfg(target_os = "macos")]
    {
        let status = tokio::process::Command::new("/usr/bin/open")
            .arg(trimmed)
            .status()
            .await
            .map_err(|e| format!("无法打开访达: {e}"))?;
        if !status.success() {
            return Err("打开访达失败，请检查目录是否存在".to_string());
        }
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        tokio::process::Command::new("explorer.exe")
            .arg(trimmed)
            .status()
            .await
            .map_err(|e| format!("无法打开资源管理器: {e}"))?;
        // explorer.exe often returns a non-zero code after showing the folder.
        return Ok(());
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = trimmed;
        Err("当前系统不能打开共享目录".to_string())
    }
}

/// Gracefully stops the server on app exit if running.
pub fn shutdown_if_running() {
    let mdns = if let Ok(mut guard) = runtime_state().write() {
        guard.running = false;
        if let Some(tx) = guard.shutdown_tx.take() {
            let _ = tx.send(true);
        }
        guard.mdns_broadcaster.take()
    } else {
        None
    };
    if let Some(mut broadcaster) = mdns {
        broadcaster.stop();
    }
}

// ============================================================================
// HTTP/1.1 Server Implementation
// ============================================================================

struct HttpRequestHead {
    method: String,
    raw_path: String,
    query: HashMap<String, String>,
    headers: HashMap<String, String>,
    leftover: Vec<u8>,
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

async fn read_http_request(stream: &mut TcpStream) -> Result<HttpRequestHead, u16> {
    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 4096];

    let header_end = loop {
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        if buf.len() >= MAX_HEADER_BYTES {
            return Err(431);
        }
        let n = match tokio::time::timeout(Duration::from_secs(15), stream.read(&mut tmp)).await {
            Ok(Ok(0)) => return Err(400),
            Ok(Ok(n)) => n,
            Ok(Err(_)) => return Err(400),
            Err(_) => return Err(408),
        };
        buf.extend_from_slice(&tmp[..n]);
    };

    let header_bytes = &buf[..header_end];
    let leftover = buf[header_end + 4..].to_vec();
    let header_text = std::str::from_utf8(header_bytes).map_err(|_| 400u16)?;

    let mut lines = header_text.split("\r\n");
    let request_line = lines.next().ok_or(400u16)?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().ok_or(400u16)?.to_uppercase();
    let target = parts.next().ok_or(400u16)?;
    let _version = parts.next().ok_or(400u16)?;

    let (raw_path, query_str) = match target.split_once('?') {
        Some((p, q)) => (p.to_string(), Some(q)),
        None => (target.to_string(), None),
    };

    let mut query = HashMap::new();
    if let Some(qs) = query_str {
        for pair in qs.split('&') {
            if pair.is_empty() {
                continue;
            }
            let (k, v) = match pair.split_once('=') {
                Some((k, v)) => (k, v),
                None => (pair, ""),
            };
            if let (Ok(dk), Ok(dv)) = (percent_decode(k), percent_decode(v)) {
                query.insert(dk, dv);
            }
        }
    }

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    Ok(HttpRequestHead {
        method,
        raw_path,
        query,
        headers,
        leftover,
    })
}

type AccountSnapshotLoader = Arc<
    dyn Fn() -> Result<(Vec<GoogleAccountRecord>, HashMap<String, AccountSecret>), String>
        + Send
        + Sync,
>;

struct ConnectionContext {
    canonical_root: PathBuf,
    access_token: Arc<str>,
    port: u16,
    app: Option<AppHandle>,
    runtime: Arc<RwLock<ServerRuntime>>,
    pairing: Arc<RwLock<PairingState>>,
    snapshot_loader: AccountSnapshotLoader,
}

enum AuthContext {
    BrowserToken,
    PairedDevice {
        device_id: String,
        device_name: String,
    },
}

fn extract_bearer_or_header_token(headers: &HashMap<String, String>) -> Option<String> {
    if let Some(auth) = headers.get("authorization") {
        let trimmed = auth.trim();
        if let Some((scheme, token)) = trimmed.split_once(' ') {
            if scheme.eq_ignore_ascii_case("bearer") {
                let tok = token.trim();
                if !tok.is_empty() {
                    return Some(tok.to_string());
                }
            }
        }
    }
    if let Some(tok) = headers.get("x-openbox-token") {
        let trimmed = tok.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    None
}

async fn read_bounded_body(
    stream: &mut TcpStream,
    req: &HttpRequestHead,
    max_bytes: usize,
) -> Result<Vec<u8>, (u16, String)> {
    let content_length: usize = match req
        .headers
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok())
    {
        Some(n) if n <= max_bytes => n,
        Some(_) => return Err((413, format!("请求体超过 {max_bytes} 字节上限"))),
        None => return Err((411, "缺少 Content-Length".to_string())),
    };

    let mut body_bytes = Vec::with_capacity(content_length);
    let initial = req.leftover.len().min(content_length);
    body_bytes.extend_from_slice(&req.leftover[..initial]);

    let mut buf = [0u8; 4096];
    while body_bytes.len() < content_length {
        let to_read = (content_length - body_bytes.len()).min(buf.len());
        match tokio::time::timeout(Duration::from_secs(10), stream.read(&mut buf[..to_read])).await {
            Ok(Ok(0)) | Ok(Err(_)) | Err(_) => {
                return Err((400, "读取请求内容失败".to_string()));
            }
            Ok(Ok(n)) => body_bytes.extend_from_slice(&buf[..n]),
        }
    }
    Ok(body_bytes)
}

async fn handle_pair_endpoint(
    stream: &mut TcpStream,
    req: &HttpRequestHead,
    client_ip: &str,
    ctx: &ConnectionContext,
) {
    let body_bytes = match read_bounded_body(stream, req, MAX_PAIR_BODY_BYTES).await {
        Ok(b) => b,
        Err((status, msg)) => {
            let body = serde_json::json!({ "ok": false, "error": msg }).to_string();
            let _ = write_json_response(stream, status, &body).await;
            record_log_with(&ctx.runtime, ctx.app.as_ref(), client_ip, "POST", "/api/v1/pair", status, Some(msg));
            return;
        }
    };

    let pair_req: PairRequest = match serde_json::from_slice(&body_bytes) {
        Ok(p) => p,
        Err(_) => {
            let _ = write_json_response(stream, 400, r#"{"ok":false,"error":"配对请求 JSON 格式错误"}"#).await;
            record_log_with(&ctx.runtime, ctx.app.as_ref(), client_ip, "POST", "/api/v1/pair", 400, Some("JSON 格式错误".to_string()));
            return;
        }
    };

    let result = match ctx.pairing.write() {
        Ok(mut guard) => guard.complete_pairing(&pair_req, client_ip, Instant::now()),
        Err(_) => Err((500u16, "内部状态锁异常".to_string())),
    };

    match result {
        Ok((resp, record)) => {
            let json = serde_json::to_string(&resp).unwrap_or_else(|_| r#"{"ok":false,"error":"序列化失败"}"#.to_string());
            let _ = write_json_response(stream, 200, &json).await;
            record_log_with(
                &ctx.runtime,
                ctx.app.as_ref(),
                client_ip,
                "PAIR",
                "/api/v1/pair",
                200,
                Some(format!("已配对 · {}", record.name)),
            );
            if let Some(app_handle) = ctx.app.as_ref() {
                if let Ok(guard) = ctx.runtime.read() {
                    let snapshot = guard.snapshot();
                    let _ = app_handle.emit("lan-server-status-changed", &snapshot);
                }
            }
        }
        Err((status, msg)) => {
            let body = serde_json::json!({ "ok": false, "error": msg }).to_string();
            let _ = write_json_response(stream, status, &body).await;
            record_log_with(&ctx.runtime, ctx.app.as_ref(), client_ip, "PAIR", "/api/v1/pair", status, Some(msg));
        }
    }
}

fn compute_parent_path(clean_path: &str) -> Option<String> {
    let trimmed = clean_path.trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    match trimmed.rsplit_once('/') {
        Some(("", _)) => Some("/".to_string()),
        Some((parent, _)) => Some(parent.to_string()),
        None => Some("/".to_string()),
    }
}

fn normalize_api_dir_path(raw: &str) -> String {
    let mut parts = Vec::new();
    for seg in raw.split('/') {
        if !seg.is_empty() && seg != "." {
            parts.push(seg);
        }
    }
    if parts.is_empty() {
        "/".to_string()
    } else {
        format!("/{}", parts.join("/"))
    }
}

async fn handle_api_list_files(
    stream: &mut TcpStream,
    req: &HttpRequestHead,
    show_hidden: bool,
    allow_upload: bool,
    client_ip: &str,
    ctx: &ConnectionContext,
) {
    let path_param = req.query.get("path").cloned().unwrap_or_else(|| "/".to_string());
    let resolved = match resolve_safe_path(&ctx.canonical_root, &path_param, show_hidden).await {
        Ok(p) => p,
        Err(status) => {
            let msg = match status {
                403 => "无权访问该路径",
                404 => "目录不存在",
                _ => "路径参数不合法",
            };
            let body = serde_json::json!({ "ok": false, "error": msg }).to_string();
            let _ = write_json_response(stream, status, &body).await;
            record_log_with(&ctx.runtime, ctx.app.as_ref(), client_ip, "GET", "/api/v1/files", status, Some(path_param));
            return;
        }
    };

    let meta = match fs::metadata(&resolved).await {
        Ok(m) if m.is_dir() => m,
        Ok(_) => {
            let _ = write_json_response(stream, 400, r#"{"ok":false,"error":"目标路径不是目录"}"#).await;
            return;
        }
        Err(_) => {
            let _ = write_json_response(stream, 404, r#"{"ok":false,"error":"目录不存在"}"#).await;
            return;
        }
    };
    let _ = meta;

    let clean_path = normalize_api_dir_path(&path_param);
    let mut rd = match fs::read_dir(&resolved).await {
        Ok(r) => r,
        Err(e) => {
            let body = serde_json::json!({ "ok": false, "error": format!("读取目录失败: {e}") }).to_string();
            let _ = write_json_response(stream, 500, &body).await;
            return;
        }
    };

    let mut entries = Vec::new();
    while let Ok(Some(ent)) = rd.next_entry().await {
        let name = ent.file_name().to_string_lossy().to_string();
        if !show_hidden && name.starts_with('.') {
            continue;
        }
        let Ok(emeta) = ent.metadata().await else {
            continue;
        };
        let is_dir = emeta.is_dir();
        let size = if is_dir { 0 } else { emeta.len() };
        let modified = emeta.modified().ok();
        let modified_ms = modified
            .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let entry_path = if clean_path == "/" {
            format!("/{name}")
        } else {
            format!("{clean_path}/{name}")
        };
        let (kind, type_label) = file_badge_kind(&name, is_dir);
        let preview = preview_kind(&name, is_dir).map(str::to_string);
        let mime = if is_dir {
            None
        } else {
            Some(guess_mime_type(Path::new(&name)).to_string())
        };

        entries.push(LanApiFileEntry {
            name,
            path: entry_path,
            is_dir,
            kind: kind.to_string(),
            type_label: type_label.to_string(),
            mime,
            size,
            size_text: if is_dir {
                "—".to_string()
            } else {
                format_bytes(size)
            },
            modified_ms,
            modified_text: format_modified(modified),
            preview,
        });
    }

    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    let resp = LanApiFilesResponse {
        ok: true,
        parent_path: compute_parent_path(&clean_path),
        path: clean_path.clone(),
        allow_upload,
        show_hidden,
        entries,
    };
    let json = serde_json::to_string(&resp).unwrap_or_else(|_| r#"{"ok":false,"error":"序列化目录失败"}"#.to_string());
    let _ = write_json_response(stream, 200, &json).await;
    record_log_with(
        &ctx.runtime,
        ctx.app.as_ref(),
        client_ip,
        "GET",
        "/api/v1/files",
        200,
        Some(clean_path),
    );
}

async fn handle_api_download(
    stream: &mut TcpStream,
    req: &HttpRequestHead,
    show_hidden: bool,
    client_ip: &str,
    ctx: &ConnectionContext,
) {
    let head_only = req.method == "HEAD";
    let Some(path_param) = req.query.get("path").cloned().filter(|p| !p.trim().is_empty()) else {
        let _ = write_json_response(stream, 400, r#"{"ok":false,"error":"缺少 path 参数"}"#).await;
        return;
    };

    let resolved = match resolve_safe_path(&ctx.canonical_root, &path_param, show_hidden).await {
        Ok(p) => p,
        Err(status) => {
            let msg = match status {
                403 => "无权访问该文件",
                404 => "文件不存在",
                _ => "路径参数不合法",
            };
            let body = serde_json::json!({ "ok": false, "error": msg }).to_string();
            let _ = write_json_response(stream, status, &body).await;
            record_log_with(&ctx.runtime, ctx.app.as_ref(), client_ip, &req.method, "/api/v1/download", status, Some(path_param));
            return;
        }
    };

    let meta = match fs::metadata(&resolved).await {
        Ok(m) if m.is_file() => m,
        Ok(_) => {
            let _ = write_json_response(stream, 400, r#"{"ok":false,"error":"目标不是文件"}"#).await;
            return;
        }
        Err(_) => {
            let _ = write_json_response(stream, 404, r#"{"ok":false,"error":"文件不存在"}"#).await;
            return;
        }
    };

    let force_download = req
        .query
        .get("download")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false);

    let status = serve_file(stream, &resolved, &req.headers, force_download, head_only).await;
    record_log_with(
        &ctx.runtime,
        ctx.app.as_ref(),
        client_ip,
        &req.method,
        "/api/v1/download",
        status,
        Some(format!("{} · {}", path_param, format_bytes(meta.len()))),
    );
}

async fn handle_api_sync_accounts(
    stream: &mut TcpStream,
    req: &HttpRequestHead,
    device_id: &str,
    device_name: &str,
    client_ip: &str,
    ctx: &ConnectionContext,
) {
    let body_bytes = match read_bounded_body(stream, req, MAX_SYNC_BODY_BYTES).await {
        Ok(b) => b,
        Err((status, msg)) => {
            let body = serde_json::json!({
                "ok": false,
                "error": msg,
                "code": "sync_confirmation_required",
            })
            .to_string();
            let _ = write_json_response(stream, status, &body).await;
            record_log_with(
                &ctx.runtime,
                ctx.app.as_ref(),
                client_ip,
                "SYNC",
                "/api/v1/sync/accounts",
                status,
                Some(msg),
            );
            return;
        }
    };

    let sync_req: AccountSyncRequest = match serde_json::from_slice(&body_bytes) {
        Ok(r) => r,
        Err(_) => {
            let body = serde_json::json!({
                "ok": false,
                "error": "需要 Mac 端确认账号同步授权（请求格式无效）",
                "code": "sync_confirmation_required",
            })
            .to_string();
            let _ = write_json_response(stream, 403, &body).await;
            record_log_with(
                &ctx.runtime,
                ctx.app.as_ref(),
                client_ip,
                "SYNC",
                "/api/v1/sync/accounts",
                403,
                Some("缺少同步授权载荷".to_string()),
            );
            return;
        }
    };

    // Load Mac vault snapshot on blocking pool so Keychain / disk I/O never blocks Tokio workers.
    let loader = Arc::clone(&ctx.snapshot_loader);
    let vault_res = tokio::task::spawn_blocking(move || loader())
        .await
        .map_err(|e| format!("读取账号快照任务异常: {e}"))
        .and_then(|r| r);

    let (accounts, secrets) = match vault_res {
        Ok(v) => v,
        Err(err) => {
            let body = serde_json::json!({
                "ok": false,
                "error": format!("Mac 读取 Google 账号保险箱失败: {err}"),
                "code": "vault_read_failed",
            })
            .to_string();
            let _ = write_json_response(stream, 500, &body).await;
            record_log_with(
                &ctx.runtime,
                ctx.app.as_ref(),
                client_ip,
                "SYNC",
                "/api/v1/sync/accounts",
                500,
                Some(err),
            );
            return;
        }
    };

    let (mac_fingerprint, mac_name) = ctx
        .pairing
        .read()
        .map(|g| (g.mac_fingerprint.clone(), g.mac_name.clone()))
        .unwrap_or_else(|_| ("unknown".to_string(), "OpenBox Mac".to_string()));

    let snapshot = AccountSyncSnapshot {
        version: ACCOUNT_SYNC_SNAPSHOT_VERSION,
        synced_at: Utc::now().to_rfc3339(),
        mac_fingerprint,
        mac_name,
        accounts,
        secrets,
    };
    let account_count = snapshot.accounts.len();

    let result = match ctx.pairing.write() {
        Ok(mut guard) => guard.redeem_account_sync(device_id, &sync_req, &snapshot, Instant::now()),
        Err(_) => Err((500u16, "内部状态锁异常".to_string(), "internal_error")),
    };

    match result {
        Ok(resp) => {
            let json = serde_json::to_string(&resp)
                .unwrap_or_else(|_| r#"{"ok":false,"error":"序列化同步响应失败"}"#.to_string());
            let _ = write_json_response(stream, 200, &json).await;
            record_log_with(
                &ctx.runtime,
                ctx.app.as_ref(),
                client_ip,
                "SYNC",
                "/api/v1/sync/accounts",
                200,
                Some(format!("已加密同步 {account_count} 个账号 → {device_name}")),
            );
            if let Some(app_handle) = ctx.app.as_ref() {
                if let Ok(guard) = ctx.runtime.read() {
                    let status_snapshot = guard.snapshot();
                    let _ = app_handle.emit("lan-server-status-changed", &status_snapshot);
                }
            }
        }
        Err((status, msg, code)) => {
            let body = serde_json::json!({
                "ok": false,
                "error": msg,
                "code": code,
            })
            .to_string();
            let _ = write_json_response(stream, status, &body).await;
            record_log_with(
                &ctx.runtime,
                ctx.app.as_ref(),
                client_ip,
                "SYNC",
                "/api/v1/sync/accounts",
                status,
                Some(format!("{device_name}: {msg}")),
            );
        }
    }
}

async fn handle_connection(
    mut stream: TcpStream,
    peer_addr: SocketAddr,
    ctx: ConnectionContext,
) {
    let client_ip = peer_addr.ip().to_string();
    let req = match read_http_request(&mut stream).await {
        Ok(r) => r,
        Err(status) => {
            let _ = write_simple_response(&mut stream, status, "text/plain; charset=utf-8", "Bad Request", false).await;
            return;
        }
    };

    let (show_hidden, serve_index, allow_upload) = ctx
        .runtime
        .read()
        .map(|g| (g.config.show_hidden, g.config.serve_index, g.config.allow_upload))
        .unwrap_or((false, false, false));

    let decoded_path = match percent_decode(&req.raw_path) {
        Ok(p) => p,
        Err(_) => {
            let _ = write_simple_response(&mut stream, 400, "text/plain; charset=utf-8", "Invalid URL encoding", false).await;
            record_log_with(&ctx.runtime, ctx.app.as_ref(), &client_ip, &req.method, &req.raw_path, 400, Some("非法 URL 编码".to_string()));
            return;
        }
    };

    if req.method == "OPTIONS" {
        let resp = "HTTP/1.1 204 No Content\r\nAllow: GET, HEAD, POST, OPTIONS\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
        let _ = stream.write_all(resp.as_bytes()).await;
        return;
    }

    // Pairing endpoint is authenticated by the 60s single-use pair_id + HMAC(pair_secret) proof.
    if req.method == "POST" && decoded_path == "/api/v1/pair" {
        handle_pair_endpoint(&mut stream, &req, &client_ip, &ctx).await;
        return;
    }

    // Unified access control:
    // 1. Paired device Bearer / X-OpenBox-Token header (verified against paired_devices.json hashes)
    // 2. Existing browser `?t=` query param or per-port HttpOnly cookie
    let cookie_name = token_cookie_name(ctx.port);
    let bearer_header = extract_bearer_or_header_token(&req.headers);

    let (auth_ctx, query_ok, cookie_ok) = if let Some(ref bearer_tok) = bearer_header {
        let verified = ctx
            .pairing
            .write()
            .ok()
            .and_then(|mut g| g.verify_device_token(bearer_tok, &client_ip));
        match verified {
            Some((device_id, device_name)) => (
                AuthContext::PairedDevice {
                    device_id,
                    device_name,
                },
                false,
                false,
            ),
            None => {
                let _ = write_json_response(
                    &mut stream,
                    401,
                    r#"{"ok":false,"error":"设备授权已失效或已被撤销，请重新扫码配对","code":"unauthorized"}"#,
                )
                .await;
                record_log_with(
                    &ctx.runtime,
                    ctx.app.as_ref(),
                    &client_ip,
                    &req.method,
                    &decoded_path,
                    401,
                    Some("设备令牌无效或已撤销".to_string()),
                );
                return;
            }
        }
    } else {
        let cookie_ok = cookie_value(&req.headers, &cookie_name)
            .map(|v| tokens_match(&ctx.access_token, v))
            .unwrap_or(false);
        let query_ok = req
            .query
            .get("t")
            .map(|v| tokens_match(&ctx.access_token, v))
            .unwrap_or(false);
        if !cookie_ok && !query_ok {
            if decoded_path.starts_with("/api/") {
                let _ = write_json_response(
                    &mut stream,
                    401,
                    r#"{"ok":false,"error":"未授权访问，请先配对设备","code":"unauthorized"}"#,
                )
                .await;
            } else {
                let _ = write_simple_response(
                    &mut stream,
                    401,
                    "text/html; charset=utf-8",
                    UNAUTHORIZED_HTML,
                    req.method == "HEAD",
                )
                .await;
            }
            if decoded_path != "/favicon.ico" {
                record_log_with(
                    &ctx.runtime,
                    ctx.app.as_ref(),
                    &client_ip,
                    &req.method,
                    &decoded_path,
                    401,
                    Some("缺少或错误的访问码".to_string()),
                );
            }
            return;
        }
        (AuthContext::BrowserToken, query_ok, cookie_ok)
    };

    // First browser visit with a valid `?t=` on a page: store the cookie and drop the token from the URL.
    if query_ok && !cookie_ok && req.method == "GET" && decoded_path.ends_with('/') {
        let location = percent_encode_path(&decoded_path);
        let resp = format!(
            "HTTP/1.1 302 Found\r\nLocation: {location}\r\nSet-Cookie: {cookie_name}={}; Path=/; HttpOnly; SameSite=Lax\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            ctx.access_token
        );
        let _ = stream.write_all(resp.as_bytes()).await;
        return;
    }

    // Structured JSON API v1 endpoints
    if decoded_path == "/api/v1/status" && req.method == "GET" {
        let (mac_fingerprint, mac_name) = ctx
            .pairing
            .read()
            .map(|g| (g.mac_fingerprint.clone(), g.mac_name.clone()))
            .unwrap_or_else(|_| ("unknown".to_string(), "OpenBox Mac".to_string()));
        let (device_id, device_name) = match &auth_ctx {
            AuthContext::PairedDevice {
                device_id,
                device_name,
            } => (Some(device_id.clone()), Some(device_name.clone())),
            AuthContext::BrowserToken => (None, None),
        };
        let root_name = ctx
            .canonical_root
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "/".to_string());
        let resp = LanApiStatusResponse {
            ok: true,
            mac_fingerprint,
            mac_name,
            allow_upload,
            show_hidden,
            root_name,
            device_id,
            device_name,
            server_version: env!("CARGO_PKG_VERSION").to_string(),
        };
        let json = serde_json::to_string(&resp).unwrap_or_else(|_| r#"{"ok":false}"#.to_string());
        let _ = write_json_response(&mut stream, 200, &json).await;
        return;
    }

    if decoded_path == "/api/v1/sync/accounts" {
        if req.method != "POST" {
            let _ = write_json_response(
                &mut stream,
                405,
                r#"{"ok":false,"error":"仅支持 POST 请求","code":"method_not_allowed"}"#,
            )
            .await;
            return;
        }
        match &auth_ctx {
            AuthContext::PairedDevice {
                device_id,
                device_name,
            } => {
                handle_api_sync_accounts(&mut stream, &req, device_id, device_name, &client_ip, &ctx)
                    .await;
            }
            AuthContext::BrowserToken => {
                let _ = write_json_response(
                    &mut stream,
                    403,
                    r#"{"ok":false,"error":"局域网网页访问码无权同步 Google 账号凭据","code":"forbidden"}"#,
                )
                .await;
                record_log_with(
                    &ctx.runtime,
                    ctx.app.as_ref(),
                    &client_ip,
                    "SYNC",
                    "/api/v1/sync/accounts",
                    403,
                    Some("拒绝网页访问码拉取账号凭据".to_string()),
                );
            }
        }
        return;
    }

    if decoded_path == "/api/v1/files" && req.method == "GET" {
        handle_api_list_files(&mut stream, &req, show_hidden, allow_upload, &client_ip, &ctx).await;
        return;
    }

    if decoded_path == "/api/v1/download" && (req.method == "GET" || req.method == "HEAD") {
        handle_api_download(&mut stream, &req, show_hidden, &client_ip, &ctx).await;
        return;
    }

    if req.method == "POST" && (decoded_path == "/__openbox_upload" || decoded_path == "/api/v1/upload") {
        handle_upload(
            &mut stream,
            &req,
            &ctx.canonical_root,
            show_hidden,
            allow_upload,
            &client_ip,
            &ctx,
        )
        .await;
        return;
    }

    // Handle mkdir endpoint
    if req.method == "POST" && decoded_path == "/__openbox_mkdir" {
        handle_mkdir(
            &mut stream,
            &req,
            &ctx.canonical_root,
            show_hidden,
            allow_upload,
            &client_ip,
            &ctx,
        )
        .await;
        return;
    }

    // Handle LAN quick-transfer notes endpoints (both legacy browser path and structured /api/v1/notes)
    if decoded_path == "/__openbox_notes" || decoded_path == "/api/v1/notes" {
        if req.method == "GET" {
            let notes = ctx
                .runtime
                .read()
                .map(|g| g.notes.iter().cloned().collect::<Vec<_>>())
                .unwrap_or_default();
            let body = serde_json::json!({ "ok": true, "notes": notes }).to_string();
            let _ = write_json_response(&mut stream, 200, &body).await;
            return;
        }
        if req.method == "POST" {
            let default_sender = match &auth_ctx {
                AuthContext::PairedDevice { device_name, .. } => device_name.as_str(),
                AuthContext::BrowserToken => client_ip.as_str(),
            };
            handle_post_note(&mut stream, &req, &client_ip, default_sender, &decoded_path, &ctx).await;
            return;
        }
    }

    if req.method != "GET" && req.method != "HEAD" {
        let _ = write_simple_response(&mut stream, 405, "text/plain; charset=utf-8", "Method Not Allowed", false).await;
        record_log_with(&ctx.runtime, ctx.app.as_ref(), &client_ip, &req.method, &decoded_path, 405, None);
        return;
    }

    let head_only = req.method == "HEAD";

    // Resolve safe filesystem path
    let resolved = match resolve_safe_path(&ctx.canonical_root, &decoded_path, show_hidden).await {
        Ok(p) => p,
        Err(status) => {
            let msg = match status {
                403 => "403 Forbidden",
                404 => "404 Not Found",
                _ => "400 Bad Request",
            };
            let _ = write_simple_response(&mut stream, status, "text/plain; charset=utf-8", msg, head_only).await;
            if decoded_path != "/favicon.ico" {
                record_log_with(&ctx.runtime, ctx.app.as_ref(), &client_ip, &req.method, &decoded_path, status, None);
            }
            return;
        }
    };

    let meta = match fs::metadata(&resolved).await {
        Ok(m) => m,
        Err(_) => {
            let _ = write_simple_response(&mut stream, 404, "text/plain; charset=utf-8", "404 Not Found", head_only).await;
            record_log_with(&ctx.runtime, ctx.app.as_ref(), &client_ip, &req.method, &decoded_path, 404, None);
            return;
        }
    };

    if meta.is_dir() {
        // Redirect /foo -> /foo/ so relative links work properly
        if !decoded_path.ends_with('/') {
            let location = format!("{}/", percent_encode_path(&decoded_path));
            let resp = format!(
                "HTTP/1.1 302 Found\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            );
            let _ = stream.write_all(resp.as_bytes()).await;
            return;
        }

        // Optional index.html rendering
        if serve_index {
            let index_candidate = resolved.join("index.html");
            if let Ok(canon_idx) = fs::canonicalize(&index_candidate).await {
                if canon_idx.starts_with(&ctx.canonical_root) && canon_idx.is_file() {
                    let status = serve_file(
                        &mut stream,
                        &canon_idx,
                        &req.headers,
                        false,
                        head_only,
                    )
                    .await;
                    record_log_with(
                        &ctx.runtime,
                        ctx.app.as_ref(),
                        &client_ip,
                        &req.method,
                        &decoded_path,
                        status,
                        Some("index.html".to_string()),
                    );
                    return;
                }
            }
        }

        match render_directory_html(&resolved, &decoded_path, show_hidden, allow_upload, &ctx.access_token).await {
            Ok(html) => {
                let _ = write_simple_response(
                    &mut stream,
                    200,
                    "text/html; charset=utf-8",
                    &html,
                    head_only,
                )
                .await;
                record_log_with(&ctx.runtime, ctx.app.as_ref(), &client_ip, &req.method, &decoded_path, 200, Some("目录浏览".to_string()));
            }
            Err(e) => {
                let _ = write_simple_response(
                    &mut stream,
                    500,
                    "text/plain; charset=utf-8",
                    &format!("读取目录失败: {e}"),
                    head_only,
                )
                .await;
                record_log_with(&ctx.runtime, ctx.app.as_ref(), &client_ip, &req.method, &decoded_path, 500, Some(e));
            }
        }
        return;
    }

    if meta.is_file() {
        let force_download = req
            .query
            .get("download")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false);
        let status = serve_file(
            &mut stream,
            &resolved,
            &req.headers,
            force_download,
            head_only,
        )
        .await;
        let detail = if force_download {
            Some(format!("下载 · {}", format_bytes(meta.len())))
        } else {
            Some(format_bytes(meta.len()))
        };
        record_log_with(&ctx.runtime, ctx.app.as_ref(), &client_ip, &req.method, &decoded_path, status, detail);
    } else {
        let _ = write_simple_response(&mut stream, 404, "text/plain; charset=utf-8", "Not a file", head_only).await;
    }
}

async fn handle_upload(
    stream: &mut TcpStream,
    req: &HttpRequestHead,
    canonical_root: &Path,
    show_hidden: bool,
    allow_upload: bool,
    client_ip: &str,
    ctx: &ConnectionContext,
) {
    if !allow_upload {
        let _ = write_json_response(stream, 403, r#"{"ok":false,"error":"当前服务器为只读模式，未开启上传"}"#).await;
        record_log_with(&ctx.runtime, ctx.app.as_ref(), client_ip, "POST", &req.raw_path, 403, Some("只读拒绝".to_string()));
        return;
    }

    let content_length: u64 = match req.headers.get("content-length").and_then(|v| v.parse::<u64>().ok()) {
        Some(n) if n <= MAX_UPLOAD_BYTES => n,
        Some(_) => {
            let _ = write_json_response(stream, 413, r#"{"ok":false,"error":"文件大小超过单文件上限 (10 GB)"}"#).await;
            record_log_with(&ctx.runtime, ctx.app.as_ref(), client_ip, "POST", &req.raw_path, 413, Some("文件过大".to_string()));
            return;
        }
        None => {
            let _ = write_json_response(stream, 411, r#"{"ok":false,"error":"缺少 Content-Length 请求头"}"#).await;
            return;
        }
    };

    let dir_param = req
        .query
        .get("dir")
        .cloned()
        .or_else(|| req.headers.get("x-target-dir").cloned())
        .unwrap_or_else(|| "/".to_string());
    let raw_name = req
        .query
        .get("name")
        .cloned()
        .or_else(|| req.headers.get("x-file-name").cloned())
        .unwrap_or_default();
    let filename = raw_name.trim().to_string();

    if filename.is_empty()
        || filename == "."
        || filename == ".."
        || filename.contains('/')
        || filename.contains('\\')
        || filename.contains('\0')
        || (!show_hidden && filename.starts_with('.'))
    {
        let _ = write_json_response(stream, 400, r#"{"ok":false,"error":"文件名不合法"}"#).await;
        record_log_with(&ctx.runtime, ctx.app.as_ref(), client_ip, "POST", &dir_param, 400, Some("非法文件名".to_string()));
        return;
    }

    let target_dir = match resolve_safe_path(canonical_root, &dir_param, show_hidden).await {
        Ok(p) if p.is_dir() => p,
        Ok(_) => {
            let _ = write_json_response(stream, 400, r#"{"ok":false,"error":"目标路径不是目录"}"#).await;
            return;
        }
        Err(status) => {
            let _ = write_json_response(stream, status, r#"{"ok":false,"error":"目标目录不可访问"}"#).await;
            return;
        }
    };

    let final_path = choose_non_colliding_path(&target_dir, &filename);
    let final_name = final_path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| filename.clone());

    let mut file = match File::create(&final_path).await {
        Ok(f) => f,
        Err(e) => {
            let body = serde_json::json!({ "ok": false, "error": format!("创建文件失败: {e}") }).to_string();
            let _ = write_json_response(stream, 500, &body).await;
            return;
        }
    };

    let mut written: u64 = 0;
    let initial_take = (req.leftover.len() as u64).min(content_length) as usize;
    if initial_take > 0 {
        if let Err(e) = file.write_all(&req.leftover[..initial_take]).await {
            let _ = fs::remove_file(&final_path).await;
            let body = serde_json::json!({ "ok": false, "error": format!("写入失败: {e}") }).to_string();
            let _ = write_json_response(stream, 500, &body).await;
            return;
        }
        written += initial_take as u64;
    }

    let mut buf = vec![0u8; STREAM_CHUNK_SIZE];
    while written < content_length {
        let to_read = ((content_length - written) as usize).min(buf.len());
        match tokio::time::timeout(Duration::from_secs(60), stream.read(&mut buf[..to_read])).await {
            Ok(Ok(0)) => {
                let _ = fs::remove_file(&final_path).await;
                let _ = write_json_response(stream, 400, r#"{"ok":false,"error":"上传连接中断"}"#).await;
                record_log_with(&ctx.runtime, ctx.app.as_ref(), client_ip, "UPLOAD", &final_name, 400, Some("传输中断".to_string()));
                return;
            }
            Ok(Ok(n)) => {
                if let Err(e) = file.write_all(&buf[..n]).await {
                    let _ = fs::remove_file(&final_path).await;
                    let body = serde_json::json!({ "ok": false, "error": format!("写入磁盘失败: {e}") }).to_string();
                    let _ = write_json_response(stream, 500, &body).await;
                    return;
                }
                written += n as u64;
            }
            Ok(Err(_)) | Err(_) => {
                let _ = fs::remove_file(&final_path).await;
                record_log_with(&ctx.runtime, ctx.app.as_ref(), client_ip, "UPLOAD", &final_name, 408, Some("上传超时".to_string()));
                return;
            }
        }
    }

    let _ = file.flush().await;

    let clean_dir = normalize_api_dir_path(&dir_param);
    let display_path = if clean_dir == "/" {
        format!("/{final_name}")
    } else {
        format!("{clean_dir}/{final_name}")
    };
    record_log_with(
        &ctx.runtime,
        ctx.app.as_ref(),
        client_ip,
        "UPLOAD",
        &display_path,
        200,
        Some(format!("已保存 · {}", format_bytes(written))),
    );

    let resp = LanApiUploadResponse {
        ok: true,
        filename: final_name,
        path: display_path,
        size: written,
    };
    let body = serde_json::to_string(&resp).unwrap_or_else(|_| r#"{"ok":true}"#.to_string());
    let _ = write_json_response(stream, 200, &body).await;
}

async fn handle_mkdir(
    stream: &mut TcpStream,
    req: &HttpRequestHead,
    canonical_root: &Path,
    show_hidden: bool,
    allow_upload: bool,
    client_ip: &str,
    ctx: &ConnectionContext,
) {
    if !allow_upload {
        let _ = write_json_response(stream, 403, r#"{"ok":false,"error":"当前服务器为只读模式，未开启写入"}"#).await;
        record_log_with(&ctx.runtime, ctx.app.as_ref(), client_ip, "MKDIR", "/__openbox_mkdir", 403, Some("只读拒绝".to_string()));
        return;
    }

    let dir_param = req.query.get("dir").cloned().unwrap_or_else(|| "/".to_string());
    let name = req.query.get("name").cloned().unwrap_or_default().trim().to_string();
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.contains('/')
        || name.contains('\\')
        || name.contains('\0')
        || (!show_hidden && name.starts_with('.'))
    {
        let _ = write_json_response(stream, 400, r#"{"ok":false,"error":"文件夹名称不合法"}"#).await;
        return;
    }

    let target_dir = match resolve_safe_path(canonical_root, &dir_param, show_hidden).await {
        Ok(p) if p.is_dir() => p,
        Ok(_) => {
            let _ = write_json_response(stream, 400, r#"{"ok":false,"error":"目标路径不是目录"}"#).await;
            return;
        }
        Err(status) => {
            let _ = write_json_response(stream, status, r#"{"ok":false,"error":"目标目录不可访问"}"#).await;
            return;
        }
    };

    let new_dir = target_dir.join(&name);
    if new_dir.exists() {
        let _ = write_json_response(stream, 409, r#"{"ok":false,"error":"同名文件夹或文件已存在"}"#).await;
        return;
    }

    match fs::create_dir(&new_dir).await {
        Ok(_) => {
            let display_path = if dir_param.ends_with('/') {
                format!("{dir_param}{name}/")
            } else {
                format!("{dir_param}/{name}/")
            };
            record_log_with(&ctx.runtime, ctx.app.as_ref(), client_ip, "MKDIR", &display_path, 200, Some("新建目录".to_string()));
            let body = serde_json::json!({ "ok": true, "name": name }).to_string();
            let _ = write_json_response(stream, 200, &body).await;
        }
        Err(e) => {
            let body = serde_json::json!({ "ok": false, "error": format!("创建目录失败: {e}") }).to_string();
            let _ = write_json_response(stream, 500, &body).await;
        }
    }
}

#[derive(Deserialize)]
struct PostNotePayload {
    text: String,
    #[serde(default)]
    sender: Option<String>,
}

async fn handle_post_note(
    stream: &mut TcpStream,
    req: &HttpRequestHead,
    client_ip: &str,
    default_sender: &str,
    endpoint_path: &str,
    ctx: &ConnectionContext,
) {
    let body_bytes = match read_bounded_body(stream, req, MAX_NOTE_BODY_BYTES).await {
        Ok(b) => b,
        Err((status, msg)) => {
            let body = serde_json::json!({ "ok": false, "error": msg }).to_string();
            let _ = write_json_response(stream, status, &body).await;
            return;
        }
    };

    let payload: PostNotePayload = match serde_json::from_slice(&body_bytes) {
        Ok(p) => p,
        Err(_) => {
            let _ = write_json_response(stream, 400, r#"{"ok":false,"error":"JSON 格式错误"}"#).await;
            return;
        }
    };

    let sender = payload
        .sender
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(default_sender);

    match push_note_into(&ctx.runtime, ctx.app.as_ref(), sender, payload.text) {
        Ok(note) => {
            record_log_with(
                &ctx.runtime,
                ctx.app.as_ref(),
                client_ip,
                "NOTE",
                endpoint_path,
                200,
                Some(format!("{} 字符", note.text.chars().count())),
            );
            let body = serde_json::json!({ "ok": true, "note": note }).to_string();
            let _ = write_json_response(stream, 200, &body).await;
        }
        Err(msg) => {
            let body = serde_json::json!({ "ok": false, "error": msg }).to_string();
            let _ = write_json_response(stream, 400, &body).await;
        }
    }
}

fn choose_non_colliding_path(dir: &Path, filename: &str) -> PathBuf {
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let path = Path::new(filename);
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| filename.to_string());
    let ext = path
        .extension()
        .map(|s| format!(".{}", s.to_string_lossy()))
        .unwrap_or_default();
    for i in 1..1000 {
        let alt = dir.join(format!("{stem} ({i}){ext}"));
        if !alt.exists() {
            return alt;
        }
    }
    dir.join(format!("{stem}-{}{ext}", Local::now().timestamp()))
}

async fn serve_file(
    stream: &mut TcpStream,
    file_path: &Path,
    headers: &HashMap<String, String>,
    force_download: bool,
    head_only: bool,
) -> u16 {
    let mut file = match File::open(file_path).await {
        Ok(f) => f,
        Err(_) => {
            let _ = write_simple_response(stream, 404, "text/plain; charset=utf-8", "404 Not Found", head_only).await;
            return 404;
        }
    };
    let meta = match file.metadata().await {
        Ok(m) => m,
        Err(_) => {
            let _ = write_simple_response(stream, 500, "text/plain; charset=utf-8", "Read metadata failed", head_only).await;
            return 500;
        }
    };
    let total_len = meta.len();
    let mime = guess_mime_type(file_path);

    let disposition_header = if force_download {
        let name = file_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "download".to_string());
        let encoded = percent_encode_component(&name);
        format!("Content-Disposition: attachment; filename*=UTF-8''{encoded}\r\n")
    } else {
        String::new()
    };

    let range_spec = headers
        .get("range")
        .and_then(|v| parse_range_header(v, total_len));

    let (status_code, status_text, start, end, content_range_header) = match (headers.contains_key("range"), range_spec) {
        (true, Some((s, e))) => (
            206u16,
            "Partial Content",
            s,
            e,
            format!("Content-Range: bytes {s}-{e}/{total_len}\r\n"),
        ),
        (true, None) if total_len > 0 => {
            let resp = format!(
                "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{total_len}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            );
            let _ = stream.write_all(resp.as_bytes()).await;
            return 416;
        }
        _ => (
            200u16,
            "OK",
            0u64,
            total_len.saturating_sub(1),
            String::new(),
        ),
    };

    let content_len = if total_len == 0 {
        0
    } else {
        end.saturating_sub(start) + 1
    };

    let header_block = format!(
        "HTTP/1.1 {status_code} {status_text}\r\n\
         Content-Type: {mime}\r\n\
         Content-Length: {content_len}\r\n\
         Accept-Ranges: bytes\r\n\
         Cache-Control: no-cache\r\n\
         {content_range_header}{disposition_header}Connection: close\r\n\r\n"
    );

    if stream.write_all(header_block.as_bytes()).await.is_err() {
        return status_code;
    }

    if head_only || content_len == 0 {
        let _ = stream.flush().await;
        return status_code;
    }

    if start > 0 && file.seek(SeekFrom::Start(start)).await.is_err() {
        return 500;
    }

    let mut remaining = content_len;
    let mut buf = vec![0u8; STREAM_CHUNK_SIZE];
    while remaining > 0 {
        let to_read = (remaining as usize).min(buf.len());
        match file.read(&mut buf[..to_read]).await {
            Ok(0) => break,
            Ok(n) => {
                if stream.write_all(&buf[..n]).await.is_err() {
                    break;
                }
                remaining -= n as u64;
            }
            Err(_) => break,
        }
    }
    let _ = stream.flush().await;
    status_code
}

async fn write_simple_response(
    stream: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &str,
    head_only: bool,
) -> std::io::Result<()> {
    let reason = status_reason(status);
    let bytes = body.as_bytes();
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\n\
         Content-Type: {content_type}\r\n\
         Content-Length: {}\r\n\
         Cache-Control: no-cache\r\n\
         Connection: close\r\n\r\n",
        bytes.len()
    );
    stream.write_all(header.as_bytes()).await?;
    if !head_only {
        stream.write_all(bytes).await?;
    }
    stream.flush().await
}

async fn write_json_response(stream: &mut TcpStream, status: u16, json: &str) -> std::io::Result<()> {
    write_simple_response(stream, status, "application/json; charset=utf-8", json, false).await
}

fn status_reason(code: u16) -> &'static str {
    match code {
        200 => "OK",
        204 => "No Content",
        206 => "Partial Content",
        302 => "Found",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        408 => "Request Timeout",
        409 => "Conflict",
        410 => "Gone",
        411 => "Length Required",
        413 => "Payload Too Large",
        416 => "Range Not Satisfiable",
        431 => "Request Header Fields Too Large",
        _ => "Internal Server Error",
    }
}

async fn resolve_safe_path(
    canonical_root: &Path,
    decoded_url_path: &str,
    show_hidden: bool,
) -> Result<PathBuf, u16> {
    if decoded_url_path.contains('\0') || decoded_url_path.contains('\\') {
        return Err(400);
    }

    let mut rel = PathBuf::new();
    for seg in decoded_url_path.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            return Err(403);
        }
        if !show_hidden && seg.starts_with('.') {
            return Err(403);
        }
        rel.push(seg);
    }

    let candidate = canonical_root.join(&rel);
    let resolved = fs::canonicalize(&candidate).await.map_err(|_| 404u16)?;
    if !resolved.starts_with(canonical_root) {
        return Err(403);
    }
    Ok(resolved)
}

fn parse_range_header(header_val: &str, total_len: u64) -> Option<(u64, u64)> {
    if total_len == 0 {
        return None;
    }
    let spec = header_val.trim().strip_prefix("bytes=")?;
    // Only handle single-range requests; ignore multi-range
    if spec.contains(',') {
        return None;
    }
    let (start_s, end_s) = spec.split_once('-')?;
    let start_s = start_s.trim();
    let end_s = end_s.trim();

    if start_s.is_empty() {
        // Suffix range: bytes=-500
        let suffix: u64 = end_s.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total_len.saturating_sub(suffix);
        return Some((start, total_len - 1));
    }

    let start: u64 = start_s.parse().ok()?;
    if start >= total_len {
        return None;
    }
    let end = if end_s.is_empty() {
        total_len - 1
    } else {
        let parsed: u64 = end_s.parse().ok()?;
        parsed.min(total_len - 1)
    };
    if start > end {
        return None;
    }
    Some((start, end))
}

fn percent_decode(input: &str) -> Result<String, ()> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err(());
            }
            let hi = hex_val(bytes[i + 1]).ok_or(())?;
            let lo = hex_val(bytes[i + 2]).ok_or(())?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| ())
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_encode_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        let safe = b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~');
        if safe {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn percent_encode_path(path: &str) -> String {
    path.split('/')
        .map(percent_encode_component)
        .collect::<Vec<_>>()
        .join("/")
}

fn html_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn format_bytes(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    if bytes < 1024 {
        return format!("{bytes} B");
    }
    let mut val = bytes as f64;
    let mut idx = 0;
    while val >= 1024.0 && idx < UNITS.len() - 1 {
        val /= 1024.0;
        idx += 1;
    }
    if val >= 100.0 {
        format!("{val:.0} {}", UNITS[idx])
    } else {
        format!("{val:.1} {}", UNITS[idx])
    }
}

fn format_modified(time: Option<SystemTime>) -> String {
    let Some(t) = time else {
        return "—".to_string();
    };
    let dt: DateTime<Local> = DateTime::from(t);
    dt.format("%Y-%m-%d %H:%M").to_string()
}

fn guess_mime_type(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "xml" => "application/xml; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        "pdf" => "application/pdf",
        "txt" | "log" | "md" | "markdown" | "csv" | "yaml" | "yml" | "toml" | "ini" | "conf"
        | "rs" | "ts" | "tsx" | "jsx" | "py" | "go" | "java" | "c" | "cpp" | "h" | "sh"
        | "zsh" | "swift" => "text/plain; charset=utf-8",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        "flac" => "audio/flac",
        "zip" => "application/zip",
        "gz" | "tgz" => "application/gzip",
        "tar" => "application/x-tar",
        "7z" => "application/x-7z-compressed",
        "rar" => "application/vnd.rar",
        "dmg" => "application/x-apple-diskimage",
        "pkg" => "application/octet-stream",
        "apk" => "application/vnd.android.package-archive",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

fn file_badge_kind(name: &str, is_dir: bool) -> (&'static str, &'static str) {
    if is_dir {
        return ("dir", "目录");
    }
    let ext = Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "avif" | "bmp" | "heic" => ("img", "图片"),
        "mp4" | "mov" | "webm" | "mkv" | "m4v" | "avi" => ("vid", "视频"),
        "mp3" | "wav" | "m4a" | "flac" | "ogg" | "aac" => ("aud", "音频"),
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "md" | "txt" => ("doc", "文档"),
        "zip" | "tar" | "gz" | "tgz" | "7z" | "rar" | "dmg" | "pkg" | "apk" => ("arc", "压缩/包"),
        "html" | "css" | "js" | "ts" | "tsx" | "jsx" | "json" | "rs" | "py" | "go" | "sh" | "yml" | "yaml" => ("code", "代码"),
        _ => ("file", "文件"),
    }
}

fn preview_kind(name: &str, is_dir: bool) -> Option<&'static str> {
    if is_dir {
        return None;
    }
    let ext = Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "avif" | "bmp" | "ico" => Some("image"),
        "mp4" | "m4v" | "webm" | "mov" => Some("video"),
        "mp3" | "wav" | "m4a" | "ogg" | "flac" | "aac" => Some("audio"),
        "pdf" => Some("pdf"),
        "txt" | "log" | "md" | "markdown" | "csv" | "json" | "xml" | "yaml" | "yml" | "toml"
        | "ini" | "conf" | "html" | "htm" | "css" | "js" | "mjs" | "ts" | "tsx" | "jsx" | "rs"
        | "py" | "go" | "java" | "c" | "cpp" | "h" | "sh" | "zsh" | "swift" | "sql" | "env" => {
            Some("text")
        }
        _ => None,
    }
}

fn escape_json_for_script(json: &str) -> String {
    json.replace("</", "<\\/")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029")
}

#[derive(Serialize)]
struct WebDirEntry {
    name: String,
    href: String,
    is_dir: bool,
    kind: &'static str,
    type_label: &'static str,
    size: u64,
    size_text: String,
    modified_ms: i64,
    modified_text: String,
    preview: Option<&'static str>,
}

#[derive(Serialize)]
struct DirectoryPageData {
    path: String,
    allow_upload: bool,
    show_hidden: bool,
    note_count: usize,
    access_token: String,
    entries: Vec<WebDirEntry>,
}

async fn render_directory_html(
    dir_path: &Path,
    url_path: &str,
    show_hidden: bool,
    allow_upload: bool,
    access_token: &str,
) -> Result<String, String> {
    let mut rd = fs::read_dir(dir_path)
        .await
        .map_err(|e| format!("无法读取目录: {e}"))?;

    let mut entries = Vec::new();
    while let Ok(Some(ent)) = rd.next_entry().await {
        let name = ent.file_name().to_string_lossy().to_string();
        if !show_hidden && name.starts_with('.') {
            continue;
        }
        let Ok(meta) = ent.metadata().await else {
            continue;
        };
        let is_dir = meta.is_dir();
        let size = if is_dir { 0 } else { meta.len() };
        let modified = meta.modified().ok();
        let modified_ms = modified
            .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let encoded = percent_encode_component(&name);
        let href = if is_dir {
            format!("{encoded}/")
        } else {
            encoded
        };
        let (kind, type_label) = file_badge_kind(&name, is_dir);
        let preview = preview_kind(&name, is_dir);

        entries.push(WebDirEntry {
            name,
            href,
            is_dir,
            kind,
            type_label,
            size,
            size_text: if is_dir {
                "—".to_string()
            } else {
                format_bytes(size)
            },
            modified_ms,
            modified_text: format_modified(modified),
            preview,
        });
    }

    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    let note_count = runtime_state()
        .read()
        .map(|g| g.notes.len())
        .unwrap_or(0);

    let data = DirectoryPageData {
        path: url_path.to_string(),
        allow_upload,
        show_hidden,
        note_count,
        access_token: access_token.to_string(),
        entries,
    };

    let raw_json = serde_json::to_string(&data).map_err(|e| e.to_string())?;
    let safe_json = escape_json_for_script(&raw_json);
    let title_path = html_escape(url_path);

    Ok(WEB_UI_TEMPLATE
        .replace("__OPENBOX_TITLE__", &title_path)
        .replace("__OPENBOX_DATA_JSON__", &safe_json))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_access_token_helpers() {
        let t = generate_access_token().unwrap();
        assert_eq!(t.len(), 24);
        assert!(t.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(t, generate_access_token().unwrap());

        assert!(tokens_match(&t, &t));
        assert!(!tokens_match(&t, &t[..23]));
        assert!(!tokens_match(&t, ""));

        let mut headers = HashMap::new();
        headers.insert(
            "cookie".to_string(),
            format!("foo=1; openbox_lan_t_8080={t}; bar=2"),
        );
        assert_eq!(cookie_value(&headers, "openbox_lan_t_8080"), Some(t.as_str()));
        assert_eq!(cookie_value(&headers, "openbox_lan_t_9090"), None);
    }

    #[test]
    fn test_percent_decode_utf8() {
        assert_eq!(percent_decode("/%E6%B5%8B%E8%AF%95%20file.txt").unwrap(), "/测试 file.txt");
        assert!(percent_decode("/bad%2").is_err());
    }

    #[test]
    fn test_parse_range_header() {
        assert_eq!(parse_range_header("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(parse_range_header("bytes=500-", 1000), Some((500, 999)));
        assert_eq!(parse_range_header("bytes=-200", 1000), Some((800, 999)));
        assert_eq!(parse_range_header("bytes=0-5000", 1000), Some((0, 999)));
        assert_eq!(parse_range_header("bytes=1000-1200", 1000), None);
        assert_eq!(parse_range_header("bytes=500-200", 1000), None);
    }

    #[test]
    fn test_escape_json_for_script_and_preview_kind() {
        assert_eq!(
            escape_json_for_script(r#"{"name":"</script><img/>"}"#),
            r#"{"name":"<\/script><img/>"}"#
        );
        assert_eq!(preview_kind("photo.webp", false), Some("image"));
        assert_eq!(preview_kind("clip.mp4", false), Some("video"));
        assert_eq!(preview_kind("README.md", false), Some("text"));
        assert_eq!(preview_kind("archive.zip", false), None);
        assert_eq!(preview_kind("photo.png", true), None);
    }

    #[tokio::test]
    async fn test_resolve_safe_path_blocks_traversal_and_hidden() {
        let tmp = std::env::temp_dir().join(format!("openbox_lan_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp).await;
        fs::create_dir_all(tmp.join("sub")).await.unwrap();
        fs::write(tmp.join("sub/hello.txt"), b"hi").await.unwrap();
        fs::write(tmp.join(".secret"), b"nope").await.unwrap();
        let root = fs::canonicalize(&tmp).await.unwrap();

        assert!(resolve_safe_path(&root, "/sub/hello.txt", false).await.is_ok());
        assert_eq!(resolve_safe_path(&root, "/../etc/passwd", false).await, Err(403));
        assert_eq!(resolve_safe_path(&root, "/.secret", false).await, Err(403));
        assert!(resolve_safe_path(&root, "/.secret", true).await.is_ok());

        let _ = fs::remove_dir_all(&tmp).await;
    }

    #[test]
    fn test_pairing_session_ttl_expiry_single_use_and_revocation() {
        use crate::commands::lan_protocol::{
            compute_pair_proof, decrypt_pair_response, parse_pairing_uri,
        };

        let tmp = std::env::temp_dir().join(format!("openbox_pair_unit_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let store_path = tmp.join("paired_devices.json");

        let mut state = PairingState::load(store_path.clone());
        let initial_fp = state.mac_fingerprint.clone();

        // 1. Expired session (TTL exceeded) -> 410 Gone
        let exp_session = state
            .create_session_with_ttl("127.0.0.1".to_string(), 8080, Duration::from_secs(1))
            .unwrap();
        let exp_uri = parse_pairing_uri(&exp_session.qr_payload).unwrap();
        let exp_req = PairRequest {
            pair_id: exp_uri.pair_id.clone(),
            device_name: "Pixel".to_string(),
            platform: "android".to_string(),
            client_nonce: "nonce-exp".to_string(),
            proof: compute_pair_proof(
                &exp_uri.pair_secret,
                &exp_uri.pair_id,
                "nonce-exp",
                "Pixel",
                "android",
            ),
        };
        let expired_err = state
            .complete_pairing(&exp_req, "127.0.0.1", Instant::now() + Duration::from_secs(5))
            .unwrap_err();
        assert_eq!(expired_err.0, 410);

        // 2. Valid session -> wrong proof rejected with 401
        let session = state
            .create_session_with_ttl("127.0.0.1".to_string(), 8080, Duration::from_secs(60))
            .unwrap();
        let uri = parse_pairing_uri(&session.qr_payload).unwrap();
        let bad_req = PairRequest {
            pair_id: uri.pair_id.clone(),
            device_name: "Pixel 9".to_string(),
            platform: "android".to_string(),
            client_nonce: "nonce-ok".to_string(),
            proof: "00".repeat(32),
        };
        let bad_err = state
            .complete_pairing(&bad_req, "127.0.0.1", Instant::now())
            .unwrap_err();
        assert_eq!(bad_err.0, 401);

        // 3. Valid proof -> AES-256-GCM encrypted response, decrypts to token & fingerprint
        let valid_req = PairRequest {
            pair_id: uri.pair_id.clone(),
            device_name: "Pixel 9".to_string(),
            platform: "android".to_string(),
            client_nonce: "nonce-ok".to_string(),
            proof: compute_pair_proof(
                &uri.pair_secret,
                &uri.pair_id,
                "nonce-ok",
                "Pixel 9",
                "android",
            ),
        };
        let (encrypted, record) = state
            .complete_pairing(&valid_req, "192.168.1.42", Instant::now())
            .unwrap();
        let secret = decrypt_pair_response(&uri.pair_secret, &uri.pair_id, "nonce-ok", &encrypted)
            .unwrap();
        assert_eq!(secret.device_id, record.id);
        assert_eq!(secret.mac_fingerprint, initial_fp);
        assert!(!secret.device_token.is_empty());

        // Plaintext token must never appear in paired_devices.json
        let disk_raw = std::fs::read_to_string(&store_path).unwrap();
        assert!(!disk_raw.contains(&secret.device_token));
        assert!(disk_raw.contains(&record.token_hash));

        // 4. Single-use anti-replay: submitting the same pair_id again returns 409 Conflict
        let replay_err = state
            .complete_pairing(&valid_req, "192.168.1.42", Instant::now())
            .unwrap_err();
        assert_eq!(replay_err.0, 409);

        // 5. Reload from disk preserves fingerprint & verifies device_token
        let mut reloaded = PairingState::load(store_path.clone());
        assert_eq!(reloaded.mac_fingerprint, initial_fp);
        let verified = reloaded.verify_device_token(&secret.device_token, "192.168.1.42");
        assert_eq!(verified, Some((record.id.clone(), "Pixel 9".to_string())));

        // 6. Revoke device -> token immediately rejected
        assert!(reloaded.revoke_device(&record.id).unwrap());
        assert!(reloaded
            .verify_device_token(&secret.device_token, "192.168.1.42")
            .is_none());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn test_http_end_to_end_pairing_json_api_browser_compat_and_revocation() {
        use crate::commands::mobile_client::{
            get_notes_with_config, list_files_with_config, pair_with_mac_to_path,
            send_note_with_config, upload_bytes_with_config,
        };

        let tmp = std::env::temp_dir().join(format!("openbox_e2e_lan_{}", uuid::Uuid::new_v4()));
        let share_dir = tmp.join("shared");
        fs::create_dir_all(share_dir.join("docs")).await.unwrap();
        fs::write(share_dir.join("hello.txt"), b"hello openbox").await.unwrap();
        fs::write(share_dir.join("docs/readme.md"), b"# Notes").await.unwrap();
        fs::write(share_dir.join(".secret"), b"hidden").await.unwrap();
        let canonical_root = fs::canonicalize(&share_dir).await.unwrap();

        let runtime = Arc::new(RwLock::new(ServerRuntime::new(LanServerConfig {
            root_dir: Some(canonical_root.to_string_lossy().to_string()),
            port: 0,
            show_hidden: false,
            serve_index: false,
            allow_upload: true,
        })));
        let pairing = Arc::new(RwLock::new(PairingState::load(
            tmp.join("paired_devices.json"),
        )));

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let access_token: Arc<str> = Arc::from("browser-test-token-123456");

        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let root_clone = canonical_root.clone();
        let tok_clone = access_token.clone();
        let rt_clone = runtime.clone();
        let pair_clone = pairing.clone();

        let server_task = tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => break,
                    res = listener.accept() => {
                        if let Ok((stream, peer)) = res {
                            let ctx = ConnectionContext {
                                canonical_root: root_clone.clone(),
                                access_token: tok_clone.clone(),
                                port,
                                app: None,
                                runtime: rt_clone.clone(),
                                pairing: pair_clone.clone(),
                                snapshot_loader: Arc::new(|| Ok((Vec::new(), HashMap::new()))),
                            };
                            tokio::spawn(async move {
                                handle_connection(stream, peer, ctx).await;
                            });
                        }
                    }
                }
            }
        });

        // Create pairing session and pair via mobile_client
        let session = pairing
            .write()
            .unwrap()
            .create_session_with_ttl("127.0.0.1".to_string(), port, Duration::from_secs(60))
            .unwrap();
        let mobile_store = tmp.join("mobile_paired_mac.json");
        let paired_cfg = pair_with_mac_to_path(
            &mobile_store,
            &session.qr_payload,
            Some("Galaxy S24".to_string()),
        )
        .await
        .unwrap();

        // Replay of the same QR payload must fail (409)
        let replay = pair_with_mac_to_path(&mobile_store, &session.qr_payload, None).await;
        assert!(replay.is_err());

        // List root directory via /api/v1/files
        let root_listing = list_files_with_config(&paired_cfg, "/").await.unwrap();
        assert!(root_listing.ok);
        assert_eq!(root_listing.path, "/");
        assert!(root_listing.parent_path.is_none());
        assert!(root_listing.entries.iter().any(|e| e.name == "docs" && e.is_dir));
        assert!(root_listing.entries.iter().any(|e| e.name == "hello.txt" && !e.is_dir));
        // Hidden file must not be listed
        assert!(!root_listing.entries.iter().any(|e| e.name == ".secret"));

        // Path traversal on /api/v1/files must fail
        assert!(list_files_with_config(&paired_cfg, "/../etc").await.is_err());

        // Upload file via /api/v1/upload
        let uploaded = upload_bytes_with_config(
            &paired_cfg,
            "/docs",
            "from-phone.txt",
            b"uploaded-from-android".to_vec(),
        )
        .await
        .unwrap();
        assert!(uploaded.ok);
        assert_eq!(uploaded.filename, "from-phone.txt");
        assert_eq!(
            fs::read(share_dir.join("docs/from-phone.txt")).await.unwrap(),
            b"uploaded-from-android"
        );

        // Download file via /api/v1/download with Bearer token
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let dl_resp = http
            .get(format!("http://127.0.0.1:{port}/api/v1/download?path=/hello.txt"))
            .bearer_auth(&paired_cfg.device_token)
            .send()
            .await
            .unwrap();
        assert_eq!(dl_resp.status(), 200);
        assert_eq!(dl_resp.bytes().await.unwrap().as_ref(), b"hello openbox");

        // Bidirectional notes via /api/v1/notes
        let sent_note = send_note_with_config(&paired_cfg, "验证码 654321").await.unwrap();
        assert_eq!(sent_note.sender, "Galaxy S24");
        assert_eq!(sent_note.text, "验证码 654321");

        let notes = get_notes_with_config(&paired_cfg).await.unwrap();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].text, "验证码 654321");

        // Browser auth (`?t=` + Cookie) regression check
        let browser_no_auth = http
            .get(format!("http://127.0.0.1:{port}/"))
            .send()
            .await
            .unwrap();
        assert_eq!(browser_no_auth.status(), 401);

        let browser_cookie = http
            .get(format!("http://127.0.0.1:{port}/__openbox_notes"))
            .header(
                "Cookie",
                format!("openbox_lan_t_{port}={access_token}"),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(browser_cookie.status(), 200);
        let browser_notes_json: serde_json::Value = browser_cookie.json().await.unwrap();
        assert_eq!(browser_notes_json["notes"][0]["text"], "验证码 654321");

        // Revoke device on Mac -> Bearer requests immediately return 401
        pairing
            .write()
            .unwrap()
            .revoke_device(&paired_cfg.device_id)
            .unwrap();
        let after_revoke = list_files_with_config(&paired_cfg, "/").await.unwrap_err();
        assert!(after_revoke.starts_with("UNAUTHORIZED:"));

        let _ = shutdown_tx.send(true);
        let _ = server_task.await;
        let _ = fs::remove_dir_all(&tmp).await;
    }

    #[tokio::test]
    async fn test_http_end_to_end_account_sync_permissions_encryption_and_reencryption() {
        use crate::commands::google::storage::{
            export_vault_snapshot_from_dir, load_secrets_from_dir, replace_vault_snapshot_in_dir,
            InMemoryKeyStore,
        };
        use crate::commands::google::totp::get_totp_codes_from_dir;
        use crate::commands::lan_protocol::{
            compute_sync_proof, generate_sync_ephemeral_keypair, parse_sync_uri,
        };
        use crate::commands::mobile_client::{
            pair_with_mac_and_initial_sync, sync_accounts_with_confirm_code,
            sync_accounts_with_session_secret,
        };

        let tmp = std::env::temp_dir().join(format!("openbox_e2e_sync_{}", uuid::Uuid::new_v4()));
        let share_dir = tmp.join("shared");
        let mac_vault_dir = tmp.join("mac_vault");
        let phone_vault_dir = tmp.join("phone_vault");
        fs::create_dir_all(&share_dir).await.unwrap();
        fs::create_dir_all(&mac_vault_dir).await.unwrap();
        fs::create_dir_all(&phone_vault_dir).await.unwrap();
        let canonical_root = fs::canonicalize(&share_dir).await.unwrap();

        // Separate MasterKeyStores simulating macOS Keychain vs Android Keystore
        let mac_keystore = Arc::new(InMemoryKeyStore::from_key([0xAAu8; 32]));
        let android_keystore = InMemoryKeyStore::from_key([0x55u8; 32]);

        let initial_accounts = vec![GoogleAccountRecord {
            id: "acc-main".to_string(),
            email: "main@gmail.com".to_string(),
            label: "主力号".to_string(),
            tags: vec!["工作".to_string()],
            color: "#4f5bf0".to_string(),
            chrome_profile_dir: Some("Default".to_string()),
            chrome_profile_name: Some("Work".to_string()),
            avatar_data_url: None,
            recovery_email: None,
            subscription_note: None,
            notes: None,
            custom_links: Vec::new(),
            created_at: "2026-12-09T09:00:00Z".to_string(),
            updated_at: "2026-12-09T09:00:00Z".to_string(),
        }];
        let mut initial_secrets = HashMap::new();
        initial_secrets.insert(
            "acc-main".to_string(),
            AccountSecret {
                totp_secret: Some("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ".to_string()),
                totp_digits: Some(8),
                totp_period: Some(30),
                totp_algorithm: Some("SHA1".to_string()),
                imap_app_password: Some("mac-imap-secret-pass".to_string()),
                calendar_ics_url: Some(
                    "https://calendar.google.com/calendar/ical/mac-private-ics/basic.ics"
                        .to_string(),
                ),
            },
        );
        replace_vault_snapshot_in_dir(
            &mac_vault_dir,
            mac_keystore.as_ref(),
            &initial_accounts,
            &initial_secrets,
        )
        .unwrap();

        let runtime = Arc::new(RwLock::new(ServerRuntime::new(LanServerConfig {
            root_dir: Some(canonical_root.to_string_lossy().to_string()),
            port: 0,
            show_hidden: false,
            serve_index: false,
            allow_upload: true,
        })));
        let pairing = Arc::new(RwLock::new(PairingState::load(
            tmp.join("paired_devices.json"),
        )));

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let access_token: Arc<str> = Arc::from("browser-token-abcdef123456");

        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let root_clone = canonical_root.clone();
        let tok_clone = access_token.clone();
        let rt_clone = runtime.clone();
        let pair_clone = pairing.clone();
        let mac_vault_for_loader = mac_vault_dir.clone();
        let mac_ks_for_loader = Arc::clone(&mac_keystore);
        let snapshot_loader: AccountSnapshotLoader = Arc::new(move || {
            export_vault_snapshot_from_dir(&mac_vault_for_loader, mac_ks_for_loader.as_ref())
        });

        let server_task = tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => break,
                    res = listener.accept() => {
                        if let Ok((stream, peer)) = res {
                            let ctx = ConnectionContext {
                                canonical_root: root_clone.clone(),
                                access_token: tok_clone.clone(),
                                port,
                                app: None,
                                runtime: rt_clone.clone(),
                                pairing: pair_clone.clone(),
                                snapshot_loader: snapshot_loader.clone(),
                            };
                            tokio::spawn(async move {
                                handle_connection(stream, peer, ctx).await;
                            });
                        }
                    }
                }
            }
        });

        // 1. Pair device -> initial one-time encrypted account sync runs automatically
        let pair_session = pairing
            .write()
            .unwrap()
            .create_session_with_ttl("127.0.0.1".to_string(), port, Duration::from_secs(60))
            .unwrap();
        let mobile_store = tmp.join("mobile_paired_mac.json");
        let paired_cfg = pair_with_mac_and_initial_sync(
            &mobile_store,
            Some((&phone_vault_dir, &android_keystore)),
            &pair_session.qr_payload,
            Some("Pixel 9 Pro".to_string()),
        )
        .await
        .unwrap();

        assert!(paired_cfg.last_synced_at.is_some());
        assert_eq!(paired_cfg.synced_account_count, Some(1));

        // Phone local vault must be re-encrypted with Android Keystore key (NOT Mac key)
        assert!(load_secrets_from_dir(&phone_vault_dir, mac_keystore.as_ref()).is_err());
        let (phone_accs, phone_secs) =
            export_vault_snapshot_from_dir(&phone_vault_dir, &android_keystore).unwrap();
        assert_eq!(phone_accs, initial_accounts);
        assert_eq!(phone_secs, initial_secrets);

        // Encrypted phone vault on disk must not leak plaintext secrets
        let phone_enc_raw = fs::read(phone_vault_dir.join("google_secrets.enc"))
            .await
            .unwrap();
        let phone_enc_str = String::from_utf8_lossy(&phone_enc_raw);
        assert!(!phone_enc_str.contains("GEZDGNBVGY3TQOJQ"));
        assert!(!phone_enc_str.contains("mac-imap-secret-pass"));
        assert!(!phone_enc_str.contains("mac-private-ics"));

        // Phone can generate RFC 6238 TOTP completely offline from its encrypted vault
        let offline_totp = get_totp_codes_from_dir(&phone_vault_dir, &android_keystore, 59).unwrap();
        assert_eq!(offline_totp.len(), 1);
        assert_eq!(offline_totp[0].code, "94287082");

        // Mac recorded last_synced_at for the paired device
        let device_views = pairing.read().unwrap().list_views();
        assert_eq!(device_views.len(), 1);
        assert!(device_views[0].last_synced_at.is_some());

        // 2. Permission isolation: calling /api/v1/sync/accounts with ONLY device_token MUST be rejected (403)
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let no_confirm_resp = http
            .post(format!("http://127.0.0.1:{port}/api/v1/sync/accounts"))
            .bearer_auth(&paired_cfg.device_token)
            .json(&serde_json::json!({
                "mode": "device_token_only",
                "client_nonce": "nonce-unauthorized"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(no_confirm_resp.status(), 403);
        let err_json: serde_json::Value = no_confirm_resp.json().await.unwrap();
        assert_eq!(err_json["code"], "sync_confirmation_required");

        // Browser ?t= token must also be rejected with 403
        let browser_sync_resp = http
            .post(format!(
                "http://127.0.0.1:{port}/api/v1/sync/accounts?t={access_token}"
            ))
            .json(&serde_json::json!({
                "mode": "confirm_code",
                "client_nonce": "n1",
                "sync_code": "123456"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(browser_sync_resp.status(), 403);

        // Confirm-code attempt without Mac approval must also fail
        assert!(sync_accounts_with_confirm_code(
            &paired_cfg,
            &phone_vault_dir,
            &android_keystore,
            "123456"
        )
        .await
        .is_err());

        // 3. Update Mac vault (add second account) and approve sync via 6-digit code + X25519 ECDH
        let mut updated_accounts = initial_accounts.clone();
        updated_accounts.push(GoogleAccountRecord {
            id: "acc-second".to_string(),
            email: "second@gmail.com".to_string(),
            label: "副号".to_string(),
            tags: vec!["个人".to_string()],
            color: "#10b981".to_string(),
            chrome_profile_dir: None,
            chrome_profile_name: None,
            avatar_data_url: None,
            recovery_email: None,
            subscription_note: None,
            notes: None,
            custom_links: Vec::new(),
            created_at: "2026-12-09T10:00:00Z".to_string(),
            updated_at: "2026-12-09T10:00:00Z".to_string(),
        });
        let mut updated_secrets = initial_secrets.clone();
        updated_secrets.insert(
            "acc-second".to_string(),
            AccountSecret {
                totp_secret: Some("JBSWY3DPEHPK3PXP".to_string()),
                totp_digits: Some(6),
                totp_period: Some(30),
                totp_algorithm: Some("SHA1".to_string()),
                imap_app_password: Some("second-secret-imap".to_string()),
                calendar_ics_url: None,
            },
        );
        replace_vault_snapshot_in_dir(
            &mac_vault_dir,
            mac_keystore.as_ref(),
            &updated_accounts,
            &updated_secrets,
        )
        .unwrap();

        // Wrong 6-digit code 3 times locks the session
        let locked_session = pairing
            .write()
            .unwrap()
            .create_account_sync_session_with_ttl(
                &paired_cfg.device_id,
                "127.0.0.1".to_string(),
                port,
                Duration::from_secs(60),
            )
            .unwrap();
        let wrong_code = if locked_session.sync_code == "000000" {
            "999999"
        } else {
            "000000"
        };
        for _ in 0..3 {
            assert!(sync_accounts_with_confirm_code(
                &paired_cfg,
                &phone_vault_dir,
                &android_keystore,
                wrong_code
            )
            .await
            .is_err());
        }
        // Now even the real code for that locked session must fail
        assert!(sync_accounts_with_confirm_code(
            &paired_cfg,
            &phone_vault_dir,
            &android_keystore,
            &locked_session.sync_code
        )
        .await
        .is_err());

        // Fresh Mac sync session -> inspect raw HTTP wire body to verify zero plaintext leakage
        let wire_session = pairing
            .write()
            .unwrap()
            .create_account_sync_session_with_ttl(
                &paired_cfg.device_id,
                "127.0.0.1".to_string(),
                port,
                Duration::from_secs(60),
            )
            .unwrap();
        let probe_kp = generate_sync_ephemeral_keypair().unwrap();
        let wire_resp = http
            .post(format!("http://127.0.0.1:{port}/api/v1/sync/accounts"))
            .bearer_auth(&paired_cfg.device_token)
            .json(&AccountSyncRequest {
                mode: "confirm_code".to_string(),
                client_nonce: "wire-check-nonce".to_string(),
                sync_id: None,
                proof: None,
                sync_code: Some(wire_session.sync_code.clone()),
                client_ephemeral_pub: Some(probe_kp.public_b64.clone()),
            })
            .send()
            .await
            .unwrap();
        assert_eq!(wire_resp.status(), 200);
        let wire_text = wire_resp.text().await.unwrap();
        assert!(!wire_text.contains("GEZDGNBVGY3TQOJQ"));
        assert!(!wire_text.contains("JBSWY3DPEHPK3PXP"));
        assert!(!wire_text.contains("mac-imap-secret-pass"));
        assert!(!wire_text.contains("second-secret-imap"));
        assert!(!wire_text.contains("mac-private-ics"));

        // Fresh Mac sync session -> mobile confirm-code sync succeeds and updates Android vault
        let code_session = pairing
            .write()
            .unwrap()
            .create_account_sync_session_with_ttl(
                &paired_cfg.device_id,
                "127.0.0.1".to_string(),
                port,
                Duration::from_secs(60),
            )
            .unwrap();
        let sync_res = sync_accounts_with_confirm_code(
            &paired_cfg,
            &phone_vault_dir,
            &android_keystore,
            &code_session.sync_code,
        )
        .await
        .unwrap();
        assert_eq!(sync_res.account_count, 2);
        assert_eq!(sync_res.totp_count, 2);
        assert_eq!(sync_res.imap_count, 2);
        assert_eq!(sync_res.calendar_count, 1);

        let (phone_accs_2, phone_secs_2) =
            export_vault_snapshot_from_dir(&phone_vault_dir, &android_keystore).unwrap();
        assert_eq!(phone_accs_2, updated_accounts);
        assert_eq!(phone_secs_2, updated_secrets);

        // 4. Sync QR (`openbox://sync?...`) mode + anti-replay + cross-device isolation
        let qr_session = pairing
            .write()
            .unwrap()
            .create_account_sync_session_with_ttl(
                &paired_cfg.device_id,
                "127.0.0.1".to_string(),
                port,
                Duration::from_secs(60),
            )
            .unwrap();
        let parsed_sync_uri = parse_sync_uri(&qr_session.qr_payload).unwrap();
        assert_eq!(parsed_sync_uri.device_id, paired_cfg.device_id);

        // Pair a second device and confirm it CANNOT redeem device 1's sync session
        let pair_session_2 = pairing
            .write()
            .unwrap()
            .create_session_with_ttl("127.0.0.1".to_string(), port, Duration::from_secs(60))
            .unwrap();
        let paired_cfg_2 = pair_with_mac_and_initial_sync(
            &tmp.join("mobile_paired_mac_2.json"),
            None,
            &pair_session_2.qr_payload,
            Some("Other Phone".to_string()),
        )
        .await
        .unwrap();
        let wrong_dev_proof = compute_sync_proof(
            &parsed_sync_uri.sync_secret,
            &parsed_sync_uri.sync_id,
            &paired_cfg_2.device_id,
            "nonce-wrong-dev",
        );
        let wrong_dev_resp = http
            .post(format!("http://127.0.0.1:{port}/api/v1/sync/accounts"))
            .bearer_auth(&paired_cfg_2.device_token)
            .json(&AccountSyncRequest {
                mode: "session_secret".to_string(),
                client_nonce: "nonce-wrong-dev".to_string(),
                sync_id: Some(parsed_sync_uri.sync_id.clone()),
                proof: Some(wrong_dev_proof),
                sync_code: None,
                client_ephemeral_pub: None,
            })
            .send()
            .await
            .unwrap();
        assert_eq!(wrong_dev_resp.status(), 403);

        // Device 1 redeems its QR sync session cleanly
        let qr_sync_res = sync_accounts_with_session_secret(
            &paired_cfg,
            &phone_vault_dir,
            &android_keystore,
            &parsed_sync_uri.sync_id,
            &parsed_sync_uri.sync_secret,
            Some((parsed_sync_uri.host.as_str(), parsed_sync_uri.port)),
        )
        .await
        .unwrap();
        assert_eq!(qr_sync_res.account_count, 2);

        // Replaying the same QR sync session must fail (409)
        assert!(sync_accounts_with_session_secret(
            &paired_cfg,
            &phone_vault_dir,
            &android_keystore,
            &parsed_sync_uri.sync_id,
            &parsed_sync_uri.sync_secret,
            Some((parsed_sync_uri.host.as_str(), parsed_sync_uri.port)),
        )
        .await
        .is_err());

        let _ = shutdown_tx.send(true);
        let _ = server_task.await;
        let _ = fs::remove_dir_all(&tmp).await;
    }

    #[test]
    fn test_mdns_register_args_and_lifecycle() {
        let fp = "mac-998877665544";
        let mac_name = "Star's Studio";
        let (instance, args) = build_dns_sd_register_args(fp, mac_name, 8888);

        assert!(instance.starts_with("OpenBox-"));
        assert!(instance.len() <= 63);
        assert_eq!(args[0], "-R");
        assert_eq!(args[1], instance);
        assert_eq!(args[2], "_openbox._tcp");
        assert_eq!(args[3], "local");
        assert_eq!(args[4], "8888");
        assert!(args.iter().any(|a| a == "fp=mac-998877665544"));
        assert!(args.iter().any(|a| a == "host=Star's Studio"));
        assert!(args.iter().any(|a| a == "port=8888"));
        assert!(args.iter().any(|a| a == "v=1"));

        // Ensure no sensitive token keys ever leak into mDNS advertisements
        for arg in &args {
            let lower = arg.to_ascii_lowercase();
            assert!(!lower.contains("token"), "mDNS arg must not leak token: {arg}");
            assert!(!lower.contains("secret"), "mDNS arg must not leak secret: {arg}");
        }

        #[cfg(target_os = "macos")]
        {
            let mut broadcaster =
                MdnsBroadcaster::start(fp, mac_name, 18888).expect("spawn /usr/bin/dns-sd");
            assert!(broadcaster.is_alive());
            broadcaster.stop();
            assert!(!broadcaster.is_alive());
        }
    }
}
