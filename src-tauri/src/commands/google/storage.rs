#[cfg(target_os = "macos")]
use crate::commands::env::home_dir;
#[cfg(any(target_os = "macos", target_os = "windows"))]
use crate::commands::google::chrome::{
    detect_app_signing_mode, scan_chrome_profiles_detailed, scan_chrome_profiles_from_path_detailed,
    ChromeProfileInfo, ChromeScanError,
};
#[cfg(target_os = "macos")]
use crate::commands::google::drive::find_drive_mount_for_email;
#[cfg(any(target_os = "macos", target_os = "windows"))]
use crate::commands::google::totp::parse_totp_input;
#[cfg(any(target_os = "macos", target_os = "windows"))]
use chrono::Utc;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
#[cfg(target_os = "macos")]
use std::io::Write;
use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use uuid::Uuid;

#[cfg(target_os = "macos")]
const KEYCHAIN_SERVICE: &str = "com.starbycove.openbox.google";
#[cfg(target_os = "macos")]
const KEYCHAIN_ACCOUNT: &str = "vault-master-key";
#[cfg(target_os = "macos")]
const ERR_SEC_ITEM_NOT_FOUND_EXIT_CODE: i32 = 44;

static MASTER_KEY_CACHE: OnceLock<Mutex<Option<[u8; 32]>>> = OnceLock::new();
static CUSTOM_MASTER_KEY_STORE: OnceLock<Arc<dyn MasterKeyStore>> = OnceLock::new();
static CUSTOM_STORAGE_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Cross-platform abstraction for obtaining or initializing the 32-byte vault
/// master key used for local AES-256-GCM encryption of `google_secrets.enc`.
///
/// - macOS uses [`MacOsKeychainStore`] backed by the system Keychain.
/// - Android registers an Android Keystore-backed implementation via
///   [`register_master_key_store`] during mobile app setup.
/// - Unit tests can use [`InMemoryKeyStore`] without touching OS keystores.
pub trait MasterKeyStore: Send + Sync {
    fn get_or_create_master_key(&self) -> Result<[u8; 32], String>;
}

/// Pure in-memory [`MasterKeyStore`] for deterministic unit/integration tests.
#[derive(Debug)]
pub struct InMemoryKeyStore {
    key: Mutex<Option<[u8; 32]>>,
}

impl InMemoryKeyStore {
    #[allow(dead_code)]
    pub fn new() -> Self {
        Self {
            key: Mutex::new(None),
        }
    }

    #[allow(dead_code)]
    pub fn from_key(key: [u8; 32]) -> Self {
        Self {
            key: Mutex::new(Some(key)),
        }
    }
}

impl Default for InMemoryKeyStore {
    fn default() -> Self {
        Self::new()
    }
}

impl MasterKeyStore for InMemoryKeyStore {
    fn get_or_create_master_key(&self) -> Result<[u8; 32], String> {
        let mut guard = self.key.lock().map_err(|_| "内存主密钥锁异常".to_string())?;
        if let Some(existing) = *guard {
            return Ok(existing);
        }
        let rng = SystemRandom::new();
        let mut generated = [0u8; 32];
        rng.fill(&mut generated)
            .map_err(|_| "生成主密钥随机数失败".to_string())?;
        *guard = Some(generated);
        Ok(generated)
    }
}

/// Register a platform-specific [`MasterKeyStore`] (e.g. Android Keystore plugin).
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn register_master_key_store(store: Arc<dyn MasterKeyStore>) {
    let _ = CUSTOM_MASTER_KEY_STORE.set(store);
    if let Some(cache) = MASTER_KEY_CACHE.get() {
        if let Ok(mut guard) = cache.lock() {
            *guard = None;
        }
    }
}

