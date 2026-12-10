//! Lightweight Tauri Mobile plugin bridging Android native M3 capabilities:
//! - NSD / mDNS discovery for `_openbox._tcp.local.`
//! - Share Sheet (`ACTION_SEND` / `ACTION_SEND_MULTIPLE`) intent staging
//! - `BiometricPrompt` authentication (biometrics + device credential)
//! - Window flags: `FLAG_SECURE` (privacy shield) & `FLAG_KEEP_SCREEN_ON`

use serde::{Deserialize, Serialize};
#[cfg(target_os = "android")]
use tauri::{
    plugin::{Builder, PluginHandle, TauriPlugin},
    Manager, Runtime,
};

#[cfg(target_os = "android")]
const PLUGIN_IDENTIFIER: &str = "com.starbycove.openbox.android";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredMdnsService {
    #[serde(default)]
    pub instance_name: String,
    pub fingerprint: String,
    #[serde(default)]
    pub mac_name: String,
    pub host: String,
    pub port: u16,
    #[serde(default = "default_protocol_version")]
    pub protocol_version: u8,
}

fn default_protocol_version() -> u8 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DiscoverMdnsResponse {
    #[serde(default)]
    pub services: Vec<DiscoveredMdnsService>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SharedFileItem {
    pub name: String,
    pub mime: String,
    pub size: u64,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IncomingSharePayload {
    pub id: String,
    /// `"text"` | `"files"` | `"mixed"`
    pub kind: String,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub subject: Option<String>,
    #[serde(default)]
    pub files: Vec<SharedFileItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PendingShareResponse {
    #[serde(default)]
    pub payload: Option<IncomingSharePayload>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BiometricCapability {
    pub available: bool,
    pub biometric_available: bool,
    pub device_credential_available: bool,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BiometricAuthResult {
    pub authenticated: bool,
    #[serde(default)]
    pub cancelled: bool,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FlagResponse {
    enabled: bool,
}

/// Normalize an incoming share payload: trims text/subject, filters out empty file paths,
/// and recomputes `kind` cleanly. Returns `None` if nothing actionable remains.
pub fn normalize_share_payload(mut payload: IncomingSharePayload) -> Option<IncomingSharePayload> {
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

#[cfg(target_os = "android")]
pub struct OpenboxAndroid<R: Runtime>(PluginHandle<R>);

#[cfg(target_os = "android")]
impl<R: Runtime> OpenboxAndroid<R> {
    pub fn discover_mac_services(
        &self,
        timeout_ms: u32,
        target_fingerprint: Option<&str>,
    ) -> Result<Vec<DiscoveredMdnsService>, String> {
        let resp: DiscoverMdnsResponse = self
            .0
            .run_mobile_plugin(
                "discoverMacServices",
                serde_json::json!({
                    "timeoutMs": timeout_ms,
                    "targetFingerprint": target_fingerprint,
                }),
            )
            .map_err(|e| format!("调用 Android NSD/mDNS 发现失败: {e}"))?;
        Ok(resp.services)
    }

    pub fn get_pending_share(&self) -> Result<Option<IncomingSharePayload>, String> {
        let resp: PendingShareResponse = self
            .0
            .run_mobile_plugin("getPendingShare", serde_json::json!({}))
            .map_err(|e| format!("读取系统分享数据失败: {e}"))?;
        Ok(resp.payload.and_then(normalize_share_payload))
    }

    pub fn clear_pending_share(&self) -> Result<(), String> {
        let _: serde_json::Value = self
            .0
            .run_mobile_plugin("clearPendingShare", serde_json::json!({}))
            .map_err(|e| format!("清理系统分享缓存失败: {e}"))?;
        Ok(())
    }

    pub fn get_biometric_capability(&self) -> Result<BiometricCapability, String> {
        self.0
            .run_mobile_plugin("getBiometricCapability", serde_json::json!({}))
            .map_err(|e| format!("查询设备生物识别能力失败: {e}"))
    }

    pub fn authenticate_biometric(
        &self,
        title: Option<&str>,
        subtitle: Option<&str>,
        description: Option<&str>,
    ) -> Result<BiometricAuthResult, String> {
        self.0
            .run_mobile_plugin(
                "authenticateBiometric",
                serde_json::json!({
                    "title": title,
                    "subtitle": subtitle,
                    "description": description,
                }),
            )
            .map_err(|e| format!("调用系统生物识别认证失败: {e}"))
    }

    pub fn set_privacy_screen(&self, enabled: bool) -> Result<bool, String> {
        let resp: FlagResponse = self
            .0
            .run_mobile_plugin("setPrivacyScreen", serde_json::json!({ "enabled": enabled }))
            .map_err(|e| format!("切换防窥保护失败: {e}"))?;
        Ok(resp.enabled)
    }

    pub fn set_keep_screen_on(&self, enabled: bool) -> Result<bool, String> {
        let resp: FlagResponse = self
            .0
            .run_mobile_plugin("setKeepScreenOn", serde_json::json!({ "enabled": enabled }))
            .map_err(|e| format!("切换屏幕常亮失败: {e}"))?;
        Ok(resp.enabled)
    }

    /// Opens the in-app QR screen. Resolves only after the user finishes or the screen cannot open.
    /// `status` is `ok`, `denied`, `cancelled`, or `unavailable`.
    pub fn scan_qr(&self) -> Result<serde_json::Value, String> {
        self.0
            .run_mobile_plugin("scanQr", serde_json::json!({}))
            .map_err(|e| format!("打开扫码界面失败: {e}"))
    }
}

#[cfg(target_os = "android")]
pub trait OpenboxAndroidExt<R: Runtime> {
    fn openbox_android(&self) -> &OpenboxAndroid<R>;
}

#[cfg(target_os = "android")]
impl<R: Runtime, T: Manager<R>> OpenboxAndroidExt<R> for T {
    fn openbox_android(&self) -> &OpenboxAndroid<R> {
        self.state::<OpenboxAndroid<R>>().inner()
    }
}

#[cfg(target_os = "android")]
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("openbox-android")
        .setup(|app, api| {
            let handle = api.register_android_plugin(PLUGIN_IDENTIFIER, "OpenboxAndroidPlugin")?;
            app.manage(OpenboxAndroid(handle));
            Ok(())
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_share_payloads_and_drops_empty() {
        let empty = IncomingSharePayload {
            id: "b1".to_string(),
            kind: "text".to_string(),
            text: Some("   ".to_string()),
            subject: None,
            files: vec![],
        };
        assert!(normalize_share_payload(empty).is_none());

        let text_only = IncomingSharePayload {
            id: "b2".to_string(),
            kind: "files".to_string(),
            text: Some("  https://example.com  ".to_string()),
            subject: Some("  Link  ".to_string()),
            files: vec![],
        };
        let norm = normalize_share_payload(text_only).unwrap();
        assert_eq!(norm.kind, "text");
        assert_eq!(norm.text.as_deref(), Some("https://example.com"));
        assert_eq!(norm.subject.as_deref(), Some("Link"));

        let mixed = IncomingSharePayload {
            id: "b3".to_string(),
            kind: "files".to_string(),
            text: Some("Check this photo".to_string()),
            subject: None,
            files: vec![
                SharedFileItem {
                    name: "photo.jpg".to_string(),
                    mime: "image/jpeg".to_string(),
                    size: 1024,
                    path: "/cache/photo.jpg".to_string(),
                },
                SharedFileItem {
                    name: "".to_string(),
                    mime: "application/octet-stream".to_string(),
                    size: 0,
                    path: "".to_string(),
                },
            ],
        };
        let norm_mixed = normalize_share_payload(mixed).unwrap();
        assert_eq!(norm_mixed.kind, "mixed");
        assert_eq!(norm_mixed.files.len(), 1);
    }
}
