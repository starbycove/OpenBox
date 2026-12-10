//! Shared LAN companion protocol, pairing cryptography, and structured API models.
//!
//! Compiled on both macOS (LAN server) and Android (LAN client) so both sides
//! share identical wire types, URI encoding/parsing, HMAC-SHA256 pairing proofs,
//! and HKDF-SHA256 + AES-256-GCM response encryption.

#![cfg_attr(target_os = "macos", allow(dead_code))]

use crate::commands::google::storage::{AccountSecret, GoogleAccountRecord};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use ring::agreement;
use ring::digest;
use ring::hkdf;
use ring::hmac;
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use url::Url;

pub const PAIR_URI_SCHEME: &str = "openbox";
pub const PAIR_URI_HOST: &str = "pair";
pub const SYNC_URI_HOST: &str = "sync";
pub const PAIR_PROTOCOL_VERSION: u8 = 1;
pub const ACCOUNT_SYNC_SNAPSHOT_VERSION: u8 = 1;
pub const PAIR_SESSION_TTL_SECONDS: u64 = 60;
pub const SYNC_SESSION_TTL_SECONDS: u64 = 60;
pub const INITIAL_PAIR_SYNC_TTL_SECONDS: u64 = 120;
pub const MDNS_SERVICE_TYPE: &str = "_openbox._tcp";
pub const MDNS_SERVICE_DOMAIN: &str = "local";
pub const MDNS_SERVICE_FULL_TYPE: &str = "_openbox._tcp.local.";
pub const MDNS_TXT_KEY_FINGERPRINT: &str = "fp";
pub const MDNS_TXT_KEY_HOST: &str = "host";
pub const MDNS_TXT_KEY_PORT: &str = "port";
pub const MDNS_TXT_KEY_VERSION: &str = "v";
const PAIR_KDF_INFO: &[u8] = b"openbox-pair-response-aes256gcm-v1";
const PAIR_PROOF_PREFIX: &str = "openbox-pair-v1";
const SYNC_PROOF_PREFIX: &str = "openbox-sync-v1";
const SYNC_SECRET_KDF_INFO: &[u8] = b"openbox-account-sync-secret-aes256gcm-v1";
const SYNC_ECDH_KDF_INFO: &[u8] = b"openbox-account-sync-ecdh-aes256gcm-v1";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LanNoteItem {
    pub id: u64,
    pub time: String,
    pub sender: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LanApiFileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub kind: String,
    pub type_label: String,
    pub mime: Option<String>,
    pub size: u64,
    pub size_text: String,
    pub modified_ms: i64,
    pub modified_text: String,
    pub preview: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanApiFilesResponse {
    pub ok: bool,
    pub path: String,
    pub parent_path: Option<String>,
    pub allow_upload: bool,
    pub show_hidden: bool,
    pub entries: Vec<LanApiFileEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanApiNotesResponse {
    pub ok: bool,
    pub notes: Vec<LanNoteItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanApiPostNoteResponse {
    pub ok: bool,
    pub note: LanNoteItem,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanApiUploadResponse {
    pub ok: bool,
    pub filename: String,
    pub path: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanApiStatusResponse {
    pub ok: bool,
    pub mac_fingerprint: String,
    pub mac_name: String,
    pub allow_upload: bool,
    pub show_hidden: bool,
    pub root_name: String,
    pub device_id: Option<String>,
    pub device_name: Option<String>,
    pub server_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanApiErrorResponse {
    pub ok: bool,
    pub error: String,
    #[serde(default)]
    pub code: Option<String>,
}

/// Parsed fields from a pairing QR URI (`openbox://pair?v=1&h=...&p=...&i=...&s=...`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PairingUriData {
    pub version: u8,
    pub host: String,
    pub port: u16,
    pub pair_id: String,
    pub pair_secret: [u8; 32],
}

/// Request body sent by the mobile companion to `POST /api/v1/pair`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairRequest {
    pub pair_id: String,
    pub device_name: String,
    pub platform: String,
    pub client_nonce: String,
    pub proof: String,
}

/// Plaintext payload encrypted inside `PairResponse.ciphertext`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PairSecretPayload {
    pub device_id: String,
    pub device_token: String,
    pub mac_fingerprint: String,
    pub mac_name: String,
    pub server_version: String,
    /// Optional short-lived single-use initial sync session ID granted upon first QR pairing.
    #[serde(default)]
    pub initial_sync_id: Option<String>,
    /// Base64URL-encoded 32-byte key for decrypting the initial account sync snapshot.
    #[serde(default)]
    pub initial_sync_secret: Option<String>,
}

/// Encrypted response body returned by Mac `POST /api/v1/pair`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairResponse {
    pub ok: bool,
    pub algorithm: String,
    pub nonce: String,
    pub ciphertext: String,
}

/// Parsed fields from an account sync QR URI (`openbox://sync?v=1&h=...&p=...&d=...&i=...&s=...`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncUriData {
    pub version: u8,
    pub host: String,
    pub port: u16,
    pub device_id: String,
    pub sync_id: String,
    pub sync_secret: [u8; 32],
}

/// Plaintext one-way snapshot encrypted inside `AccountSyncResponse.ciphertext`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AccountSyncSnapshot {
    pub version: u8,
    pub synced_at: String,
    pub mac_fingerprint: String,
    pub mac_name: String,
    pub accounts: Vec<GoogleAccountRecord>,
    pub secrets: HashMap<String, AccountSecret>,
}

/// Request body sent by mobile to `POST /api/v1/sync/accounts`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountSyncRequest {
    /// `"session_secret"` (initial pair grant or sync QR) or `"confirm_code"` (6-digit code + X25519 ECDH).
    pub mode: String,
    pub client_nonce: String,
    #[serde(default)]
    pub sync_id: Option<String>,
    #[serde(default)]
    pub proof: Option<String>,
    #[serde(default)]
    pub sync_code: Option<String>,
    #[serde(default)]
    pub client_ephemeral_pub: Option<String>,
}

/// Encrypted response returned by Mac `POST /api/v1/sync/accounts`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountSyncResponse {
    pub ok: bool,
    pub algorithm: String,
    pub mode: String,
    pub sync_id: String,
    #[serde(default)]
    pub server_ephemeral_pub: Option<String>,
    pub nonce: String,
    pub ciphertext: String,
    pub account_count: usize,
    pub synced_at: String,
}

