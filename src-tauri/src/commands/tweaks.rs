use crate::commands::env::home_dir;
use crate::commands::installer::{admin_shell_lock, extract_app_icon_data_url, shell_quote};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};
use tokio::process::Command;
use tokio::sync::Semaphore;

#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn CGSMainConnectionID() -> i32;
    fn CGSSetSwipeScrollDirection(cid: i32, dir: bool);
}

static KEEP_AWAKE_CHILD: OnceLock<Mutex<Option<Child>>> = OnceLock::new();

fn keep_awake_slot() -> &'static Mutex<Option<Child>> {
    KEEP_AWAKE_CHILD.get_or_init(|| Mutex::new(None))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MacTweaksStatus {
    /// true = 自然滚动（触控板默认），false = 传统滚轮（外接鼠标推荐）
    pub natural_scroll: bool,
    /// true = 长按按键连续输入（关闭重音选字框），false = 系统默认长按弹重音框
    pub key_repeat: bool,
    /// 触控板三指拖移
    pub three_finger_drag: bool,
    /// 防休眠（caffeinate -di）
    pub keep_awake: bool,
    /// macOS 控制中心 Night Shift 总开关。只切换开/关，不改色温、时间表或亮度。
    pub night_shift: bool,
    /// 刘海屏菜单栏紧凑图标间距
    pub menubar_compact: bool,
    /// Finder 显示隐藏文件
    pub show_hidden_files: bool,
    /// Finder 显示所有文件扩展名
    pub show_all_extensions: bool,
    /// Finder 显示底部路径栏与状态栏
    pub finder_bars: bool,
    /// 禁止在网络盘和 U 盘生成 .DS_Store
    pub no_ds_store: bool,
    /// Dock 自动隐藏且零延迟弹出
    pub dock_autohide_fast: bool,
    /// 窗口截图去除四周阴影
    pub screencapture_no_shadow: bool,
    /// 截屏默认图片格式（png / jpg / webp）
    pub screenshot_format: String,
    /// 截屏默认保存目录
    pub screenshot_location: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuarantinedApp {
    pub name: String,
    pub app_name: String,
    pub app_path: String,
    pub quarantine_info: Option<String>,
    pub icon_data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuarantineFixResult {
    pub app_path: String,
    pub app_name: String,
    pub used_admin: bool,
    pub message: String,
}

async fn read_defaults_bool(domain: &str, key: &str, default_val: bool) -> bool {
    let Ok(output) = Command::new("defaults")
        .args(["read", domain, key])
        .output()
        .await
    else {
        return default_val;
    };
    if !output.status.success() {
        return default_val;
    }
    let s = String::from_utf8_lossy(&output.stdout)
        .trim()
        .to_lowercase();
    match s.as_str() {
        "1" | "true" | "yes" => true,
        "0" | "false" | "no" => false,
        _ => default_val,
    }
}

async fn read_defaults_string(domain: &str, key: &str) -> Option<String> {
    let output = Command::new("defaults")
        .args(["read", domain, key])
        .output()
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

async fn read_defaults_int(domain: &str, key: &str) -> Option<i64> {
    read_defaults_string(domain, key)
        .await
        .and_then(|s| s.parse::<i64>().ok())
}

async fn write_defaults_bool(domain: &str, key: &str, val: bool) -> Result<(), String> {
    let bool_str = if val { "true" } else { "false" };
    let status = Command::new("defaults")
        .args(["write", domain, key, "-bool", bool_str])
        .status()
        .await
        .map_err(|e| format!("执行 defaults write 失败: {e}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("写入 {domain} {key} 失败"))
    }
}

async fn write_defaults_int(domain: &str, key: &str, val: i64) -> Result<(), String> {
    let val_str = val.to_string();
    let status = Command::new("defaults")
        .args(["write", domain, key, "-int", &val_str])
        .status()
        .await
        .map_err(|e| format!("执行 defaults write 失败: {e}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("写入 {domain} {key} 失败"))
    }
}

async fn delete_defaults_key(domain: &str, key: &str) {
    let _ = Command::new("defaults")
        .args(["delete", domain, key])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await;
}

async fn run_tweaks_admin_shell(shell_cmd: &str) -> Result<std::process::Output, String> {
    let _admin_guard = admin_shell_lock().lock().await;
    let escaped = shell_cmd
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\r', "")
        .replace('\n', "; ");
    let script = format!("do shell script \"{escaped}\" with administrator privileges");
    Command::new("/usr/bin/osascript")
        .args(["-e", &script])
        .output()
        .await
        .map_err(|e| format!("调起系统管理员授权失败: {e}"))
}

fn is_user_cancelled_auth(stderr: &str) -> bool {
    let lower = stderr.to_lowercase();
    stderr.contains("-128") || lower.contains("user canceled") || stderr.contains("用户已取消")
}

fn is_admin_permission_blocked(admin_stderr: &str) -> bool {
    let lower = admin_stderr.to_ascii_lowercase();
    lower.contains("operation not permitted") || admin_stderr.contains("EPERM")
}

fn expand_tilde_path(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        return home_dir();
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        return home_dir().join(rest);
    }
    PathBuf::from(trimmed)
}

fn default_screenshot_location() -> String {
    home_dir().join("Desktop").to_string_lossy().to_string()
}

fn is_keep_awake_running() -> bool {
    let Ok(mut guard) = keep_awake_slot().lock() else {
        return false;
    };
    let Some(child) = guard.as_mut() else {
        return false;
    };
    match child.try_wait() {
        Ok(None) => true,
        _ => {
            *guard = None;
            false
        }
    }
}

fn set_keep_awake_internal(enabled: bool) -> Result<bool, String> {
    if !enabled {
        shutdown_keep_awake();
        return Ok(false);
    }

    let mut guard = keep_awake_slot()
        .lock()
        .map_err(|_| "获取防休眠状态锁失败".to_string())?;
    if let Some(child) = guard.as_mut() {
        if matches!(child.try_wait(), Ok(None)) {
            return Ok(true);
        }
        *guard = None;
    }

    let pid_arg = std::process::id().to_string();
    let child = std::process::Command::new("/usr/bin/caffeinate")
        .args(["-di", "-w", &pid_arg])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("启动 caffeinate 防休眠失败: {e}"))?;
    *guard = Some(child);
    Ok(true)
}

/// Night Shift master switch. `CBBlueLightClient` lives in the private
/// CoreBrightness framework; only `setEnabled:` is called, so strength,
/// schedule and display brightness stay untouched.
#[cfg(target_os = "macos")]
mod night_shift {
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use std::ffi::c_void;
    use std::sync::OnceLock;

    #[allow(dead_code)]
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct BlueLightTime {
        hour: i32,
        minute: i32,
    }

    #[allow(dead_code)]
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct BlueLightSchedule {
        from_time: BlueLightTime,
        to_time: BlueLightTime,
    }

    /// Layout checked against macOS 27: three leading BOOLs, mode, schedule,
    /// disable flags, then availability. Trailing bytes absorb a larger
    /// private struct without moving the fields this code reads.
    /// Fields other than `enabled` are part of that ABI and are intentionally
    /// left unread so a toggle cannot change them.
    #[allow(dead_code)]
    #[repr(C)]
    struct BlueLightStatus {
        active: Bool,
        enabled: Bool,
        sun_schedule_permitted: Bool,
        mode: i32,
        schedule: BlueLightSchedule,
        disable_flags: u64,
        available: Bool,
        _reserved: [u8; 128],
    }

    impl BlueLightStatus {
        fn zeroed() -> Self {
            Self {
                active: Bool::NO,
                enabled: Bool::NO,
                sun_schedule_permitted: Bool::NO,
                mode: 0,
                schedule: BlueLightSchedule {
                    from_time: BlueLightTime { hour: 0, minute: 0 },
                    to_time: BlueLightTime { hour: 0, minute: 0 },
                },
                disable_flags: 0,
                available: Bool::NO,
                _reserved: [0; 128],
            }
        }
    }

    fn ensure_framework() {
        static ONCE: OnceLock<()> = OnceLock::new();
        ONCE.get_or_init(|| unsafe {
            extern "C" {
                fn dlopen(filename: *const i8, flags: i32) -> *mut c_void;
            }
            let path = c"/System/Library/PrivateFrameworks/CoreBrightness.framework/CoreBrightness";
            let _ = dlopen(path.as_ptr(), 1);
        });
    }

    fn client() -> Result<Retained<AnyObject>, String> {
        ensure_framework();
        let class = AnyClass::get(c"CBBlueLightClient")
            .ok_or("这台 Mac 没有 Night Shift 接口（CBBlueLightClient）")?;
        let object: Option<Retained<AnyObject>> = unsafe { msg_send![class, new] };
        object.ok_or_else(|| "无法连接 Night Shift".to_string())
    }

    fn read_status(client: &AnyObject) -> Result<BlueLightStatus, String> {
        let mut status = BlueLightStatus::zeroed();
        let ptr = &mut status as *mut BlueLightStatus as *mut c_void;
        let ok: Bool = unsafe { msg_send![client, getBlueLightStatus: ptr] };
        if ok.as_bool() {
            Ok(status)
        } else {
            Err("读取 Night Shift 状态失败".to_string())
        }
    }

    pub fn enabled() -> Result<bool, String> {
        let client = client()?;
        Ok(read_status(&client)?.enabled.as_bool())
    }

    pub fn set_enabled(enabled: bool) -> Result<(), String> {
        let client = client()?;
        let ok: Bool = unsafe { msg_send![&*client, setEnabled: Bool::new(enabled)] };
        if !ok.as_bool() {
            return Err("系统没有接受 Night Shift 开关".to_string());
        }
        let now = read_status(&client)?;
        if now.enabled.as_bool() != enabled {
            return Err("Night Shift 开关没有生效".to_string());
        }
        Ok(())
    }

    #[cfg(test)]
    fn strength(client: &AnyObject) -> Result<f32, String> {
        let mut value = f32::NAN;
        let ok: Bool = unsafe { msg_send![client, getStrength: &mut value] };
        if ok.as_bool() && value.is_finite() {
            Ok(value)
        } else {
            Err("读取 Night Shift 色温失败".to_string())
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn toggle_changes_only_the_enabled_switch() {
            let client = client().expect("Night Shift client");
            let before = read_status(&client).expect("read status");
            let strength_before = strength(&client).expect("read strength");
            let original = before.enabled.as_bool();

            struct Restore(bool);
            impl Drop for Restore {
                fn drop(&mut self) {
                    let _ = set_enabled(self.0);
                }
            }
            let _restore = Restore(original);

            set_enabled(!original).expect("toggle");
            let toggled = read_status(&client).expect("read toggled status");
            let strength_toggled = strength(&client).expect("read toggled strength");
            assert_eq!(toggled.enabled.as_bool(), !original);
            assert_eq!(toggled.mode, before.mode);
            assert_eq!(
                toggled.schedule.from_time.hour,
                before.schedule.from_time.hour
            );
            assert_eq!(
                toggled.schedule.from_time.minute,
                before.schedule.from_time.minute
            );
            assert_eq!(toggled.schedule.to_time.hour, before.schedule.to_time.hour);
            assert_eq!(
                toggled.schedule.to_time.minute,
                before.schedule.to_time.minute
            );
            assert_eq!(strength_toggled, strength_before);

            set_enabled(original).expect("restore");
            let restored = read_status(&client).expect("read restored status");
            let strength_restored = strength(&client).expect("read restored strength");
            assert_eq!(restored.enabled.as_bool(), original);
            assert_eq!(restored.mode, before.mode);
            assert_eq!(strength_restored, strength_before);
        }
    }
}

/// Gracefully terminates the managed `caffeinate` child process on app exit.
pub fn shutdown_keep_awake() {
    if let Ok(mut guard) = keep_awake_slot().lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[tauri::command]
pub async fn get_keep_awake_status() -> Result<bool, String> {
    Ok(is_keep_awake_running())
}

#[tauri::command]
pub async fn set_keep_awake(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let running = set_keep_awake_internal(enabled)?;
    let _ = app.emit("keep-awake-changed", running);
    if let Ok(status) = get_mac_tweaks().await {
        let _ = app.emit("mac-tweaks-changed", &status);
    }
    Ok(running)
}

#[tauri::command]
pub async fn get_mac_tweaks() -> Result<MacTweaksStatus, String> {
    let (
        natural_scroll,
        press_and_hold,
        trackpad_internal_drag,
        trackpad_bt_drag,
        menubar_spacing,
        show_hidden_files,
        show_all_extensions,
        pathbar,
        statusbar,
        no_net_ds,
        dock_autohide,
        screencapture_no_shadow,
        raw_screenshot_format,
        raw_screenshot_location,
    ) = tokio::join!(
        read_defaults_bool("-g", "com.apple.swipescrolldirection", true),
        read_defaults_bool("-g", "ApplePressAndHoldEnabled", true),
        read_defaults_bool(
            "com.apple.AppleMultitouchTrackpad",
            "TrackpadThreeFingerDrag",
            false
        ),
        read_defaults_bool(
            "com.apple.driver.AppleBluetoothMultitouch.trackpad",
            "TrackpadThreeFingerDrag",
            false
        ),
        read_defaults_int("-g", "NSStatusItemSpacing"),
        read_defaults_bool("com.apple.finder", "AppleShowAllFiles", false),
        read_defaults_bool("-g", "AppleShowAllExtensions", false),
        read_defaults_bool("com.apple.finder", "ShowPathbar", false),
        read_defaults_bool("com.apple.finder", "ShowStatusBar", false),
        read_defaults_bool(
            "com.apple.desktopservices",
            "DSDontWriteNetworkStores",
            false
        ),
        read_defaults_bool("com.apple.dock", "autohide", false),
        read_defaults_bool("com.apple.screencapture", "disable-shadow", false),
        read_defaults_string("com.apple.screencapture", "type"),
        read_defaults_string("com.apple.screencapture", "location"),
    );

    let screenshot_format = match raw_screenshot_format
        .as_deref()
        .map(|s| s.trim().to_lowercase())
        .as_deref()
    {
        Some("jpg") | Some("jpeg") => "jpg".to_string(),
        Some("webp") => "webp".to_string(),
        _ => "png".to_string(),
    };

    let screenshot_location = raw_screenshot_location
        .as_deref()
        .map(|s| expand_tilde_path(s).to_string_lossy().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(default_screenshot_location);

    Ok(MacTweaksStatus {
        natural_scroll,
        key_repeat: !press_and_hold,
        three_finger_drag: trackpad_internal_drag || trackpad_bt_drag,
        keep_awake: is_keep_awake_running(),
        night_shift: night_shift::enabled().unwrap_or(false),
        menubar_compact: menubar_spacing.map(|v| v <= 8).unwrap_or(false),
        show_hidden_files,
        show_all_extensions,
        finder_bars: pathbar && statusbar,
        no_ds_store: no_net_ds,
        dock_autohide_fast: dock_autohide,
        screencapture_no_shadow,
        screenshot_format,
        screenshot_location,
    })
}

#[tauri::command]
pub async fn set_mac_tweak(
    app: AppHandle,
    key: String,
    enabled: bool,
) -> Result<MacTweaksStatus, String> {
    match key.as_str() {
        "natural_scroll" => {
            write_defaults_bool("-g", "com.apple.swipescrolldirection", enabled).await?;
            #[cfg(target_os = "macos")]
            unsafe {
                let cid = CGSMainConnectionID();
                CGSSetSwipeScrollDirection(cid, enabled);
            }
        }
        "key_repeat" => {
            // enabled = true means continuous key repeat -> ApplePressAndHoldEnabled = false
            write_defaults_bool("-g", "ApplePressAndHoldEnabled", !enabled).await?;
        }
        "three_finger_drag" => {
            write_defaults_bool(
                "com.apple.AppleMultitouchTrackpad",
                "TrackpadThreeFingerDrag",
                enabled,
            )
            .await?;
            write_defaults_bool(
                "com.apple.driver.AppleBluetoothMultitouch.trackpad",
                "TrackpadThreeFingerDrag",
                enabled,
            )
            .await?;
            let _ = Command::new(
                "/System/Library/PrivateFrameworks/SystemAdministration.framework/Resources/activateSettings",
            )
            .arg("-u")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .await;
        }
        "keep_awake" => {
            let running = set_keep_awake_internal(enabled)?;
            let _ = app.emit("keep-awake-changed", running);
        }
        "night_shift" => {
            night_shift::set_enabled(enabled)?;
        }
        "menubar_compact" => {
            if enabled {
                write_defaults_int("-g", "NSStatusItemSpacing", 6).await?;
                write_defaults_int("-g", "NSStatusItemSelectionPadding", 4).await?;
            } else {
                delete_defaults_key("-g", "NSStatusItemSpacing").await;
                delete_defaults_key("-g", "NSStatusItemSelectionPadding").await;
            }
        }
        "show_hidden_files" => {
            write_defaults_bool("com.apple.finder", "AppleShowAllFiles", enabled).await?;
            let _ = Command::new("killall").arg("Finder").status().await;
        }
        "show_all_extensions" => {
            write_defaults_bool("-g", "AppleShowAllExtensions", enabled).await?;
            let _ = Command::new("killall").arg("Finder").status().await;
        }
        "finder_bars" => {
            write_defaults_bool("com.apple.finder", "ShowPathbar", enabled).await?;
            write_defaults_bool("com.apple.finder", "ShowStatusBar", enabled).await?;
            let _ = Command::new("killall").arg("Finder").status().await;
        }
        "no_ds_store" => {
            write_defaults_bool(
                "com.apple.desktopservices",
                "DSDontWriteNetworkStores",
                enabled,
            )
            .await?;
            write_defaults_bool("com.apple.desktopservices", "DSDontWriteUSBStores", enabled)
                .await?;
        }
        "dock_autohide_fast" => {
            write_defaults_bool("com.apple.dock", "autohide", enabled).await?;
            if enabled {
                let _ = Command::new("defaults")
                    .args(["write", "com.apple.dock", "autohide-delay", "-float", "0"])
                    .status()
                    .await;
                let _ = Command::new("defaults")
                    .args([
                        "write",
                        "com.apple.dock",
                        "autohide-time-modifier",
                        "-float",
                        "0.35",
                    ])
                    .status()
                    .await;
            } else {
                delete_defaults_key("com.apple.dock", "autohide-delay").await;
                delete_defaults_key("com.apple.dock", "autohide-time-modifier").await;
            }
            let _ = Command::new("killall").arg("Dock").status().await;
        }
        "screencapture_no_shadow" => {
            write_defaults_bool("com.apple.screencapture", "disable-shadow", enabled).await?;
            let _ = Command::new("killall")
                .arg("SystemUIServer")
                .status()
                .await;
        }
        _ => return Err(format!("未知的设置项: {key}")),
    }

    let status = get_mac_tweaks().await?;
    let _ = app.emit("mac-tweaks-changed", &status);
    Ok(status)
}

fn validate_quarantine_app_path_with_home(raw: &str, home: &Path) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.contains('\0')
        || trimmed.contains('\n')
        || trimmed.contains('\r')
    {
        return Err("应用路径不能为空或包含非法字符".to_string());
    }

    let candidate = Path::new(trimmed);
    if !candidate.is_absolute() {
        return Err("仅支持绝对路径的 .app 应用包".to_string());
    }
    if candidate
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err("禁止路径穿越（..）".to_string());
    }

    let meta = std::fs::symlink_metadata(candidate)
        .map_err(|_| format!("找不到指定的应用: {trimmed}"))?;
    if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
        return Err("目标不是有效的 .app 应用目录（已拦截符号链接或普通文件）".to_string());
    }

    let canonical =
        std::fs::canonicalize(candidate).map_err(|e| format!("无法解析应用路径: {e}"))?;

    let file_name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "无效的应用名称".to_string())?;
    if file_name.starts_with('.') || !file_name.to_lowercase().ends_with(".app") {
        return Err("仅允许修复 .app 应用程序包".to_string());
    }
    if !canonical.join("Contents").is_dir() {
        return Err("所选 .app 目录缺少 Contents 结构，不是有效的 macOS 应用包".to_string());
    }

    const FORBIDDEN_PREFIXES: [&str; 7] = [
        "/System",
        "/usr",
        "/bin",
        "/sbin",
        "/etc",
        "/private",
        "/Library",
    ];
    if FORBIDDEN_PREFIXES
        .iter()
        .any(|prefix| canonical.starts_with(prefix))
    {
        return Err("出于系统安全限制，禁止对受保护系统目录执行去隔离操作".to_string());
    }

    let canonical_home = std::fs::canonicalize(home).unwrap_or_else(|_| home.to_path_buf());
    let allowed_roots = [
        PathBuf::from("/Applications"),
        canonical_home,
        PathBuf::from("/Users/Shared"),
        PathBuf::from("/Volumes"),
    ];
    if !allowed_roots
        .iter()
        .any(|root| canonical.starts_with(root))
    {
        return Err(
            "仅允许修复 /Applications、个人目录、/Users/Shared 或外接卷中的 .app 应用"
                .to_string(),
        );
    }

    Ok(canonical)
}

fn validate_quarantine_app_path(raw: &str) -> Result<PathBuf, String> {
    validate_quarantine_app_path_with_home(raw, &home_dir())
}

fn format_quarantine_info(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parts: Vec<&str> = trimmed.split(';').collect();
    if let Some(agent) = parts.get(2).map(|s| s.trim()).filter(|s| !s.is_empty()) {
        return Some(format!("来源：{agent}"));
    }
    Some("存在 Gatekeeper 隔离标记".to_string())
}

fn slugify_icon_id(name: &str) -> String {
    let slug: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = slug.trim_matches('-');
    if trimmed.is_empty() {
        "quarantine-app".to_string()
    } else {
        format!("quarantine-{trimmed}")
    }
}

#[tauri::command]
pub async fn scan_quarantined_apps() -> Result<Vec<QuarantinedApp>, String> {
    let search_dirs = [
        PathBuf::from("/Applications"),
        home_dir().join("Applications"),
    ];
    let mut seen_paths: HashSet<PathBuf> = HashSet::new();
    let mut candidates: Vec<(String, String, PathBuf)> = Vec::new();

    for dir in search_dirs {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if file_name.starts_with('.') || !file_name.to_lowercase().ends_with(".app") {
                continue;
            }
            let Ok(meta) = std::fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
                continue;
            }
            if !path.join("Contents").is_dir() {
                continue;
            }
            let Ok(canonical) = std::fs::canonicalize(&path) else {
                continue;
            };
            if !seen_paths.insert(canonical.clone()) {
                continue;
            }
            let display_name = file_name
                .strip_suffix(".app")
                .or_else(|| file_name.strip_suffix(".APP"))
                .unwrap_or(file_name)
                .to_string();
            candidates.push((display_name, file_name.to_string(), canonical));
        }
    }

    let sem = Arc::new(Semaphore::new(16));
    let mut handles = Vec::with_capacity(candidates.len());
    for (name, app_name, canonical) in candidates {
        let permit_sem = Arc::clone(&sem);
        handles.push(tokio::spawn(async move {
            let _permit = permit_sem.acquire().await.ok()?;
            let path_str = canonical.to_string_lossy().to_string();
            let output = Command::new("/usr/bin/xattr")
                .args(["-p", "com.apple.quarantine", &path_str])
                .output()
                .await
                .ok()?;
            if !output.status.success() {
                return None;
            }
            let raw_attr = String::from_utf8_lossy(&output.stdout).to_string();
            let quarantine_info = format_quarantine_info(&raw_attr);
            let icon_id = slugify_icon_id(&name);
            let icon_data_url = extract_app_icon_data_url(&icon_id, &path_str).await;
            Some(QuarantinedApp {
                name,
                app_name,
                app_path: path_str,
                quarantine_info,
                icon_data_url,
            })
        }));
    }

    let mut found = Vec::new();
    for handle in handles {
        if let Ok(Some(item)) = handle.await {
            found.push(item);
        }
    }
    found.sort_by_key(|a| a.name.to_lowercase());
    Ok(found)
}