/// Override the vault storage directory (used by Android/iOS with `app_data_dir()`).
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn set_storage_dir(dir: PathBuf) {
    let _ = CUSTOM_STORAGE_DIR.set(dir);
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChromeSyncResult {
    pub error_code: String,
    pub signing_mode: String,
    pub accounts: Vec<GoogleAccountView>,
    pub profiles: Vec<ChromeProfileInfo>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct QuickLink {
    pub id: String,
    pub label: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GoogleAccountRecord {
    pub id: String,
    pub email: String,
    pub label: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub color: String,
    pub chrome_profile_dir: Option<String>,
    pub chrome_profile_name: Option<String>,
    pub avatar_data_url: Option<String>,
    pub recovery_email: Option<String>,
    pub subscription_note: Option<String>,
    pub notes: Option<String>,
    #[serde(default)]
    pub custom_links: Vec<QuickLink>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct AccountSecret {
    pub totp_secret: Option<String>,
    pub totp_digits: Option<u32>,
    pub totp_period: Option<u64>,
    pub totp_algorithm: Option<String>,
    pub imap_app_password: Option<String>,
    pub calendar_ics_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GoogleAccountView {
    pub id: String,
    pub email: String,
    pub label: String,
    pub tags: Vec<String>,
    pub color: String,
    pub chrome_profile_dir: Option<String>,
    pub chrome_profile_name: Option<String>,
    pub avatar_data_url: Option<String>,
    pub recovery_email: Option<String>,
    pub subscription_note: Option<String>,
    pub notes: Option<String>,
    pub custom_links: Vec<QuickLink>,
    pub has_totp: bool,
    pub has_imap_password: bool,
    pub has_calendar_ics: bool,
    pub drive_local_path: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveGoogleAccountInput {
    pub id: Option<String>,
    pub email: String,
    pub label: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub color: String,
    pub chrome_profile_dir: Option<String>,
    pub chrome_profile_name: Option<String>,
    pub avatar_data_url: Option<String>,
    pub recovery_email: Option<String>,
    pub subscription_note: Option<String>,
    pub notes: Option<String>,
    #[serde(default)]
    pub custom_links: Vec<QuickLink>,
    pub totp_input: Option<String>,
    pub clear_totp: Option<bool>,
    pub imap_app_password: Option<String>,
    pub clear_imap_app_password: Option<bool>,
    pub calendar_ics_url: Option<String>,
    pub clear_calendar_ics_url: Option<bool>,
}

pub fn app_support_dir() -> PathBuf {
    if let Some(dir) = CUSTOM_STORAGE_DIR.get() {
        return dir.clone();
    }
    #[cfg(target_os = "macos")]
    {
        return home_dir().join("Library/Application Support/com.starbycove.openbox");
    }
    #[cfg(target_os = "windows")]
    {
        let base = std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Users\Default\AppData\Roaming"));
        return base.join("com.starbycove.openbox");
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        std::env::temp_dir().join("openbox")
    }
}

/// Accept only a 32-byte credential blob. The bytes themselves are never written into the error.
pub fn master_key_from_credential_blob(blob: &[u8]) -> Result<[u8; 32], String> {
    if blob.len() != 32 {
        return Err(format!(
            "Windows 凭据管理器里的主密钥长度异常 ({})",
            blob.len()
        ));
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(blob);
    Ok(out)
}

fn accounts_path_in(dir: &Path) -> PathBuf {
    dir.join("google_accounts.json")
}

fn secrets_path_in(dir: &Path) -> PathBuf {
    dir.join("google_secrets.enc")
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn accounts_path() -> PathBuf {
    accounts_path_in(&app_support_dir())
}

fn secrets_path() -> PathBuf {
    secrets_path_in(&app_support_dir())
}

#[cfg(target_os = "macos")]
fn encode_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

#[cfg(target_os = "macos")]
fn decode_hex_32(hex_str: &str) -> Result<[u8; 32], String> {
    let trimmed = hex_str.trim();
    if trimmed.len() != 64 {
        return Err(format!("钥匙串主密钥长度异常 ({})", trimmed.len()));
    }
    let mut out = [0u8; 32];
    let bytes = trimmed.as_bytes();
    for i in 0..32 {
        let hi = (bytes[i * 2] as char)
            .to_digit(16)
            .ok_or_else(|| "钥匙串主密钥格式无效".to_string())?;
        let lo = (bytes[i * 2 + 1] as char)
            .to_digit(16)
            .ok_or_else(|| "钥匙串主密钥格式无效".to_string())?;
        out[i] = ((hi << 4) | lo) as u8;
    }
    Ok(out)
}

#[cfg(target_os = "macos")]
fn parse_keychain_find_result(
    exit_code: Option<i32>,
    stdout: &[u8],
    stderr: &[u8],
) -> Result<Option<[u8; 32]>, String> {
    match exit_code {
        Some(0) => {
            let raw = String::from_utf8_lossy(stdout);
            let key = decode_hex_32(&raw)?;
            Ok(Some(key))
        }
        Some(ERR_SEC_ITEM_NOT_FOUND_EXIT_CODE) => Ok(None),
        Some(code) => {
            let err_text = String::from_utf8_lossy(stderr).trim().to_string();
            if err_text.is_empty() {
                Err(format!(
                    "读取 macOS 钥匙串主密钥失败（退出码 {code}），已阻止重新生成密钥以保护现有凭据"
                ))
            } else {
                Err(format!(
                    "读取 macOS 钥匙串主密钥失败（退出码 {code}: {err_text}），已阻止重新生成密钥以保护现有凭据"
                ))
            }
        }
        None => Err("读取 macOS 钥匙串主密钥进程异常中断，已阻止重新生成密钥以保护现有凭据".to_string()),
    }
}

#[cfg(target_os = "macos")]
fn read_keychain_master_key() -> Result<Option<[u8; 32]>, String> {
    let output = Command::new("/usr/bin/security")
        .args([
            "find-generic-password",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            KEYCHAIN_ACCOUNT,
            "-w",
        ])
        .output()
        .map_err(|e| format!("调用 macOS 钥匙串失败: {e}"))?;

    parse_keychain_find_result(output.status.code(), &output.stdout, &output.stderr)
}

#[cfg(target_os = "macos")]
fn write_keychain_master_key(key: &[u8; 32]) -> Result<(), String> {
    let hex_key = encode_hex(key);
    let mut child = Command::new("/usr/bin/security")
        .arg("-i")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动 macOS 钥匙串写入进程失败: {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        let cmd_line = format!(
            "add-generic-password -U -s {KEYCHAIN_SERVICE} -a {KEYCHAIN_ACCOUNT} -w {hex_key}\n"
        );
        stdin
            .write_all(cmd_line.as_bytes())
            .map_err(|e| format!("写入钥匙串指令失败: {e}"))?;
    }

    let output = child
        .wait_with_output()
        .map_err(|e| format!("等待钥匙串操作失败: {e}"))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("写入 macOS 钥匙串失败: {}", err.trim()));
    }
    Ok(())
}

/// macOS Keychain implementation of [`MasterKeyStore`].
/// Preserves exact compatibility with existing `com.starbycove.openbox.google` items.
#[cfg(target_os = "macos")]
#[derive(Debug, Default)]
pub struct MacOsKeychainStore;

#[cfg(target_os = "macos")]
impl MasterKeyStore for MacOsKeychainStore {
    fn get_or_create_master_key(&self) -> Result<[u8; 32], String> {
        if let Some(existing) = read_keychain_master_key()? {
            Ok(existing)
        } else {
            let rng = SystemRandom::new();
            let mut generated = [0u8; 32];
            rng.fill(&mut generated)
                .map_err(|_| "生成主密钥随机数失败".to_string())?;
            write_keychain_master_key(&generated)?;
            Ok(generated)
        }
    }
}

pub fn default_master_key_store() -> Result<Arc<dyn MasterKeyStore>, String> {
    if let Some(custom) = CUSTOM_MASTER_KEY_STORE.get() {
        return Ok(Arc::clone(custom));
    }
    #[cfg(target_os = "macos")]
    {
        Ok(Arc::new(MacOsKeychainStore))
    }
    #[cfg(target_os = "windows")]
    {
        Ok(Arc::new(super::wincred::WindowsCredentialStore))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Err("当前平台尚未初始化系统密钥库（Android Keystore 插件未注册）".to_string())
    }
}

pub fn get_or_create_master_key() -> Result<[u8; 32], String> {
    let cache = MASTER_KEY_CACHE.get_or_init(|| Mutex::new(None));
    {
        let guard = cache.lock().map_err(|_| "主密钥锁异常".to_string())?;
        if let Some(k) = *guard {
            return Ok(k);
        }
    }

    let store = default_master_key_store()?;
    let key = store.get_or_create_master_key()?;

    if let Ok(mut guard) = cache.lock() {
        *guard = Some(key);
    }
    Ok(key)
}

pub fn encrypt_bytes(key: &[u8; 32], plaintext: &[u8]) -> Result<Vec<u8>, String> {
    let unbound =
        UnboundKey::new(&AES_256_GCM, key).map_err(|_| "初始化加密密钥失败".to_string())?;
    let sealing_key = LessSafeKey::new(unbound);
    let rng = SystemRandom::new();
    let mut nonce_bytes = [0u8; 12];
    rng.fill(&mut nonce_bytes)
        .map_err(|_| "生成随机 Nonce 失败".to_string())?;
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);

    let mut in_out = plaintext.to_vec();
    sealing_key
        .seal_in_place_append_tag(nonce, Aad::empty(), &mut in_out)
        .map_err(|_| "AES-256-GCM 加密失败".to_string())?;

    let mut out = Vec::with_capacity(12 + in_out.len());
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&in_out);
    Ok(out)
}

pub fn decrypt_bytes(key: &[u8; 32], ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    if ciphertext.len() < 12 + 16 {
        return Err("加密保险箱数据损坏或长度不足".to_string());
    }
    let (nonce_bytes, payload) = ciphertext.split_at(12);
    let mut nonce_arr = [0u8; 12];
    nonce_arr.copy_from_slice(nonce_bytes);

    let unbound =
        UnboundKey::new(&AES_256_GCM, key).map_err(|_| "初始化解密密钥失败".to_string())?;
    let opening_key = LessSafeKey::new(unbound);
    let nonce = Nonce::assume_unique_for_key(nonce_arr);

    let mut in_out = payload.to_vec();
    let plain = opening_key
        .open_in_place(nonce, Aad::empty(), &mut in_out)
        .map_err(|_| "解密保险箱失败（密钥不匹配或文件被篡改）".to_string())?;
    Ok(plain.to_vec())
}

pub fn load_accounts_from_dir(dir: &Path) -> Result<Vec<GoogleAccountRecord>, String> {
    let path = accounts_path_in(dir);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let content =
        std::fs::read_to_string(&path).map_err(|e| format!("读取 Google 账号台账失败: {e}"))?;
    let list: Vec<GoogleAccountRecord> =
        serde_json::from_str(&content).map_err(|e| format!("解析 Google 账号台账失败: {e}"))?;
    Ok(list)
}

pub fn save_accounts_to_dir(dir: &Path, accounts: &[GoogleAccountRecord]) -> Result<(), String> {
    let path = accounts_path_in(dir);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;
    }
    let json = serde_json::to_string_pretty(accounts)
        .map_err(|e| format!("序列化账号台账失败: {e}"))?;
    crate::fs_util::atomic_write(&path, json, Some(0o600))
        .map_err(|e| format!("写入账号台账失败: {e}"))?;
    Ok(())
}

pub fn load_secrets_from_dir(
    dir: &Path,
    store: &dyn MasterKeyStore,
) -> Result<HashMap<String, AccountSecret>, String> {
    let path = secrets_path_in(dir);
    if !path.exists() {
        return Ok(HashMap::new());
    }
    let raw = std::fs::read(&path).map_err(|e| format!("读取加密保险箱失败: {e}"))?;
    if raw.is_empty() {
        return Ok(HashMap::new());
    }
    let key = store.get_or_create_master_key()?;
    let plain = decrypt_bytes(&key, &raw)?;
    let map: HashMap<String, AccountSecret> =
        serde_json::from_slice(&plain).map_err(|e| format!("解析加密保险箱失败: {e}"))?;
    Ok(map)
}

pub fn save_secrets_to_dir(
    dir: &Path,
    store: &dyn MasterKeyStore,
    secrets: &HashMap<String, AccountSecret>,
) -> Result<(), String> {
    let path = secrets_path_in(dir);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;
    }
    let key = store.get_or_create_master_key()?;
    let plain =
        serde_json::to_vec(secrets).map_err(|e| format!("序列化加密保险箱失败: {e}"))?;
    let encrypted = encrypt_bytes(&key, &plain)?;
    crate::fs_util::atomic_write(&path, encrypted, Some(0o600))
        .map_err(|e| format!("写入加密保险箱失败: {e}"))?;
    Ok(())
}

/// Export all accounts and secrets from a specific vault directory using the given [`MasterKeyStore`].
#[allow(dead_code)]
pub fn export_vault_snapshot_from_dir(
    dir: &Path,
    store: &dyn MasterKeyStore,
) -> Result<(Vec<GoogleAccountRecord>, HashMap<String, AccountSecret>), String> {
    let accounts = load_accounts_from_dir(dir)?;
    let secrets = if secrets_path_in(dir).exists() {
        load_secrets_from_dir(dir, store)?
    } else {
        HashMap::new()
    };
    Ok((accounts, secrets))
}

/// Export all accounts and secrets from the default vault directory.
/// macOS reads the Keychain master key. Windows reads Credential Manager.
/// The snapshot shape is the same on both, so the Android sync protocol does not change.
pub fn export_vault_snapshot(
) -> Result<(Vec<GoogleAccountRecord>, HashMap<String, AccountSecret>), String> {
    let accounts = load_accounts()?;
    let secrets = if secrets_path().exists() {
        load_secrets()?
    } else {
        HashMap::new()
    };
    Ok((accounts, secrets))
}

/// Atomically replace the local vault snapshot (accounts + re-encrypted secrets)
/// in `dir` using `store`. Used by Android after decrypting an E2E sync snapshot.
#[allow(dead_code)]
pub fn replace_vault_snapshot_in_dir(
    dir: &Path,
    store: &dyn MasterKeyStore,
    accounts: &[GoogleAccountRecord],
    secrets: &HashMap<String, AccountSecret>,
) -> Result<(), String> {
    // Write re-encrypted secrets first so a failure never leaves accounts pointing to stale secrets.
    save_secrets_to_dir(dir, store, secrets)?;
    save_accounts_to_dir(dir, accounts)?;
    Ok(())
}

/// Replace the local vault snapshot in the default app storage directory using the platform [`MasterKeyStore`].
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn replace_vault_snapshot(
    accounts: &[GoogleAccountRecord],
    secrets: &HashMap<String, AccountSecret>,
) -> Result<(), String> {
    let dir = app_support_dir();
    let key = get_or_create_master_key()?;
    let store = InMemoryKeyStore::from_key(key);
    replace_vault_snapshot_in_dir(&dir, &store, accounts, secrets)
}

pub fn load_accounts() -> Result<Vec<GoogleAccountRecord>, String> {
    load_accounts_from_dir(&app_support_dir())
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub fn save_accounts(accounts: &[GoogleAccountRecord]) -> Result<(), String> {
    let path = accounts_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;
    }
    let json = serde_json::to_string_pretty(accounts)
        .map_err(|e| format!("序列化账号台账失败: {e}"))?;
    crate::fs_util::atomic_write(&path, json, None).map_err(|e| format!("写入账号台账失败: {e}"))?;
    Ok(())
}

pub fn load_secrets() -> Result<HashMap<String, AccountSecret>, String> {
    let path = secrets_path();
    if !path.exists() {
        return Ok(HashMap::new());
    }
    let raw = std::fs::read(&path).map_err(|e| format!("读取加密保险箱失败: {e}"))?;
    if raw.is_empty() {
        return Ok(HashMap::new());
    }
    let key = get_or_create_master_key()?;
    let plain = decrypt_bytes(&key, &raw)?;
    let map: HashMap<String, AccountSecret> =
        serde_json::from_slice(&plain).map_err(|e| format!("解析加密保险箱失败: {e}"))?;
    Ok(map)
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub fn save_secrets(secrets: &HashMap<String, AccountSecret>) -> Result<(), String> {
    let path = secrets_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败: {e}"))?;
    }
    let key = get_or_create_master_key()?;
    let plain =
        serde_json::to_vec(secrets).map_err(|e| format!("序列化加密保险箱失败: {e}"))?;
    let encrypted = encrypt_bytes(&key, &plain)?;
    crate::fs_util::atomic_write(&path, encrypted, Some(0o600))
        .map_err(|e| format!("写入加密保险箱失败: {e}"))?;
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn secret_is_empty(s: &AccountSecret) -> bool {
    s.totp_secret.is_none() && s.imap_app_password.is_none() && s.calendar_ics_url.is_none()
}

pub fn to_account_view(
    rec: &GoogleAccountRecord,
    secret: Option<&AccountSecret>,
) -> GoogleAccountView {
    #[cfg(target_os = "macos")]
    let drive_local_path = find_drive_mount_for_email(&rec.email);
    #[cfg(not(target_os = "macos"))]
    let drive_local_path = None;

    GoogleAccountView {
        id: rec.id.clone(),
        email: rec.email.clone(),
        label: rec.label.clone(),
        tags: rec.tags.clone(),
        color: rec.color.clone(),
        chrome_profile_dir: rec.chrome_profile_dir.clone(),
        chrome_profile_name: rec.chrome_profile_name.clone(),
        avatar_data_url: rec.avatar_data_url.clone(),
        recovery_email: rec.recovery_email.clone(),
        subscription_note: rec.subscription_note.clone(),
        notes: rec.notes.clone(),
        custom_links: rec.custom_links.clone(),
        has_totp: secret.and_then(|s| s.totp_secret.as_ref()).is_some(),
        has_imap_password: secret.and_then(|s| s.imap_app_password.as_ref()).is_some(),
        has_calendar_ics: secret.and_then(|s| s.calendar_ics_url.as_ref()).is_some(),
        drive_local_path,
        created_at: rec.created_at.clone(),
        updated_at: rec.updated_at.clone(),
    }
}

pub fn list_google_accounts_impl() -> Result<Vec<GoogleAccountView>, String> {
    let accounts = load_accounts()?;
    let secrets = if secrets_path().exists() {
        load_secrets()?
    } else {
        HashMap::new()
    };
    Ok(accounts
        .iter()
        .map(|rec| to_account_view(rec, secrets.get(&rec.id)))
        .collect())
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn sync_accounts_with_chrome_scan(
    scan_res: Result<Vec<ChromeProfileInfo>, ChromeScanError>,
) -> Result<ChromeSyncResult, String> {
    let signing_mode = detect_app_signing_mode();
    let chrome_profiles = match scan_res {
        Ok(list) => list,
        Err(err) => {
            let accounts = list_google_accounts_impl().unwrap_or_default();
            return Ok(ChromeSyncResult {
                error_code: err.code().to_string(),
                signing_mode,
                accounts,
                profiles: Vec::new(),
                message: Some(err.message().to_string()),
            });
        }
    };

    let mut accounts = load_accounts()?;
    let now = Utc::now().to_rfc3339();
    let mut any_changed = false;

    for rec in &mut accounts {
        let matched = chrome_profiles
            .iter()
            .find(|cp| {
                cp.email
                    .as_deref()
                    .map(|e| e.eq_ignore_ascii_case(&rec.email))
                    .unwrap_or(false)
            })
            .or_else(|| {
                let dir = rec.chrome_profile_dir.as_deref()?;
                chrome_profiles.iter().find(|cp| {
                    cp.profile_dir == dir
                        && cp
                            .email
                            .as_deref()
                            .map(|e| e.eq_ignore_ascii_case(&rec.email))
                            .unwrap_or(true)
                })
            });

        let Some(cp) = matched else {
            continue;
        };

        let old_profile_name = rec.chrome_profile_name.clone();
        let mut changed = false;

        if rec.chrome_profile_dir.as_deref() != Some(cp.profile_dir.as_str()) {
            rec.chrome_profile_dir = Some(cp.profile_dir.clone());
            changed = true;
        }
        if rec.chrome_profile_name.as_deref() != Some(cp.name.as_str()) {
            rec.chrome_profile_name = Some(cp.name.clone());
            changed = true;
        }
        if rec.avatar_data_url != cp.avatar_data_url {
            rec.avatar_data_url = cp.avatar_data_url.clone();
            changed = true;
        }

        if old_profile_name.as_deref() == Some(rec.label.as_str()) && rec.label != cp.name {
            rec.label = cp.name.clone();
            changed = true;
        } else if let Some(ref g) = cp.gaia_name {
            let email_prefix = rec.email.split('@').next().unwrap_or("");
            if (rec.label.trim().is_empty() || rec.label.eq_ignore_ascii_case(email_prefix))
                && rec.label != *g
            {
                rec.label = g.clone();
                changed = true;
            }
        }

        if changed {
            rec.updated_at = now.clone();
            any_changed = true;
        }
    }

    if any_changed {
        save_accounts(&accounts)?;
    }

    let secrets = if secrets_path().exists() {
        load_secrets()?
    } else {
        HashMap::new()
    };
    let views = accounts
        .iter()
        .map(|rec| to_account_view(rec, secrets.get(&rec.id)))
        .collect();

    Ok(ChromeSyncResult {
        error_code: "ok".to_string(),
        signing_mode,
        accounts: views,
        profiles: chrome_profiles,
        message: None,
    })
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub fn sync_google_accounts_from_chrome_impl() -> Result<ChromeSyncResult, String> {
    sync_accounts_with_chrome_scan(scan_chrome_profiles_detailed())
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub fn sync_google_accounts_from_chrome_path_impl(path: &str) -> Result<ChromeSyncResult, String> {
    let trimmed = path.trim();
    sync_accounts_with_chrome_scan(scan_chrome_profiles_from_path_detailed(
        std::path::Path::new(trimmed),
    ))
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn normalize_opt_string(v: Option<String>) -> Option<String> {
    v.and_then(|s| {
        let trimmed = s.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    })
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub fn save_google_account_impl(input: SaveGoogleAccountInput) -> Result<GoogleAccountView, String> {
    let email = input.email.trim().to_lowercase();
    if email.is_empty() || !email.contains('@') {
        return Err("请输入有效的 Google 邮箱地址".to_string());
    }
    let label = {
        let l = input.label.trim();
        if l.is_empty() {
            email.split('@').next().unwrap_or(&email).to_string()
        } else {
            l.to_string()
        }
    };

    let now = Utc::now().to_rfc3339();
    let mut accounts = load_accounts()?;

    let target_id = input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    let (record_id, existing_idx) = if let Some(ref id) = target_id {
        let idx = accounts.iter().position(|a| &a.id == id);
        (id.clone(), idx)
    } else {
        (Uuid::new_v4().to_string(), None)
    };

    // Prevent duplicate email across different account entries
    if accounts
        .iter()
        .any(|a| a.email.eq_ignore_ascii_case(&email) && a.id != record_id)
    {
        return Err(format!("邮箱 {email} 已存在，请直接编辑对应账号"));
    }

    let tags: Vec<String> = input
        .tags
        .into_iter()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .collect();

    let custom_links: Vec<QuickLink> = input
        .custom_links
        .into_iter()
        .filter_map(|link| {
            let lbl = link.label.trim().to_string();
            let u = link.url.trim().to_string();
            if lbl.is_empty() || u.is_empty() {
                None
            } else {
                Some(QuickLink {
                    id: if link.id.trim().is_empty() {
                        Uuid::new_v4().to_string()
                    } else {
                        link.id
                    },
                    label: lbl,
                    url: u,
                })
            }
        })
        .collect();

    let created_at = existing_idx
        .map(|i| accounts[i].created_at.clone())
        .unwrap_or_else(|| now.clone());

    let record = GoogleAccountRecord {
        id: record_id.clone(),
        email,
        label,
        tags,
        color: if input.color.trim().is_empty() {
            "#2563eb".to_string()
        } else {
            input.color.trim().to_string()
        },
        chrome_profile_dir: normalize_opt_string(input.chrome_profile_dir),
        chrome_profile_name: normalize_opt_string(input.chrome_profile_name),
        avatar_data_url: normalize_opt_string(input.avatar_data_url),
        recovery_email: normalize_opt_string(input.recovery_email),
        subscription_note: normalize_opt_string(input.subscription_note),
        notes: normalize_opt_string(input.notes),
        custom_links,
        created_at,
        updated_at: now,
    };

    // Check if any secret mutation is requested before potentially triggering Keychain
    let has_secret_mutation = input.clear_totp.unwrap_or(false)
        || input.clear_imap_app_password.unwrap_or(false)
        || input.clear_calendar_ics_url.unwrap_or(false)
        || normalize_opt_string(input.totp_input.clone()).is_some()
        || normalize_opt_string(input.imap_app_password.clone()).is_some()
        || normalize_opt_string(input.calendar_ics_url.clone()).is_some();

    let mut secrets = if secrets_path().exists() || has_secret_mutation {
        load_secrets()?
    } else {
        HashMap::new()
    };

    if has_secret_mutation {
        let mut sec = secrets.get(&record_id).cloned().unwrap_or_default();

        if input.clear_totp.unwrap_or(false) {
            sec.totp_secret = None;
            sec.totp_digits = None;
            sec.totp_period = None;
            sec.totp_algorithm = None;
        } else if let Some(raw_totp) = normalize_opt_string(input.totp_input) {
            let parsed = parse_totp_input(&raw_totp)?;
            sec.totp_secret = Some(parsed.secret_base32);
            sec.totp_digits = Some(parsed.digits);
            sec.totp_period = Some(parsed.period);
            sec.totp_algorithm = Some(parsed.algorithm);
        }

        if input.clear_imap_app_password.unwrap_or(false) {
            sec.imap_app_password = None;
        } else if let Some(raw_pw) = normalize_opt_string(input.imap_app_password) {
            let cleaned: String = raw_pw.chars().filter(|c| !c.is_whitespace()).collect();
            if cleaned.is_empty() {
                return Err("Gmail 应用专用密码不能为空".to_string());
            }
            sec.imap_app_password = Some(cleaned);
        }

        if input.clear_calendar_ics_url.unwrap_or(false) {
            sec.calendar_ics_url = None;
        } else if let Some(raw_ics) = normalize_opt_string(input.calendar_ics_url) {
            if !raw_ics.starts_with("https://") && !raw_ics.starts_with("http://") {
                return Err("日历 .ics 地址必须以 https:// 或 http:// 开头".to_string());
            }
            sec.calendar_ics_url = Some(raw_ics);
        }

        if secret_is_empty(&sec) {
            secrets.remove(&record_id);
        } else {
            secrets.insert(record_id.clone(), sec);
        }
        save_secrets(&secrets)?;
    }

    if let Some(idx) = existing_idx {
        accounts[idx] = record.clone();
    } else {
        accounts.push(record.clone());
    }
    save_accounts(&accounts)?;

    Ok(to_account_view(&record, secrets.get(&record_id)))
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub fn delete_google_account_impl(id: &str) -> Result<(), String> {
    let mut accounts = load_accounts()?;
    let before = accounts.len();
    accounts.retain(|a| a.id != id);
    if accounts.len() == before {
        return Err("未找到指定账号".to_string());
    }
    save_accounts(&accounts)?;

    if secrets_path().exists() {
        let mut secrets = load_secrets()?;
        if secrets.remove(id).is_some() {
            save_secrets(&secrets)?;
        }
    }
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub fn reorder_google_accounts_impl(
    ordered_ids: Vec<String>,
) -> Result<Vec<GoogleAccountView>, String> {
    let accounts = load_accounts()?;
    let mut by_id: HashMap<String, GoogleAccountRecord> =
        accounts.iter().cloned().map(|a| (a.id.clone(), a)).collect();

    let mut reordered = Vec::with_capacity(accounts.len());
    for id in ordered_ids {
        if let Some(rec) = by_id.remove(&id) {
            reordered.push(rec);
        }
    }
    for acc in accounts {
        if let Some(rec) = by_id.remove(&acc.id) {
            reordered.push(rec);
        }
    }

    save_accounts(&reordered)?;

    let secrets = if secrets_path().exists() {
        load_secrets()?
    } else {
        HashMap::new()
    };
    Ok(reordered
        .iter()
        .map(|rec| to_account_view(rec, secrets.get(&rec.id)))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_aes_gcm_roundtrip_and_tamper_detection() {
        let key = [0x42u8; 32];
        let msg = b"totp_secret=JBSWY3DPEHPK3PXP&imap=abcdefghijklmnop";
        let encrypted = encrypt_bytes(&key, msg).expect("encrypt should succeed");
        assert_ne!(encrypted, msg);

        let decrypted = decrypt_bytes(&key, &encrypted).expect("decrypt should succeed");
        assert_eq!(decrypted, msg);

        // Tamper one byte in ciphertext
        let mut tampered = encrypted.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 0xff;
        assert!(decrypt_bytes(&key, &tampered).is_err());

        // Wrong key should fail
        let wrong_key = [0x24u8; 32];
        assert!(decrypt_bytes(&wrong_key, &encrypted).is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn test_keychain_find_result_distinguishes_not_found_from_other_errors() {
        let valid_hex = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n";
        let found = parse_keychain_find_result(Some(0), valid_hex.as_bytes(), b"").unwrap();
        assert!(found.is_some());

        // Only exit code 44 (errSecItemNotFound) should yield Ok(None)
        let not_found =
            parse_keychain_find_result(Some(44), b"", b"SecKeychainSearchCopyNext: item not found")
                .unwrap();
        assert_eq!(not_found, None);

        // Keychain locked (36) or user denied (128) or generic error (51) must return Err
        for code in [1, 36, 51, 128] {
            let res = parse_keychain_find_result(Some(code), b"", b"User interaction is not allowed");
            assert!(res.is_err(), "exit code {code} must fail instead of returning Ok(None)");
        }

        // Terminated by signal (None) must also return Err
        assert!(parse_keychain_find_result(None, b"", b"").is_err());

        // Corrupted stdout on exit 0 must fail
        assert!(parse_keychain_find_result(Some(0), b"short", b"").is_err());
    }

    #[test]
    fn credential_blob_rejects_any_length_other_than_32_without_echoing_bytes() {
        assert!(master_key_from_credential_blob(&[1, 2, 3]).is_err());
        let key = master_key_from_credential_blob(&[7u8; 32]).unwrap();
        assert_eq!(key, [7u8; 32]);
        let err = master_key_from_credential_blob(b"secret-password-should-not-appear").unwrap_err();
        assert!(!err.contains("secret-password"));
    }

    #[test]
    fn account_record_json_does_not_carry_secret_fields() {
        let record = GoogleAccountRecord {
            id: "acc".into(),
            email: "a@gmail.com".into(),
            label: "A".into(),
            tags: Vec::new(),
            color: "#2563eb".into(),
            chrome_profile_dir: None,
            chrome_profile_name: None,
            avatar_data_url: None,
            recovery_email: None,
            subscription_note: None,
            notes: None,
            custom_links: Vec::new(),
            created_at: "2026-12-10T00:00:00Z".into(),
            updated_at: "2026-12-10T00:00:00Z".into(),
        };
        let json = serde_json::to_string(&record).unwrap();
        assert!(!json.contains("totp"));
        assert!(!json.contains("imap"));
        assert!(!json.contains("calendar_ics"));
        assert!(!json.contains("password"));
    }

    #[test]
    fn test_master_key_store_encrypted_vault_roundtrip_and_key_isolation() {
        let tmp = std::env::temp_dir().join(format!(
            "openbox-vault-keystore-test-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&tmp).unwrap();

        let store_a = InMemoryKeyStore::new();
        let store_b = InMemoryKeyStore::new();
        // Lazy generation should be stable across calls on the same store
        let key_a_1 = store_a.get_or_create_master_key().unwrap();
        let key_a_2 = store_a.get_or_create_master_key().unwrap();
        assert_eq!(key_a_1, key_a_2);
        assert_ne!(key_a_1, store_b.get_or_create_master_key().unwrap());

        let accounts = vec![GoogleAccountRecord {
            id: "acc-1".to_string(),
            email: "alice@gmail.com".to_string(),
            label: "Alice Work".to_string(),
            tags: vec!["work".to_string()],
            color: "#4f5bf0".to_string(),
            chrome_profile_dir: Some("Default".to_string()),
            chrome_profile_name: Some("Work".to_string()),
            avatar_data_url: None,
            recovery_email: None,
            subscription_note: None,
            notes: None,
            custom_links: Vec::new(),
            created_at: "2026-12-09T00:00:00Z".to_string(),
            updated_at: "2026-12-09T00:00:00Z".to_string(),
        }];
        let mut secrets = HashMap::new();
        secrets.insert(
            "acc-1".to_string(),
            AccountSecret {
                totp_secret: Some("JBSWY3DPEHPK3PXP".to_string()),
                totp_digits: Some(6),
                totp_period: Some(30),
                totp_algorithm: Some("SHA1".to_string()),
                imap_app_password: Some("abcd efgh ijkl mnop".to_string()),
                calendar_ics_url: Some(
                    "https://calendar.google.com/calendar/ical/private-secret/basic.ics"
                        .to_string(),
                ),
            },
        );

        replace_vault_snapshot_in_dir(&tmp, &store_a, &accounts, &secrets).unwrap();

        // Encrypted file on disk must never contain plaintext secrets
        let raw_enc = std::fs::read(tmp.join("google_secrets.enc")).unwrap();
        let raw_str = String::from_utf8_lossy(&raw_enc);
        assert!(!raw_str.contains("JBSWY3DPEHPK3PXP"));
        assert!(!raw_str.contains("abcd efgh ijkl mnop"));
        assert!(!raw_str.contains("private-secret"));

        // Decryption with the same store succeeds
        let (loaded_accounts, loaded_secrets) =
            export_vault_snapshot_from_dir(&tmp, &store_a).unwrap();
        assert_eq!(loaded_accounts, accounts);
        assert_eq!(loaded_secrets, secrets);

        // Decryption with a different MasterKeyStore must fail
        assert!(load_secrets_from_dir(&tmp, &store_b).is_err());

        // Re-encrypting snapshot with store_b replaces both accounts and secrets cleanly
        replace_vault_snapshot_in_dir(&tmp, &store_b, &[], &HashMap::new()).unwrap();
        let (after_acc, after_sec) = export_vault_snapshot_from_dir(&tmp, &store_b).unwrap();
        assert!(after_acc.is_empty());
        assert!(after_sec.is_empty());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