struct Aes256KeyLen;

impl hkdf::KeyType for Aes256KeyLen {
    fn len(&self) -> usize {
        32
    }
}

pub fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
    let mut bytes = [0u8; N];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "生成安全随机数失败".to_string())?;
    Ok(bytes)
}

pub fn encode_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

pub fn decode_hex(hex: &str) -> Result<Vec<u8>, String> {
    let s = hex.trim();
    if s.len() % 2 != 0 {
        return Err("无效的十六进制长度".to_string());
    }
    let mut out = Vec::with_capacity(s.len() / 2);
    let bytes = s.as_bytes();
    for pair in bytes.chunks_exact(2) {
        let hi = hex_nibble(pair[0]).ok_or_else(|| "无效的十六进制字符".to_string())?;
        let lo = hex_nibble(pair[1]).ok_or_else(|| "无效的十六进制字符".to_string())?;
        out.push((hi << 4) | lo);
    }
    Ok(out)
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

pub fn sha256_hex(input: &[u8]) -> String {
    let d = digest::digest(&digest::SHA256, input);
    encode_hex(d.as_ref())
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

pub fn encode_base64url(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn decode_base64url(s: &str) -> Result<Vec<u8>, String> {
    URL_SAFE_NO_PAD
        .decode(s.trim())
        .map_err(|_| "无效的 Base64URL 编码".to_string())
}

/// Build the compact QR URI carried from Mac to Android.
pub fn build_pairing_uri(host: &str, port: u16, pair_id: &str, pair_secret: &[u8; 32]) -> String {
    let secret_b64 = encode_base64url(pair_secret);
    let mut url = Url::parse(&format!("{PAIR_URI_SCHEME}://{PAIR_URI_HOST}")).expect("static pairing url");
    url.query_pairs_mut()
        .append_pair("v", &PAIR_PROTOCOL_VERSION.to_string())
        .append_pair("h", host.trim())
        .append_pair("p", &port.to_string())
        .append_pair("i", pair_id.trim())
        .append_pair("s", &secret_b64);
    url.to_string()
}

/// Parse a pairing QR URI scanned or pasted on the mobile client.
pub fn parse_pairing_uri(raw: &str) -> Result<PairingUriData, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("配对内容不能为空".to_string());
    }
    let url = Url::parse(trimmed).map_err(|_| "无法解析配对二维码，请确认扫描的是 OpenBox 配对码".to_string())?;
    if url.scheme() != PAIR_URI_SCHEME || url.host_str() != Some(PAIR_URI_HOST) {
        return Err("不是有效的 OpenBox 设备配对二维码".to_string());
    }

    let mut version: Option<u8> = None;
    let mut host: Option<String> = None;
    let mut port: Option<u16> = None;
    let mut pair_id: Option<String> = None;
    let mut secret_b64: Option<String> = None;

    for (k, v) in url.query_pairs() {
        match k.as_ref() {
            "v" => version = v.parse::<u8>().ok(),
            "h" => host = Some(v.trim().to_string()),
            "p" => port = v.parse::<u16>().ok(),
            "i" => pair_id = Some(v.trim().to_string()),
            "s" => secret_b64 = Some(v.trim().to_string()),
            _ => {}
        }
    }

    let version = version.unwrap_or(PAIR_PROTOCOL_VERSION);
    if version != PAIR_PROTOCOL_VERSION {
        return Err(format!("不支持的配对协议版本: v{version}"));
    }

    let host = host.filter(|h| !h.is_empty()).ok_or_else(|| "配对码缺少主机地址".to_string())?;
    let port = port.filter(|p| *p >= 1024).ok_or_else(|| "配对码端口无效".to_string())?;
    let pair_id = pair_id.filter(|i| !i.is_empty()).ok_or_else(|| "配对码缺少会话 ID".to_string())?;
    let secret_raw = secret_b64
        .ok_or_else(|| "配对码缺少配对密钥".to_string())
        .and_then(|s| decode_base64url(&s))?;
    if secret_raw.len() != 32 {
        return Err("配对密钥长度无效（需为 32 字节）".to_string());
    }
    let mut pair_secret = [0u8; 32];
    pair_secret.copy_from_slice(&secret_raw);

    Ok(PairingUriData {
        version,
        host,
        port,
        pair_id,
        pair_secret,
    })
}

fn proof_message(pair_id: &str, client_nonce: &str, device_name: &str, platform: &str) -> String {
    format!("{PAIR_PROOF_PREFIX}|{pair_id}|{client_nonce}|{device_name}|{platform}")
}

/// Compute the HMAC-SHA256 proof binding the pairing request to `pair_secret`.
pub fn compute_pair_proof(
    pair_secret: &[u8; 32],
    pair_id: &str,
    client_nonce: &str,
    device_name: &str,
    platform: &str,
) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA256, pair_secret);
    let msg = proof_message(pair_id, client_nonce, device_name, platform);
    let tag = hmac::sign(&key, msg.as_bytes());
    encode_hex(tag.as_ref())
}

/// Verify the HMAC-SHA256 proof in constant time.
pub fn verify_pair_proof(
    pair_secret: &[u8; 32],
    pair_id: &str,
    client_nonce: &str,
    device_name: &str,
    platform: &str,
    proof_hex: &str,
) -> bool {
    let Ok(provided_tag) = decode_hex(proof_hex) else {
        return false;
    };
    let key = hmac::Key::new(hmac::HMAC_SHA256, pair_secret);
    let msg = proof_message(pair_id, client_nonce, device_name, platform);
    hmac::verify(&key, msg.as_bytes(), &provided_tag).is_ok()
}

fn derive_pair_aes_key(pair_secret: &[u8; 32], pair_id: &str) -> Result<[u8; 32], String> {
    let salt = hkdf::Salt::new(hkdf::HKDF_SHA256, pair_id.as_bytes());
    let prk = salt.extract(pair_secret);
    let okm = prk
        .expand(&[PAIR_KDF_INFO], Aes256KeyLen)
        .map_err(|_| "派生配对加密密钥失败".to_string())?;
    let mut key_bytes = [0u8; 32];
    okm.fill(&mut key_bytes)
        .map_err(|_| "填充配对加密密钥失败".to_string())?;
    Ok(key_bytes)
}