#[tauri::command]
pub async fn remove_app_quarantine(app_path: String) -> Result<QuarantineFixResult, String> {
    let canonical = validate_quarantine_app_path(&app_path)?;
    let canonical_str = canonical.to_string_lossy().to_string();
    let app_name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("App.app")
        .to_string();

    let output = Command::new("/usr/bin/xattr")
        .args(["-cr", &canonical_str])
        .output()
        .await
        .map_err(|e| format!("执行 xattr 失败: {e}"))?;

    if output.status.success() {
        return Ok(QuarantineFixResult {
            app_path: canonical_str,
            app_name: app_name.clone(),
            used_admin: false,
            message: format!("已解除 {app_name} 的 Gatekeeper 隔离属性"),
        });
    }

    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let needs_admin = stderr.contains("Permission denied")
        || stderr.contains("Operation not permitted")
        || stderr.contains("EACCES")
        || stderr.contains("EPERM")
        || canonical_str.starts_with("/Applications/");

    if !needs_admin {
        return Err(if stderr.is_empty() {
            format!("解除 {app_name} 隔离失败")
        } else {
            format!("解除 {app_name} 隔离失败: {stderr}")
        });
    }

    let admin_cmd = format!("/usr/bin/xattr -cr {}", shell_quote(&canonical_str));
    let admin_output = run_tweaks_admin_shell(&admin_cmd).await?;
    if admin_output.status.success() {
        return Ok(QuarantineFixResult {
            app_path: canonical_str,
            app_name: app_name.clone(),
            used_admin: true,
            message: format!("已通过管理员授权解除 {app_name} 的 Gatekeeper 隔离属性"),
        });
    }

    let admin_stderr = String::from_utf8_lossy(&admin_output.stderr)
        .trim()
        .to_string();
    if is_user_cancelled_auth(&admin_stderr) {
        return Err("已取消管理员授权，未能解除该应用的隔离属性".to_string());
    }
    if is_admin_permission_blocked(&admin_stderr) {
        return Err(
            "权限被 macOS 系统保护拦截，请在「系统设置 → 隐私与安全性 → App 管理 / 完全磁盘访问权限」中允许 OpenBox 后重试"
                .to_string(),
        );
    }

    let detail = if admin_stderr.is_empty() {
        stderr
    } else {
        admin_stderr
    };
    Err(if detail.is_empty() {
        format!("解除 {app_name} 隔离失败")
    } else {
        format!("解除 {app_name} 隔离失败: {detail}")
    })
}

