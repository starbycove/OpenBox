//! Windows-only preferences that already exist on macOS: login autostart and
//! install concurrency. Theme stays in the webview. Nothing here touches the
//! Windows system proxy.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::OnceLock;

const DEFAULT_CONCURRENCY: u8 = 5;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct WindowsPrefs {
    #[serde(default = "default_concurrency")]
    install_concurrency: u8,
}

fn default_concurrency() -> u8 {
    DEFAULT_CONCURRENCY
}

impl Default for WindowsPrefs {
    fn default() -> Self {
        Self {
            install_concurrency: DEFAULT_CONCURRENCY,
        }
    }
}

pub fn clamp_install_concurrency(value: u8) -> u8 {
    value.clamp(1, 5)
}

static PREFS_DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn set_prefs_dir(dir: PathBuf) {
    let _ = PREFS_DIR.set(dir);
}

fn prefs_path() -> PathBuf {
    if let Some(dir) = PREFS_DIR.get() {
        return dir.join("windows_prefs.json");
    }
    std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("com.starbycove.openbox")
        .join("windows_prefs.json")
}

fn load_prefs() -> WindowsPrefs {
    std::fs::read_to_string(prefs_path())
        .ok()
        .and_then(|text| serde_json::from_str::<WindowsPrefs>(&text).ok())
        .map(|prefs| WindowsPrefs {
            install_concurrency: clamp_install_concurrency(prefs.install_concurrency),
        })
        .unwrap_or_default()
}

fn save_prefs(prefs: &WindowsPrefs) -> Result<(), String> {
    let path = prefs_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|err| format!("创建配置目录失败: {err}"))?;
    }
    let json = serde_json::to_string_pretty(prefs).map_err(|err| err.to_string())?;
    crate::fs_util::atomic_write(&path, json, None).map_err(|err| format!("写入 Windows 偏好失败: {err}"))
}

#[cfg(target_os = "windows")]
mod autostart {
    use std::ffi::c_void;

    // Import only the registry calls this module uses. The windows-sys registry
    // feature would raw-dylib every registry API and can stop the process from starting.
    const HKEY_CURRENT_USER: *mut c_void = -2147483647i32 as usize as *mut c_void;
    const KEY_QUERY_VALUE: u32 = 1;
    const KEY_SET_VALUE: u32 = 2;
    const REG_SZ: u32 = 1;

    #[link(name = "advapi32.dll", kind = "raw-dylib", modifiers = "+verbatim")]
    extern "system" {
        fn RegCloseKey(key: *mut c_void) -> u32;
        fn RegDeleteValueW(key: *mut c_void, name: *const u16) -> u32;
        fn RegOpenKeyExW(
            key: *mut c_void,
            subkey: *const u16,
            options: u32,
            sam: u32,
            result: *mut *mut c_void,
        ) -> u32;
        fn RegQueryValueExW(
            key: *mut c_void,
            name: *const u16,
            reserved: *const u32,
            kind: *mut u32,
            data: *mut u8,
            bytes: *mut u32,
        ) -> u32;
        fn RegSetValueExW(
            key: *mut c_void,
            name: *const u16,
            reserved: u32,
            kind: u32,
            data: *const u8,
            bytes: u32,
        ) -> u32;
    }

    const RUN_SUBKEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
    const RUN_VALUE: &str = "OpenBox";

    struct RunKey(*mut c_void);

    impl Drop for RunKey {
        fn drop(&mut self) {
            unsafe {
                RegCloseKey(self.0);
            }
        }
    }

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn open_run_key(write: bool) -> Result<RunKey, String> {
        let subkey = wide(RUN_SUBKEY);
        let access = if write {
            KEY_QUERY_VALUE | KEY_SET_VALUE
        } else {
            KEY_QUERY_VALUE
        };
        let mut key = std::ptr::null_mut();
        let rc = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, access, &mut key) };
        if rc != 0 || key.is_null() {
            return Err(format!("无法打开登录启动项（{rc}）"));
        }
        Ok(RunKey(key))
    }

    pub fn enabled() -> Result<bool, String> {
        let key = open_run_key(false)?;
        let name = wide(RUN_VALUE);
        let mut kind = 0u32;
        let mut bytes = 0u32;
        let rc = unsafe {
            RegQueryValueExW(
                key.0,
                name.as_ptr(),
                std::ptr::null(),
                &mut kind,
                std::ptr::null_mut(),
                &mut bytes,
            )
        };
        if rc == 2 {
            return Ok(false);
        }
        if rc != 0 {
            return Err(format!("无法读取登录启动项（{rc}）"));
        }
        Ok(kind == REG_SZ && bytes > 2)
    }

    pub fn set(enabled: bool) -> Result<bool, String> {
        let key = open_run_key(true)?;
        let name = wide(RUN_VALUE);
        if !enabled {
            let rc = unsafe { RegDeleteValueW(key.0, name.as_ptr()) };
            if rc != 0 && rc != 2 {
                return Err(format!("无法关闭登录启动（{rc}）"));
            }
            return Ok(false);
        }
        let exe = std::env::current_exe().map_err(|err| format!("无法定位 OpenBox 程序：{err}"))?;
        let command = format!("\"{}\"", exe.display());
        let mut data = wide(&command);
        let rc = unsafe {
            RegSetValueExW(
                key.0,
                name.as_ptr(),
                0,
                REG_SZ,
                data.as_mut_ptr() as *const u8,
                (data.len() * 2) as u32,
            )
        };
        if rc != 0 {
            return Err(format!("无法写入登录启动项（{rc}）"));
        }
        Ok(true)
    }
}

#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn get_autostart_enabled() -> Result<bool, String> {
    autostart::enabled()
}

#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn set_autostart_enabled(enabled: bool) -> Result<bool, String> {
    autostart::set(enabled)
}

#[tauri::command]
pub async fn get_install_concurrency() -> Result<u8, String> {
    Ok(load_prefs().install_concurrency)
}

#[tauri::command]
pub async fn set_install_concurrency(value: u8) -> Result<u8, String> {
    let next = WindowsPrefs {
        install_concurrency: clamp_install_concurrency(value),
    };
    save_prefs(&next)?;
    Ok(next.install_concurrency)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_install_concurrency_to_the_existing_range() {
        assert_eq!(clamp_install_concurrency(0), 1);
        assert_eq!(clamp_install_concurrency(1), 1);
        assert_eq!(clamp_install_concurrency(5), 5);
        assert_eq!(clamp_install_concurrency(9), 5);
    }

    #[test]
    fn prefs_json_keeps_the_clamped_concurrency() {
        let dir = std::env::temp_dir().join(format!("openbox-winprefs-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("windows_prefs.json");
        let prefs = WindowsPrefs {
            install_concurrency: clamp_install_concurrency(8),
        };
        let json = serde_json::to_string(&prefs).unwrap();
        crate::fs_util::atomic_write(&path, json, None).unwrap();
        let loaded: WindowsPrefs = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(loaded.install_concurrency, 5);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