fn pair_response_aad(pair_id: &str, client_nonce: &str) -> Vec<u8> {
    format!("{PAIR_PROOF_PREFIX}:{pair_id}:{client_nonce}").into_bytes()
}

/// Encrypt `PairSecretPayload` using AES-256-GCM with a key derived from `pair_secret`.
pub fn encrypt_pair_response(
    pair_secret: &[u8; 32],
    pair_id: &str,
    client_nonce: &str,
    payload: &PairSecretPayload,
) -> Result<PairResponse, String> {
    let key_bytes = derive_pair_aes_key(pair_secret, pair_id)?;
    let unbound = UnboundKey::new(&AES_256_GCM, &key_bytes)
        .map_err(|_| "初始化 AES-256-GCM 密钥失败".to_string())?;
    let key = LessSafeKey::new(unbound);

    let nonce_bytes = random_bytes::<12>()?;
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let aad_bytes = pair_response_aad(pair_id, client_nonce);

    let mut in_out = serde_json::to_vec(payload).map_err(|e| format!("序列化配对载荷失败: {e}"))?;
    key.seal_in_place_append_tag(nonce, Aad::from(&aad_bytes), &mut in_out)
        .map_err(|_| "AES-256-GCM 加密配对响应失败".to_string())?;

    Ok(PairResponse {
        ok: true,
        algorithm: "AES-256-GCM".to_string(),
        nonce: encode_base64url(&nonce_bytes),
        ciphertext: encode_base64url(&in_out),
    })
}

/// Decrypt `PairResponse` using AES-256-GCM with the key derived from `pair_secret`.
pub fn decrypt_pair_response(
    pair_secret: &[u8; 32],
    pair_id: &str,
    client_nonce: &str,
    response: &PairResponse,
) -> Result<PairSecretPayload, String> {
    if !response.ok {
        return Err("Mac 拒绝了配对请求".to_string());
    }
    if response.algorithm != "AES-256-GCM" {
        return Err(format!("不支持的加密算法: {}", response.algorithm));
    }

    let nonce_raw = decode_base64url(&response.nonce)?;
    if nonce_raw.len() != 12 {
        return Err("加密响应 Nonce 长度无效".to_string());
    }
    let mut nonce_arr = [0u8; 12];
    nonce_arr.copy_from_slice(&nonce_raw);

    let mut buf = decode_base64url(&response.ciphertext)?;
    let key_bytes = derive_pair_aes_key(pair_secret, pair_id)?;
    let unbound = UnboundKey::new(&AES_256_GCM, &key_bytes)
        .map_err(|_| "初始化 AES-256-GCM 解密密钥失败".to_string())?;
    let key = LessSafeKey::new(unbound);

    let aad_bytes = pair_response_aad(pair_id, client_nonce);
    let plaintext = key
        .open_in_place(
            Nonce::assume_unique_for_key(nonce_arr),
            Aad::from(&aad_bytes),
            &mut buf,
        )
        .map_err(|_| "配对响应解密或完整性校验失败，请重新扫码配对".to_string())?;

    serde_json::from_slice::<PairSecretPayload>(plaintext)
        .map_err(|e| format!("解析配对响应内容失败: {e}"))
}

// ============================================================================
// Account Sync E2E Encryption Protocol (Mac -> Android one-way snapshot)
// ============================================================================

/// Generate a uniform 6-digit one-time confirmation code using rejection sampling.
pub fn generate_6_digit_sync_code() -> Result<String, String> {
    const LIMIT: u32 = (u32::MAX / 1_000_000) * 1_000_000;
    loop {
        let bytes = random_bytes::<4>()?;
        let n = u32::from_be_bytes(bytes);
        if n < LIMIT {
            return Ok(format!("{:06}", n % 1_000_000));
        }
    }
}

/// Build an account sync QR URI (`openbox://sync?v=1&h=...&p=...&d=...&i=...&s=...`).
pub fn build_sync_uri(
    host: &str,
    port: u16,
    device_id: &str,
    sync_id: &str,
    sync_secret: &[u8; 32],
) -> String {
    let secret_b64 = encode_base64url(sync_secret);
    let mut url =
        Url::parse(&format!("{PAIR_URI_SCHEME}://{SYNC_URI_HOST}")).expect("static sync url");
    url.query_pairs_mut()
        .append_pair("v", &PAIR_PROTOCOL_VERSION.to_string())
        .append_pair("h", host.trim())
        .append_pair("p", &port.to_string())
        .append_pair("d", device_id.trim())
        .append_pair("i", sync_id.trim())
        .append_pair("s", &secret_b64);
    url.to_string()
}

/// Parse an account sync QR URI scanned or pasted on the mobile client.
pub fn parse_sync_uri(raw: &str) -> Result<SyncUriData, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("同步二维码内容不能为空".to_string());
    }
    let url = Url::parse(trimmed)
        .map_err(|_| "无法解析同步二维码，请确认扫描的是 OpenBox 账号同步码".to_string())?;
    if url.scheme() != PAIR_URI_SCHEME || url.host_str() != Some(SYNC_URI_HOST) {
        return Err("不是有效的 OpenBox 账号同步二维码".to_string());
    }

    let mut version: Option<u8> = None;
    let mut host: Option<String> = None;
    let mut port: Option<u16> = None;
    let mut device_id: Option<String> = None;
    let mut sync_id: Option<String> = None;
    let mut secret_b64: Option<String> = None;

    for (k, v) in url.query_pairs() {
        match k.as_ref() {
            "v" => version = v.parse::<u8>().ok(),
            "h" => host = Some(v.trim().to_string()),
            "p" => port = v.parse::<u16>().ok(),
            "d" => device_id = Some(v.trim().to_string()),
            "i" => sync_id = Some(v.trim().to_string()),
            "s" => secret_b64 = Some(v.trim().to_string()),
            _ => {}
        }
    }

    let version = version.unwrap_or(PAIR_PROTOCOL_VERSION);
    if version != PAIR_PROTOCOL_VERSION {
        return Err(format!("不支持的同步协议版本: v{version}"));
    }

    let host = host
        .filter(|h| !h.is_empty())
        .ok_or_else(|| "同步码缺少主机地址".to_string())?;
    let port = port
        .filter(|p| *p >= 1024)
        .ok_or_else(|| "同步码端口无效".to_string())?;
    let device_id = device_id
        .filter(|d| !d.is_empty())
        .ok_or_else(|| "同步码缺少目标设备 ID".to_string())?;
    let sync_id = sync_id
        .filter(|i| !i.is_empty())
        .ok_or_else(|| "同步码缺少会话 ID".to_string())?;
    let secret_raw = secret_b64
        .ok_or_else(|| "同步码缺少同步密钥".to_string())
        .and_then(|s| decode_base64url(&s))?;
    if secret_raw.len() != 32 {
        return Err("同步密钥长度无效（需为 32 字节）".to_string());
    }
    let mut sync_secret = [0u8; 32];
    sync_secret.copy_from_slice(&secret_raw);

    Ok(SyncUriData {
        version,
        host,
        port,
        device_id,
        sync_id,
        sync_secret,
    })
}