#[tauri::command]
pub async fn resolve_app_bundle_by_name(app_name: String) -> Result<Option<String>, String> {
    let trimmed = app_name.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('.')
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.contains('\0')
        || !trimmed.to_lowercase().ends_with(".app")
    {
        return Ok(None);
    }

    let home = home_dir();
    let search_dirs = [
        PathBuf::from("/Applications"),
        home.join("Applications"),
        home.join("Downloads"),
        home.join("Desktop"),
    ];
    for dir in search_dirs {
        let candidate = dir.join(trimmed);
        let Ok(meta) = std::fs::symlink_metadata(&candidate) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
            continue;
        }
        if let Ok(valid) = validate_quarantine_app_path(&candidate.to_string_lossy()) {
            return Ok(Some(valid.to_string_lossy().to_string()));
        }
    }
    Ok(None)
}

#[tauri::command]
pub async fn open_system_pane(pane: String) -> Result<(), String> {
    let url = match pane.as_str() {
        "mouse" => "x-apple.systempreferences:com.apple.Mouse-Settings.extension",
        "trackpad" => "x-apple.systempreferences:com.apple.Trackpad-Settings.extension",
        "keyboard" => "x-apple.systempreferences:com.apple.Keyboard-Settings.extension",
        "displays" => "x-apple.systempreferences:com.apple.Displays-Settings.extension",
        "privacy" => "x-apple.systempreferences:com.apple.preference.security",
        "full_disk_access" => "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
        "login_items" => "x-apple.systempreferences:com.apple.LoginItems-Settings.extension",
        "network" => "x-apple.systempreferences:com.apple.Network-Settings.extension",
        "sound" => "x-apple.systempreferences:com.apple.Sound-Settings.extension",
        _ => "x-apple.systempreferences:",
    };

    let status = Command::new("open")
        .arg(url)
        .status()
        .await
        .map_err(|e| format!("打开系统设置失败: {e}"))?;

    if status.success() {
        Ok(())
    } else {
        Err("调用系统设置面板失败".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn quarantine_path_validation_rejects_unsafe_and_accepts_valid_bundle() {
        let base = home_dir().join(format!(".openbox-tweaks-test-{}", uuid::Uuid::new_v4()));
        let valid_app = base.join("Demo.app");
        let non_app_dir = base.join("PlainFolder");
        let symlink_app = base.join("Link.app");

        std::fs::create_dir_all(valid_app.join("Contents")).unwrap();
        std::fs::create_dir_all(&non_app_dir).unwrap();
        symlink(&valid_app, &symlink_app).unwrap();

        let res_valid = validate_quarantine_app_path_with_home(
            valid_app.to_string_lossy().as_ref(),
            &home_dir(),
        );
        assert!(res_valid.is_ok(), "valid app should pass: {res_valid:?}");

        assert!(validate_quarantine_app_path_with_home("relative/Demo.app", &home_dir()).is_err());
        assert!(validate_quarantine_app_path_with_home(
            &format!("{}/../Demo.app", base.display()),
            &home_dir()
        )
        .is_err());
        assert!(validate_quarantine_app_path_with_home(
            "/System/Applications/Safari.app",
            &home_dir()
        )
        .is_err());
        assert!(validate_quarantine_app_path_with_home(
            non_app_dir.to_string_lossy().as_ref(),
            &home_dir()
        )
        .is_err());
        assert!(validate_quarantine_app_path_with_home(
            symlink_app.to_string_lossy().as_ref(),
            &home_dir()
        )
        .is_err());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn admin_permission_blocked_checks_only_final_stderr() {
        assert!(is_admin_permission_blocked(
            "xattr: /Applications/Foo.app: Operation not permitted"
        ));
        assert!(is_admin_permission_blocked("EPERM: denied"));
        assert!(!is_admin_permission_blocked("xattr: No such file or directory"));
        assert!(!is_admin_permission_blocked(""));
    }
}
