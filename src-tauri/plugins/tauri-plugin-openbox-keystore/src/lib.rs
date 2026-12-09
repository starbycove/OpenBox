//! Lightweight Tauri Mobile plugin backed by Android Keystore.
//!
//! On Android, [`KeystorePlugin.kt`](../android/src/main/java/com/starbycove/openbox/keystore/KeystorePlugin.kt)
//! creates a non-exportable AES-256-GCM wrapping key inside `AndroidKeyStore`
//! and uses it to wrap/unwrap a randomly generated 32-byte vault master key
//! stored in app-private `SharedPreferences`. Rust receives the unwrapped
//! 32-byte key in memory to run cross-platform AES-256-GCM vault operations.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use serde::Deserialize;
#[cfg(target_os = "android")]
use tauri::{
    plugin::{Builder, PluginHandle, TauriPlugin},
    Manager, Runtime,
};

#[cfg(target_os = "android")]
const PLUGIN_IDENTIFIER: &str = "com.starbycove.openbox.keystore";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MasterKeyResponse {
    pub key_b64: String,
    #[serde(default)]
    pub created: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HasMasterKeyResponse {
    pub exists: bool,
}

/// Decode and validate a 32-byte Base64URL-encoded master key returned by the Android plugin.
pub fn decode_master_key_b64(key_b64: &str) -> Result<[u8; 32], String> {
    let raw = URL_SAFE_NO_PAD
        .decode(key_b64.trim())
        .map_err(|_| "Android Keystore 返回的主密钥编码无效".to_string())?;
    if raw.len() != 32 {
        return Err(format!(
            "Android Keystore 返回的主密钥长度异常（期望 32 字节，实际 {} 字节）",
            raw.len()
        ));
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&raw);
    Ok(out)
}

#[cfg(target_os = "android")]
pub struct OpenboxKeystore<R: Runtime>(PluginHandle<R>);

#[cfg(target_os = "android")]
impl<R: Runtime> OpenboxKeystore<R> {
    pub fn get_or_create_master_key(&self) -> Result<[u8; 32], String> {
        let resp: MasterKeyResponse = self
            .0
            .run_mobile_plugin("getOrCreateMasterKey", serde_json::json!({}))
            .map_err(|e| format!("调用 Android Keystore 插件失败: {e}"))?;
        let _ = resp.created;
        decode_master_key_b64(&resp.key_b64)
    }

    pub fn has_master_key(&self) -> Result<bool, String> {
        let resp: HasMasterKeyResponse = self
            .0
            .run_mobile_plugin("hasMasterKey", serde_json::json!({}))
            .map_err(|e| format!("查询 Android Keystore 状态失败: {e}"))?;
        Ok(resp.exists)
    }
}

#[cfg(target_os = "android")]
pub trait OpenboxKeystoreExt<R: Runtime> {
    fn openbox_keystore(&self) -> &OpenboxKeystore<R>;
}

#[cfg(target_os = "android")]
impl<R: Runtime, T: Manager<R>> OpenboxKeystoreExt<R> for T {
    fn openbox_keystore(&self) -> &OpenboxKeystore<R> {
        self.state::<OpenboxKeystore<R>>().inner()
    }
}

#[cfg(target_os = "android")]
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("openbox-keystore")
        .setup(|app, api| {
            let handle = api.register_android_plugin(PLUGIN_IDENTIFIER, "KeystorePlugin")?;
            app.manage(OpenboxKeystore(handle));
            Ok(())
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_valid_32_byte_base64url_key_and_rejects_invalid_inputs() {
        let expected = [0xABu8; 32];
        let encoded = URL_SAFE_NO_PAD.encode(expected);
        let decoded = decode_master_key_b64(&encoded).expect("valid 32-byte key");
        assert_eq!(decoded, expected);

        assert!(decode_master_key_b64("").is_err());
        assert!(decode_master_key_b64("not!valid@base64").is_err());
        let short = URL_SAFE_NO_PAD.encode([0x11u8; 16]);
        assert!(decode_master_key_b64(&short).is_err());
    }
}