fn sync_proof_message(sync_id: &str, device_id: &str, client_nonce: &str) -> String {
    format!("{SYNC_PROOF_PREFIX}|{sync_id}|{device_id}|{client_nonce}")
}

/// Compute HMAC-SHA256 proof binding an account sync request to `sync_secret`.
pub fn compute_sync_proof(
    sync_secret: &[u8; 32],
    sync_id: &str,
    device_id: &str,
    client_nonce: &str,
) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA256, sync_secret);
    let msg = sync_proof_message(sync_id, device_id, client_nonce);
    let tag = hmac::sign(&key, msg.as_bytes());
    encode_hex(tag.as_ref())
}

/// Verify the HMAC-SHA256 sync proof in constant time.
pub fn verify_sync_proof(
    sync_secret: &[u8; 32],
    sync_id: &str,
    device_id: &str,
    client_nonce: &str,
    proof_hex: &str,
) -> bool {
    let Ok(provided_tag) = decode_hex(proof_hex) else {
        return false;
    };
    let key = hmac::Key::new(hmac::HMAC_SHA256, sync_secret);
    let msg = sync_proof_message(sync_id, device_id, client_nonce);
    hmac::verify(&key, msg.as_bytes(), &provided_tag).is_ok()
}

fn derive_sync_secret_aes_key(
    sync_secret: &[u8; 32],
    sync_id: &str,
    device_id: &str,
    client_nonce: &str,
) -> Result<[u8; 32], String> {
    let salt_input = format!("{sync_id}|{device_id}|{client_nonce}");
    let salt = hkdf::Salt::new(hkdf::HKDF_SHA256, salt_input.as_bytes());
    let prk = salt.extract(sync_secret);
    let okm = prk
        .expand(&[SYNC_SECRET_KDF_INFO], Aes256KeyLen)
        .map_err(|_| "派生同步加密密钥失败".to_string())?;
    let mut key_bytes = [0u8; 32];
    okm.fill(&mut key_bytes)
        .map_err(|_| "填充同步加密密钥失败".to_string())?;
    Ok(key_bytes)
}

fn sync_secret_aad(sync_id: &str, device_id: &str, client_nonce: &str) -> Vec<u8> {
    format!("{SYNC_PROOF_PREFIX}:secret:{sync_id}:{device_id}:{client_nonce}").into_bytes()
}

/// Encrypt `AccountSyncSnapshot` with AES-256-GCM using a key derived from `sync_secret`.
pub fn encrypt_account_sync_with_secret(
    sync_secret: &[u8; 32],
    sync_id: &str,
    device_id: &str,
    client_nonce: &str,
    snapshot: &AccountSyncSnapshot,
) -> Result<AccountSyncResponse, String> {
    let key_bytes = derive_sync_secret_aes_key(sync_secret, sync_id, device_id, client_nonce)?;
    let unbound = UnboundKey::new(&AES_256_GCM, &key_bytes)
        .map_err(|_| "初始化同步 AES-256-GCM 密钥失败".to_string())?;
    let key = LessSafeKey::new(unbound);

    let nonce_bytes = random_bytes::<12>()?;
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let aad_bytes = sync_secret_aad(sync_id, device_id, client_nonce);

    let mut in_out =
        serde_json::to_vec(snapshot).map_err(|e| format!("序列化账号同步快照失败: {e}"))?;
    key.seal_in_place_append_tag(nonce, Aad::from(&aad_bytes), &mut in_out)
        .map_err(|_| "AES-256-GCM 加密账号同步快照失败".to_string())?;

    Ok(AccountSyncResponse {
        ok: true,
        algorithm: "AES-256-GCM".to_string(),
        mode: "session_secret".to_string(),
        sync_id: sync_id.to_string(),
        server_ephemeral_pub: None,
        nonce: encode_base64url(&nonce_bytes),
        ciphertext: encode_base64url(&in_out),
        account_count: snapshot.accounts.len(),
        synced_at: snapshot.synced_at.clone(),
    })
}

/// Decrypt an `AccountSyncResponse` encrypted in `session_secret` mode.
pub fn decrypt_account_sync_with_secret(
    sync_secret: &[u8; 32],
    device_id: &str,
    client_nonce: &str,
    response: &AccountSyncResponse,
) -> Result<AccountSyncSnapshot, String> {
    if !response.ok {
        return Err("Mac 拒绝了账号同步请求".to_string());
    }
    if response.algorithm != "AES-256-GCM" {
        return Err(format!("不支持的同步加密算法: {}", response.algorithm));
    }

    let nonce_raw = decode_base64url(&response.nonce)?;
    if nonce_raw.len() != 12 {
        return Err("同步加密响应 Nonce 长度无效".to_string());
    }
    let mut nonce_arr = [0u8; 12];
    nonce_arr.copy_from_slice(&nonce_raw);

    let mut buf = decode_base64url(&response.ciphertext)?;
    let key_bytes =
        derive_sync_secret_aes_key(sync_secret, &response.sync_id, device_id, client_nonce)?;
    let unbound = UnboundKey::new(&AES_256_GCM, &key_bytes)
        .map_err(|_| "初始化同步 AES-256-GCM 解密密钥失败".to_string())?;
    let key = LessSafeKey::new(unbound);

    let aad_bytes = sync_secret_aad(&response.sync_id, device_id, client_nonce);
    let plaintext = key
        .open_in_place(
            Nonce::assume_unique_for_key(nonce_arr),
            Aad::from(&aad_bytes),
            &mut buf,
        )
        .map_err(|_| "账号同步快照解密或完整性校验失败，请在 Mac 上重新发起同步".to_string())?;

    serde_json::from_slice::<AccountSyncSnapshot>(plaintext)
        .map_err(|e| format!("解析账号同步快照失败: {e}"))
}

/// Ephemeral X25519 keypair used by the mobile client in 6-digit `confirm_code` sync mode.
pub struct SyncEphemeralKeypair {
    private: agreement::EphemeralPrivateKey,
    pub public_b64: String,
}

pub fn generate_sync_ephemeral_keypair() -> Result<SyncEphemeralKeypair, String> {
    let rng = SystemRandom::new();
    let private = agreement::EphemeralPrivateKey::generate(&agreement::X25519, &rng)
        .map_err(|_| "生成临时 X25519 密钥对失败".to_string())?;
    let pub_key = private
        .compute_public_key()
        .map_err(|_| "计算临时 X25519 公钥失败".to_string())?;
    let public_b64 = encode_base64url(pub_key.as_ref());
    Ok(SyncEphemeralKeypair {
        private,
        public_b64,
    })
}

fn derive_sync_ecdh_aes_key(
    shared_secret: &[u8],
    sync_code: &str,
    sync_id: &str,
    device_id: &str,
    client_nonce: &str,
) -> Result<[u8; 32], String> {
    let mut ikm = Vec::with_capacity(shared_secret.len() + 1 + sync_code.len());
    ikm.extend_from_slice(shared_secret);
    ikm.push(b'|');
    ikm.extend_from_slice(sync_code.trim().as_bytes());

    let salt_input = format!("{sync_id}|{device_id}|{client_nonce}");
    let salt = hkdf::Salt::new(hkdf::HKDF_SHA256, salt_input.as_bytes());
    let prk = salt.extract(&ikm);
    let okm = prk
        .expand(&[SYNC_ECDH_KDF_INFO], Aes256KeyLen)
        .map_err(|_| "派生 ECDH 同步加密密钥失败".to_string())?;
    let mut key_bytes = [0u8; 32];
    okm.fill(&mut key_bytes)
        .map_err(|_| "填充 ECDH 同步加密密钥失败".to_string())?;
    Ok(key_bytes)
}

fn sync_ecdh_aad(
    sync_id: &str,
    device_id: &str,
    client_nonce: &str,
    client_pub_b64: &str,
    server_pub_b64: &str,
) -> Vec<u8> {
    format!(
        "{SYNC_PROOF_PREFIX}:ecdh:{sync_id}:{device_id}:{client_nonce}:{client_pub_b64}:{server_pub_b64}"
    )
    .into_bytes()
}

/// Encrypt `AccountSyncSnapshot` using ephemeral X25519 ECDH + Mac 6-digit `sync_code`.
pub fn encrypt_account_sync_with_ecdh(
    sync_code: &str,
    sync_id: &str,
    device_id: &str,
    client_nonce: &str,
    client_ephemeral_pub_b64: &str,
    snapshot: &AccountSyncSnapshot,
) -> Result<AccountSyncResponse, String> {
    let client_pub_bytes = decode_base64url(client_ephemeral_pub_b64)?;
    if client_pub_bytes.len() != 32 {
        return Err("客户端临时公钥长度无效".to_string());
    }

    let server_kp = generate_sync_ephemeral_keypair()?;
    let server_pub_b64 = server_kp.public_b64.clone();
    let peer_pub = agreement::UnparsedPublicKey::new(&agreement::X25519, &client_pub_bytes);

    let key_bytes = agreement::agree_ephemeral(server_kp.private, &peer_pub, |shared| {
        derive_sync_ecdh_aes_key(shared, sync_code, sync_id, device_id, client_nonce)
    })
    .map_err(|_| "X25519 密钥协商失败".to_string())??;

    let unbound = UnboundKey::new(&AES_256_GCM, &key_bytes)
        .map_err(|_| "初始化 ECDH AES-256-GCM 密钥失败".to_string())?;
    let key = LessSafeKey::new(unbound);

    let nonce_bytes = random_bytes::<12>()?;
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    let aad_bytes = sync_ecdh_aad(
        sync_id,
        device_id,
        client_nonce,
        client_ephemeral_pub_b64.trim(),
        &server_pub_b64,
    );

    let mut in_out =
        serde_json::to_vec(snapshot).map_err(|e| format!("序列化账号同步快照失败: {e}"))?;
    key.seal_in_place_append_tag(nonce, Aad::from(&aad_bytes), &mut in_out)
        .map_err(|_| "AES-256-GCM 加密账号同步快照失败".to_string())?;

    Ok(AccountSyncResponse {
        ok: true,
        algorithm: "AES-256-GCM".to_string(),
        mode: "confirm_code".to_string(),
        sync_id: sync_id.to_string(),
        server_ephemeral_pub: Some(server_pub_b64),
        nonce: encode_base64url(&nonce_bytes),
        ciphertext: encode_base64url(&in_out),
        account_count: snapshot.accounts.len(),
        synced_at: snapshot.synced_at.clone(),
    })
}

/// Decrypt an `AccountSyncResponse` encrypted in `confirm_code` (X25519 ECDH) mode.
pub fn decrypt_account_sync_with_ecdh(
    client_keypair: SyncEphemeralKeypair,
    sync_code: &str,
    device_id: &str,
    client_nonce: &str,
    response: &AccountSyncResponse,
) -> Result<AccountSyncSnapshot, String> {
    if !response.ok {
        return Err("Mac 拒绝了账号同步请求".to_string());
    }
    if response.algorithm != "AES-256-GCM" {
        return Err(format!("不支持的同步加密算法: {}", response.algorithm));
    }
    let server_pub_b64 = response
        .server_ephemeral_pub
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "同步响应缺少服务端临时公钥".to_string())?;
    let server_pub_bytes = decode_base64url(server_pub_b64)?;
    if server_pub_bytes.len() != 32 {
        return Err("服务端临时公钥长度无效".to_string());
    }

    let nonce_raw = decode_base64url(&response.nonce)?;
    if nonce_raw.len() != 12 {
        return Err("同步加密响应 Nonce 长度无效".to_string());
    }
    let mut nonce_arr = [0u8; 12];
    nonce_arr.copy_from_slice(&nonce_raw);

    let client_pub_b64 = client_keypair.public_b64.clone();
    let peer_pub = agreement::UnparsedPublicKey::new(&agreement::X25519, &server_pub_bytes);
    let key_bytes = agreement::agree_ephemeral(client_keypair.private, &peer_pub, |shared| {
        derive_sync_ecdh_aes_key(shared, sync_code, &response.sync_id, device_id, client_nonce)
    })
    .map_err(|_| "X25519 解密密钥协商失败".to_string())??;

    let mut buf = decode_base64url(&response.ciphertext)?;
    let unbound = UnboundKey::new(&AES_256_GCM, &key_bytes)
        .map_err(|_| "初始化 ECDH AES-256-GCM 解密密钥失败".to_string())?;
    let key = LessSafeKey::new(unbound);

    let aad_bytes = sync_ecdh_aad(
        &response.sync_id,
        device_id,
        client_nonce,
        &client_pub_b64,
        server_pub_b64,
    );
    let plaintext = key
        .open_in_place(
            Nonce::assume_unique_for_key(nonce_arr),
            Aad::from(&aad_bytes),
            &mut buf,
        )
        .map_err(|_| "账号同步快照解密或完整性校验失败，请确认同步码正确并重试".to_string())?;

    serde_json::from_slice::<AccountSyncSnapshot>(plaintext)
        .map_err(|e| format!("解析账号同步快照失败: {e}"))
}

// ============================================================================
// mDNS Service Discovery Metadata (`_openbox._tcp.local.`)
// ============================================================================

/// Discovered OpenBox Mac instance advertised via mDNS (`_openbox._tcp.local.`).
/// Intentionally carries only non-sensitive discovery metadata — never tokens.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MdnsDiscoveredMac {
    pub instance_name: String,
    pub fingerprint: String,
    pub mac_name: String,
    pub host: String,
    pub port: u16,
    #[serde(default = "default_mdns_protocol_version")]
    pub protocol_version: u8,
}

fn default_mdns_protocol_version() -> u8 {
    PAIR_PROTOCOL_VERSION
}

fn truncate_utf8_bytes(s: &str, max_bytes: usize) -> String {
    let mut out = String::new();
    for ch in s.chars() {
        if out.len() + ch.len_utf8() > max_bytes {
            break;
        }
        out.push(ch);
    }
    out
}

/// Sanitize a DNS-SD service instance name (RFC 6763: <= 63 UTF-8 octets, no control chars).
pub fn build_mdns_instance_name(mac_name: &str, fingerprint: &str) -> String {
    let clean_name: String = mac_name
        .trim()
        .chars()
        .filter(|c| !c.is_control() && *c != '.')
        .collect();
    let suffix: String = fingerprint
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .rev()
        .take(6)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();

    let base = if clean_name.is_empty() {
        "OpenBox".to_string()
    } else {
        format!("OpenBox-{clean_name}")
    };

    if suffix.is_empty() {
        truncate_utf8_bytes(&base, 63)
    } else {
        let max_prefix = 63usize.saturating_sub(suffix.len() + 1);
        let prefix = truncate_utf8_bytes(&base, max_prefix);
        format!("{prefix}-{suffix}")
    }
}

/// Build the mDNS TXT key-value pairs published by Mac OpenBox.
/// Security invariant: ONLY broadcasts stable `device_fingerprint`, hostname,
/// port, and protocol version — NEVER any `device_token` or `access_token`.
pub fn build_mdns_txt_records(
    device_fingerprint: &str,
    mac_name: &str,
    port: u16,
) -> Vec<(String, String)> {
    let fp = device_fingerprint.trim();
    let clean_host: String = mac_name
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .collect();
    let safe_host = if clean_host.is_empty() {
        "OpenBox Mac".to_string()
    } else {
        truncate_utf8_bytes(&clean_host, 120)
    };

    vec![
        (MDNS_TXT_KEY_FINGERPRINT.to_string(), fp.to_string()),
        (MDNS_TXT_KEY_HOST.to_string(), safe_host),
        (MDNS_TXT_KEY_PORT.to_string(), port.to_string()),
        (
            MDNS_TXT_KEY_VERSION.to_string(),
            PAIR_PROTOCOL_VERSION.to_string(),
        ),
    ]
}

/// Parse mDNS TXT fields into `(fingerprint, mac_name, optional_port, protocol_version)`.
pub fn parse_mdns_txt_records(
    txt: &HashMap<String, String>,
) -> Option<(String, String, Option<u16>, u8)> {
    let fp = txt
        .get(MDNS_TXT_KEY_FINGERPRINT)
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())?
        .to_string();
    let mac_name = txt
        .get(MDNS_TXT_KEY_HOST)
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("OpenBox Mac")
        .to_string();
    let txt_port = txt
        .get(MDNS_TXT_KEY_PORT)
        .and_then(|s| s.trim().parse::<u16>().ok())
        .filter(|p| *p >= 1024);
    let version = txt
        .get(MDNS_TXT_KEY_VERSION)
        .and_then(|s| s.trim().parse::<u8>().ok())
        .unwrap_or(PAIR_PROTOCOL_VERSION);
    Some((fp, mac_name, txt_port, version))
}

/// Check whether `host` is a private/link-local LAN IPv4 address suitable for local reconnect.
pub fn is_valid_lan_ipv4(host: &str) -> bool {
    let Ok(ip) = host.trim().parse::<std::net::Ipv4Addr>() else {
        return false;
    };
    if ip.is_loopback() || ip.is_unspecified() || ip.is_broadcast() || ip.is_multicast() {
        return false;
    }
    let octets = ip.octets();
    ip.is_private()
        || ip.is_link_local()
        || (octets[0] == 100 && (64..=127).contains(&octets[1]))
}

/// Pick the best mDNS candidate matching `target_fingerprint`.
/// Prefers valid private LAN IPv4 addresses over other addresses and rejects invalid ports.
pub fn select_best_mdns_match<'a>(
    candidates: &'a [MdnsDiscoveredMac],
    target_fingerprint: &str,
) -> Option<&'a MdnsDiscoveredMac> {
    let target = target_fingerprint.trim();
    if target.is_empty() {
        return None;
    }
    let matching: Vec<&MdnsDiscoveredMac> = candidates
        .iter()
        .filter(|c| {
            c.fingerprint.trim() == target && c.port >= 1024 && !c.host.trim().is_empty()
        })
        .collect();

    matching
        .iter()
        .copied()
        .find(|c| is_valid_lan_ipv4(&c.host))
        .or_else(|| {
            matching
                .iter()
                .copied()
                .find(|c| c.host.trim().parse::<std::net::Ipv4Addr>().is_ok())
        })
        .or_else(|| matching.into_iter().next())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairing_uri_roundtrip_and_validation() {
        let secret = [0x42u8; 32];
        let uri = build_pairing_uri("192.168.1.88", 8080, "pair_abc123", &secret);
        assert!(uri.starts_with("openbox://pair?"));
        let parsed = parse_pairing_uri(&uri).unwrap();
        assert_eq!(parsed.version, 1);
        assert_eq!(parsed.host, "192.168.1.88");
        assert_eq!(parsed.port, 8080);
        assert_eq!(parsed.pair_id, "pair_abc123");
        assert_eq!(parsed.pair_secret, secret);

        assert!(parse_pairing_uri("https://example.com").is_err());
        assert!(parse_pairing_uri("openbox://pair?v=1&h=192.168.1.1&p=80&i=abc&s=short").is_err());
        assert!(parse_pairing_uri("openbox://pair?v=2&h=192.168.1.1&p=8080&i=abc&s=abc").is_err());
    }

    #[test]
    fn pair_proof_and_aes_gcm_roundtrip() {
        let secret = random_bytes::<32>().unwrap();
        let pair_id = "pair-session-01";
        let client_nonce = "nonce-xyz-999";
        let device_name = "Pixel 9 Pro";
        let platform = "android";

        let proof = compute_pair_proof(&secret, pair_id, client_nonce, device_name, platform);
        assert!(verify_pair_proof(&secret, pair_id, client_nonce, device_name, platform, &proof));
        assert!(!verify_pair_proof(&secret, pair_id, "wrong-nonce", device_name, platform, &proof));
        let wrong_secret = [0x99u8; 32];
        assert!(!verify_pair_proof(&wrong_secret, pair_id, client_nonce, device_name, platform, &proof));

        let payload = PairSecretPayload {
            device_id: "dev-123".to_string(),
            device_token: "tok-super-secret".to_string(),
            mac_fingerprint: "mac-fp-abc".to_string(),
            mac_name: "Star's MacBook Pro".to_string(),
            server_version: "0.0.16".to_string(),
            initial_sync_id: Some("sync-init-1".to_string()),
            initial_sync_secret: Some(encode_base64url(&[0x77u8; 32])),
        };

        let encrypted = encrypt_pair_response(&secret, pair_id, client_nonce, &payload).unwrap();
        assert_eq!(encrypted.algorithm, "AES-256-GCM");
        // Ciphertext must not contain plaintext token
        assert!(!encrypted.ciphertext.contains("tok-super-secret"));

        let decrypted = decrypt_pair_response(&secret, pair_id, client_nonce, &encrypted).unwrap();
        assert_eq!(decrypted, payload);

        // Wrong secret, wrong nonce (AAD mismatch), or tampered ciphertext must fail
        assert!(decrypt_pair_response(&wrong_secret, pair_id, client_nonce, &encrypted).is_err());
        assert!(decrypt_pair_response(&secret, pair_id, "other-nonce", &encrypted).is_err());

        let mut tampered = encrypted.clone();
        let mut raw_ct = decode_base64url(&tampered.ciphertext).unwrap();
        raw_ct[0] ^= 0x01;
        tampered.ciphertext = encode_base64url(&raw_ct);
        assert!(decrypt_pair_response(&secret, pair_id, client_nonce, &tampered).is_err());
    }

    #[test]
    fn sync_uri_and_account_sync_encryption_roundtrips() {
        let secret = random_bytes::<32>().unwrap();
        let uri = build_sync_uri("192.168.1.88", 8080, "dev-42", "sync-01", &secret);
        assert!(uri.starts_with("openbox://sync?"));
        let parsed = parse_sync_uri(&uri).unwrap();
        assert_eq!(parsed.host, "192.168.1.88");
        assert_eq!(parsed.port, 8080);
        assert_eq!(parsed.device_id, "dev-42");
        assert_eq!(parsed.sync_id, "sync-01");
        assert_eq!(parsed.sync_secret, secret);
        assert!(parse_sync_uri("openbox://pair?v=1&h=1.2.3.4&p=8080&i=x&s=y").is_err());

        let code = generate_6_digit_sync_code().unwrap();
        assert_eq!(code.len(), 6);
        assert!(code.bytes().all(|b| b.is_ascii_digit()));

        let mut secrets = HashMap::new();
        secrets.insert(
            "acc-1".to_string(),
            AccountSecret {
                totp_secret: Some("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ".to_string()),
                totp_digits: Some(6),
                totp_period: Some(30),
                totp_algorithm: Some("SHA1".to_string()),
                imap_app_password: Some("supersecretimappass".to_string()),
                calendar_ics_url: Some(
                    "https://calendar.google.com/calendar/ical/secret-token/basic.ics".to_string(),
                ),
            },
        );
        let snapshot = AccountSyncSnapshot {
            version: ACCOUNT_SYNC_SNAPSHOT_VERSION,
            synced_at: "2026-12-09T12:00:00Z".to_string(),
            mac_fingerprint: "mac-fp-1".to_string(),
            mac_name: "Star Mac".to_string(),
            accounts: vec![GoogleAccountRecord {
                id: "acc-1".to_string(),
                email: "star@gmail.com".to_string(),
                label: "主号".to_string(),
                tags: vec!["工作".to_string()],
                color: "#4f5bf0".to_string(),
                chrome_profile_dir: Some("Default".to_string()),
                chrome_profile_name: Some("Default".to_string()),
                avatar_data_url: None,
                recovery_email: None,
                subscription_note: None,
                notes: None,
                custom_links: Vec::new(),
                created_at: "2026-12-09T10:00:00Z".to_string(),
                updated_at: "2026-12-09T11:00:00Z".to_string(),
            }],
            secrets,
        };

        // 1. Session-secret AES-256-GCM mode
        let proof = compute_sync_proof(&secret, "sync-01", "dev-42", "nonce-1");
        assert!(verify_sync_proof(&secret, "sync-01", "dev-42", "nonce-1", &proof));
        assert!(!verify_sync_proof(&secret, "sync-01", "dev-other", "nonce-1", &proof));

        let enc_secret =
            encrypt_account_sync_with_secret(&secret, "sync-01", "dev-42", "nonce-1", &snapshot)
                .unwrap();
        assert!(!enc_secret.ciphertext.contains("GEZDGNBVGY3TQOJQ"));
        assert!(!enc_secret.ciphertext.contains("supersecretimappass"));
        assert!(!enc_secret.ciphertext.contains("secret-token"));

        let dec_secret =
            decrypt_account_sync_with_secret(&secret, "dev-42", "nonce-1", &enc_secret).unwrap();
        assert_eq!(dec_secret, snapshot);
        assert!(
            decrypt_account_sync_with_secret(&[0x11u8; 32], "dev-42", "nonce-1", &enc_secret)
                .is_err()
        );
        assert!(
            decrypt_account_sync_with_secret(&secret, "dev-wrong", "nonce-1", &enc_secret).is_err()
        );

        // 2. 6-digit confirm_code + X25519 ECDH AES-256-GCM mode
        let client_kp = generate_sync_ephemeral_keypair().unwrap();
        let enc_ecdh = encrypt_account_sync_with_ecdh(
            &code,
            "sync-02",
            "dev-42",
            "nonce-2",
            &client_kp.public_b64,
            &snapshot,
        )
        .unwrap();
        assert!(enc_ecdh.server_ephemeral_pub.is_some());
        assert!(!enc_ecdh.ciphertext.contains("GEZDGNBVGY3TQOJQ"));
        assert!(!enc_ecdh.ciphertext.contains("supersecretimappass"));
        assert!(!enc_ecdh.ciphertext.contains("secret-token"));

        let dec_ecdh =
            decrypt_account_sync_with_ecdh(client_kp, &code, "dev-42", "nonce-2", &enc_ecdh)
                .unwrap();
        assert_eq!(dec_ecdh, snapshot);

        // Wrong code must fail decryption
        let wrong_kp = generate_sync_ephemeral_keypair().unwrap();
        assert!(decrypt_account_sync_with_ecdh(
            wrong_kp, "000000", "dev-42", "nonce-2", &enc_ecdh
        )
        .is_err());
    }

    #[test]
    fn mdns_txt_records_never_expose_secrets_and_selects_lan_ipv4() {
        let fp = "mac-a1b2c3d4e5f6";
        let txt = build_mdns_txt_records(fp, "Star's MacBook Pro", 8080);
        let map: HashMap<String, String> = txt.iter().cloned().collect();

        assert_eq!(map.get("fp").map(String::as_str), Some(fp));
        assert_eq!(map.get("host").map(String::as_str), Some("Star's MacBook Pro"));
        assert_eq!(map.get("port").map(String::as_str), Some("8080"));
        assert_eq!(map.get("v").map(String::as_str), Some("1"));
        // Security check: only safe discovery keys may appear
        for (k, _) in &txt {
            assert!(
                matches!(k.as_str(), "fp" | "host" | "port" | "v"),
                "unexpected TXT key: {k}"
            );
            assert!(!k.to_ascii_lowercase().contains("token"));
            assert!(!k.to_ascii_lowercase().contains("secret"));
        }

        let (parsed_fp, parsed_host, parsed_port, parsed_ver) =
            parse_mdns_txt_records(&map).expect("valid TXT map");
        assert_eq!(parsed_fp, fp);
        assert_eq!(parsed_host, "Star's MacBook Pro");
        assert_eq!(parsed_port, Some(8080));
        assert_eq!(parsed_ver, 1);

        let instance = build_mdns_instance_name("Star's.MacBook.Pro", fp);
        assert!(instance.len() <= 63);
        assert!(!instance.contains('.'));
        assert!(instance.ends_with("d4e5f6"));

        assert!(is_valid_lan_ipv4("192.168.1.42"));
        assert!(is_valid_lan_ipv4("10.0.0.5"));
        assert!(is_valid_lan_ipv4("172.16.8.1"));
        assert!(!is_valid_lan_ipv4("127.0.0.1"));
        assert!(!is_valid_lan_ipv4("8.8.8.8"));
        assert!(!is_valid_lan_ipv4("fe80::1"));

        let candidates = vec![
            MdnsDiscoveredMac {
                instance_name: "OtherMac".to_string(),
                fingerprint: "mac-other".to_string(),
                mac_name: "Other".to_string(),
                host: "192.168.1.99".to_string(),
                port: 8080,
                protocol_version: 1,
            },
            MdnsDiscoveredMac {
                instance_name: "StarMac-v6".to_string(),
                fingerprint: fp.to_string(),
                mac_name: "Star's MacBook Pro".to_string(),
                host: "fe80::1234".to_string(),
                port: 8080,
                protocol_version: 1,
            },
            MdnsDiscoveredMac {
                instance_name: "StarMac-v4".to_string(),
                fingerprint: fp.to_string(),
                mac_name: "Star's MacBook Pro".to_string(),
                host: "192.168.50.18".to_string(),
                port: 8888,
                protocol_version: 1,
            },
        ];

        let best = select_best_mdns_match(&candidates, fp).expect("matching candidate");
        assert_eq!(best.host, "192.168.50.18");
        assert_eq!(best.port, 8888);
        assert!(select_best_mdns_match(&candidates, "mac-missing").is_none());
    }
}
