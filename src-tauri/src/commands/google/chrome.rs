#[cfg(target_os = "macos")]
use crate::commands::env::home_dir;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChromeScanError {
    PermissionDenied(String),
    NotFound(String),
    Other(String),
}

impl ChromeScanError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::PermissionDenied(_) => "chrome_permission_denied",
            Self::NotFound(_) => "chrome_not_found",
            Self::Other(_) => "error",
        }
    }

    pub fn message(&self) -> &str {
        match self {
            Self::PermissionDenied(msg) | Self::NotFound(msg) | Self::Other(msg) => msg,
        }
    }
}

static SIGNING_MODE_CACHE: OnceLock<String> = OnceLock::new();

fn is_permission_io_error(err: &std::io::Error) -> bool {
    err.kind() == std::io::ErrorKind::PermissionDenied || matches!(err.raw_os_error(), Some(1) | Some(13))
}

fn parse_signing_mode_from_codesign(output: &str) -> &'static str {
    let lower = output.to_ascii_lowercase();
    if lower.contains("signature=adhoc") || lower.contains("linker-signed") {
        return "adhoc";
    }
    let has_authority = lower.contains("authority=");
    let has_team_id = lower.contains("teamidentifier=") && !lower.contains("teamidentifier=not set");
    if has_authority || has_team_id {
        return "signed";
    }
    "unknown"
}

pub fn detect_app_signing_mode() -> String {
    SIGNING_MODE_CACHE
        .get_or_init(|| {
            #[cfg(target_os = "macos")]
            {
                let Ok(exe) = std::env::current_exe() else {
                    return "unknown".to_string();
                };
                let target = exe
                    .ancestors()
                    .find(|p| {
                        p.file_name()
                            .and_then(|n| n.to_str())
                            .map(|s| s.ends_with(".app"))
                            .unwrap_or(false)
                    })
                    .map(Path::to_path_buf)
                    .unwrap_or(exe);
                let Ok(output) = Command::new("/usr/bin/codesign")
                    .args(["-dvv", &target.to_string_lossy()])
                    .output()
                else {
                    return "unknown".to_string();
                };
                let combined = format!(
                    "{}\n{}",
                    String::from_utf8_lossy(&output.stdout),
                    String::from_utf8_lossy(&output.stderr)
                );
                parse_signing_mode_from_codesign(&combined).to_string()
            }
            #[cfg(not(target_os = "macos"))]
            {
                "unknown".to_string()
            }
        })
        .clone()
}

pub fn get_chrome_picker_default_dir_impl() -> String {
    #[cfg(target_os = "macos")]
    let candidates = {
        let home = home_dir();
        vec![
            home.join("Library/Application Support/Google/Chrome"),
            home.join("Library/Application Support/Google"),
            home.join("Library/Application Support"),
            home.join("Library"),
            home,
        ]
    };
    #[cfg(target_os = "windows")]
    let candidates = windows_chrome_picker_candidates();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let candidates: Vec<PathBuf> = Vec::new();
    for cand in &candidates {
        if let Ok(meta) = std::fs::metadata(cand) {
            if meta.is_dir() {
                return cand.to_string_lossy().to_string();
            }
        }
    }
    candidates
        .first()
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or_default()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChromeProfileInfo {
    pub profile_dir: String,
    pub name: String,
    pub gaia_name: Option<String>,
    pub email: Option<String>,
    pub avatar_data_url: Option<String>,
    pub is_using_default_name: bool,
}

fn chrome_user_data_dir() -> PathBuf {
    #[cfg(target_os = "macos")]
    {
        home_dir().join("Library/Application Support/Google/Chrome")
    }
    #[cfg(target_os = "windows")]
    {
        local_appdata().join(r"Google\Chrome\User Data")
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        PathBuf::from("chrome")
    }
}

#[cfg(target_os = "windows")]
fn local_appdata() -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Users\Default\AppData\Local"))
}

#[cfg(target_os = "windows")]
fn windows_chrome_picker_candidates() -> Vec<PathBuf> {
    let local = local_appdata();
    vec![
        local.join(r"Google\Chrome\User Data"),
        local.join("Google"),
        local,
    ]
}

fn is_safe_profile_dir(dir: &str) -> bool {
    let trimmed = dir.trim();
    !trimmed.is_empty()
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
        && !trimmed.contains("..")
}

fn read_image_as_data_url(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > 2 * 1024 * 1024 {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    let mime = if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        "image/png"
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if bytes.starts_with(b"RIFF") {
        "image/webp"
    } else {
        "image/png"
    };
    Some(format!("data:{mime};base64,{}", BASE64.encode(bytes)))
}

fn read_avatar_data_url(chrome_dir: &Path, profile_dir: &str, file_name: &str) -> Option<String> {
    if file_name.trim().is_empty() || file_name.contains('/') || file_name.contains("..") {
        return None;
    }
    let path = chrome_dir.join(profile_dir).join(file_name);
    read_image_as_data_url(&path)
}

fn builtin_chrome_avatar_file(avatar_icon: &str) -> Option<&'static str> {
    let idx: usize = avatar_icon
        .trim()
        .strip_prefix("chrome://theme/IDR_PROFILE_AVATAR_")?
        .parse()
        .ok()?;
    match idx {
        27 => Some("avatar_origami_cat.png"),
        28 => Some("avatar_origami_corgi.png"),
        29 => Some("avatar_origami_dragon.png"),
        30 => Some("avatar_origami_elephant.png"),
        31 => Some("avatar_origami_fox.png"),
        32 => Some("avatar_origami_monkey.png"),
        33 => Some("avatar_origami_panda.png"),
        34 => Some("avatar_origami_penguin.png"),
        35 => Some("avatar_origami_pinkbutterfly.png"),
        36 => Some("avatar_origami_rabbit.png"),
        37 => Some("avatar_origami_unicorn.png"),
        38 => Some("avatar_illustration_basketball.png"),
        39 => Some("avatar_illustration_bike.png"),
        40 => Some("avatar_illustration_bird.png"),
        41 => Some("avatar_illustration_cheese.png"),
        42 => Some("avatar_illustration_football.png"),
        43 => Some("avatar_illustration_ramen.png"),
        44 => Some("avatar_illustration_sunglasses.png"),
        45 => Some("avatar_illustration_sushi.png"),
        46 => Some("avatar_illustration_tamagotchi.png"),
        47 => Some("avatar_illustration_vinyl.png"),
        48 => Some("avatar_abstract_avocado.png"),
        49 => Some("avatar_abstract_cappuccino.png"),
        50 => Some("avatar_abstract_icecream.png"),
        51 => Some("avatar_abstract_icewater.png"),
        52 => Some("avatar_abstract_melon.png"),
        53 => Some("avatar_abstract_onigiri.png"),
        54 => Some("avatar_abstract_pizza.png"),
        55 => Some("avatar_abstract_sandwich.png"),
        _ => None,
    }
}

fn opt_non_empty(v: Option<&Value>) -> Option<String> {
    v.and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

fn resolve_chrome_paths(selected: &Path) -> Result<(PathBuf, PathBuf), ChromeScanError> {
    if selected.as_os_str().is_empty() {
        return Err(ChromeScanError::Other(
            "未选择有效的 Chrome 目录或 Local State 文件".to_string(),
        ));
    }
    match std::fs::metadata(selected) {
        Ok(meta) if meta.is_file() => {
            let parent = selected
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(chrome_user_data_dir);
            Ok((parent, selected.to_path_buf()))
        }
        Ok(meta) if meta.is_dir() => {
            let direct = selected.join("Local State");
            if direct.is_file() {
                return Ok((selected.to_path_buf(), direct));
            }
            let nested = selected.join("Chrome").join("Local State");
            if nested.is_file() {
                return Ok((selected.join("Chrome"), nested));
            }
            Ok((selected.to_path_buf(), direct))
        }
        Ok(_) => Err(ChromeScanError::Other(
            "所选路径既不是目录也不是文件".to_string(),
        )),
        Err(e) => {
            if e.kind() == std::io::ErrorKind::NotFound {
                Err(ChromeScanError::NotFound(format!(
                    "未找到所选 Chrome 路径: {e}"
                )))
            } else if is_permission_io_error(&e) {
                Err(ChromeScanError::PermissionDenied(format!(
                    "无权访问所选 Chrome 路径: {e}"
                )))
            } else {
                Err(ChromeScanError::Other(format!(
                    "访问所选 Chrome 路径失败: {e}"
                )))
            }
        }
    }
}

fn scan_chrome_profiles_in_dir(
    chrome_dir: &Path,
    local_state_path: &Path,
    require_info_cache: bool,
) -> Result<Vec<ChromeProfileInfo>, ChromeScanError> {
    let content = std::fs::read_to_string(local_state_path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            ChromeScanError::NotFound(format!(
                "未找到 Chrome Local State 文件: {}",
                local_state_path.display()
            ))
        } else if is_permission_io_error(&e) {
            ChromeScanError::PermissionDenied(format!("读取 Chrome Local State 失败: {e}"))
        } else {
            ChromeScanError::Other(format!("读取 Chrome Local State 失败: {e}"))
        }
    })?;
    let root: Value = serde_json::from_str(&content)
        .map_err(|e| ChromeScanError::Other(format!("解析 Chrome Local State 失败: {e}")))?;

    let Some(cache) = root
        .get("profile")
        .and_then(|p| p.get("info_cache"))
        .and_then(|c| c.as_object())
    else {
        if require_info_cache {
            return Err(ChromeScanError::Other(
                "所选文件不是有效的 Chrome Local State 文件（未找到个人资料配置）".to_string(),
            ));
        }
        return Ok(Vec::new());
    };

    let mut profiles = Vec::new();
    for (dir_name, entry) in cache {
        if !is_safe_profile_dir(dir_name) {
            continue;
        }
        let Some(obj) = entry.as_object() else {
            continue;
        };
        let name = opt_non_empty(obj.get("name")).unwrap_or_else(|| dir_name.clone());
        let gaia_name = opt_non_empty(obj.get("gaia_name"));
        let email = opt_non_empty(obj.get("user_name"));
        let is_using_default_name = obj
            .get("is_using_default_name")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let use_gaia_picture = obj.get("use_gaia_picture").and_then(|v| v.as_bool());
        let avatar_icon = opt_non_empty(obj.get("avatar_icon"));

        let gaia_avatar = || {
            let avatar_file = opt_non_empty(obj.get("gaia_picture_file_name"))
                .unwrap_or_else(|| "Google Profile Picture.png".to_string());
            read_avatar_data_url(chrome_dir, dir_name, &avatar_file)
        };
        let builtin_avatar = || {
            let icon = avatar_icon.as_deref()?;
            let file = builtin_chrome_avatar_file(icon)?;
            read_image_as_data_url(&chrome_dir.join("Avatars").join(file))
        };

        let avatar_data_url = if use_gaia_picture == Some(false) {
            builtin_avatar()
        } else {
            gaia_avatar().or_else(builtin_avatar)
        };

        profiles.push(ChromeProfileInfo {
            profile_dir: dir_name.clone(),
            name,
            gaia_name,
            email,
            avatar_data_url,
            is_using_default_name,
        });
    }

    profiles.sort_by(|a, b| {
        let a_def = a.profile_dir == "Default";
        let b_def = b.profile_dir == "Default";
        b_def
            .cmp(&a_def)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.profile_dir.cmp(&b.profile_dir))
    });

    Ok(profiles)
}

pub fn scan_chrome_profiles_detailed() -> Result<Vec<ChromeProfileInfo>, ChromeScanError> {
    let chrome_dir = chrome_user_data_dir();
    let local_state_path = chrome_dir.join("Local State");
    scan_chrome_profiles_in_dir(&chrome_dir, &local_state_path, false)
}

pub fn scan_chrome_profiles_from_path_detailed(
    path: &Path,
) -> Result<Vec<ChromeProfileInfo>, ChromeScanError> {
    let (chrome_dir, local_state_path) = resolve_chrome_paths(path)?;
    scan_chrome_profiles_in_dir(&chrome_dir, &local_state_path, true)
}

pub fn scan_chrome_profiles_impl() -> Result<Vec<ChromeProfileInfo>, String> {
    match scan_chrome_profiles_detailed() {
        Ok(list) => Ok(list),
        Err(ChromeScanError::NotFound(_)) => Ok(Vec::new()),
        Err(err) => Err(err.message().to_string()),
    }
}

fn find_chrome_binary() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    let candidates = [
        PathBuf::from("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
        home_dir().join("Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
    ];
    #[cfg(target_os = "windows")]
    let candidates = windows_chrome_binaries();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let candidates: [PathBuf; 0] = [];
    candidates.into_iter().find(|p| p.exists() && p.is_file())
}

#[cfg(target_os = "windows")]
fn windows_chrome_binaries() -> [PathBuf; 3] {
    let program_files = std::env::var_os("ProgramFiles")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Program Files"));
    let program_files_x86 = std::env::var_os("ProgramFiles(x86)")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Program Files (x86)"));
    [
        program_files.join(r"Google\Chrome\Application\chrome.exe"),
        program_files_x86.join(r"Google\Chrome\Application\chrome.exe"),
        local_appdata().join(r"Google\Chrome\Application\chrome.exe"),
    ]
}

#[cfg(target_os = "macos")]
fn is_chrome_running() -> bool {
    Command::new("/usr/bin/pgrep")
        .args(["-x", "Google Chrome"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn spawn_and_reap(cmd: &mut Command, err_prefix: &str) -> Result<(), String> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("{err_prefix}: {e}"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

pub fn open_in_chrome_profile_impl(profile_dir: &str, url: &str) -> Result<(), String> {
    let dir = profile_dir.trim();
    if !is_safe_profile_dir(dir) {
        return Err("Chrome Profile 目录名无效".to_string());
    }
    let target_url = url.trim();
    if !target_url.starts_with("https://") && !target_url.starts_with("http://") {
        return Err("仅支持打开 http:// 或 https:// 链接".to_string());
    }

    let profile_arg = format!("--profile-directory={dir}");

    #[cfg(target_os = "windows")]
    {
        let Some(bin) = find_chrome_binary() else {
            return Err("没有找到 Google Chrome。请先安装 Chrome。".to_string());
        };
        let mut cmd = Command::new(bin);
        cmd.arg(&profile_arg).arg(target_url);
        return spawn_and_reap(&mut cmd, "启动 Google Chrome 失败");
    }

    #[cfg(target_os = "macos")]
    {
        if !is_chrome_running() {
            let mut cmd = Command::new("/usr/bin/open");
            cmd.args(["-a", "Google Chrome", "--args", &profile_arg, target_url]);
            return spawn_and_reap(&mut cmd, "无法拉起 Google Chrome");
        }

        if let Some(bin) = find_chrome_binary() {
            let mut cmd = Command::new(&bin);
            cmd.arg(&profile_arg).arg(target_url);
            return spawn_and_reap(&mut cmd, "启动 Google Chrome 失败");
        }

        let mut cmd = Command::new("/usr/bin/open");
        cmd.args(["-a", "Google Chrome", "--args", &profile_arg, target_url]);
        return spawn_and_reap(&mut cmd, "无法拉起 Google Chrome");
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (profile_arg, target_url);
        Err("当前平台不能打开 Chrome 个人资料".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_sample_local_state(chrome_dir: &Path) {
        std::fs::create_dir_all(chrome_dir.join("Default")).unwrap();
        let json = serde_json::json!({
            "profile": {
                "info_cache": {
                    "Default": {
                        "name": "Work",
                        "gaia_name": "Alex Work",
                        "user_name": "alex.work@gmail.com",
                        "is_using_default_name": false,
                        "gaia_picture_file_name": "Missing Avatar.png"
                    },
                    "Profile 1": {
                        "name": "Personal",
                        "user_name": "alex.personal@gmail.com"
                    }
                }
            }
        });
        std::fs::write(
            chrome_dir.join("Local State"),
            serde_json::to_string_pretty(&json).unwrap(),
        )
        .unwrap();
    }

    #[test]
    fn test_scan_chrome_profiles_from_path_supports_dir_file_and_parent() {
        let tmp = std::env::temp_dir().join(format!("openbox-chrome-test-{}", uuid::Uuid::new_v4()));
        let chrome_dir = tmp.join("Google/Chrome");
        write_sample_local_state(&chrome_dir);

        // 1. Direct Chrome directory (missing avatar silently degrades to None)
        let from_dir = scan_chrome_profiles_from_path_detailed(&chrome_dir).unwrap();
        assert_eq!(from_dir.len(), 2);
        assert_eq!(from_dir[0].profile_dir, "Default");
        assert_eq!(from_dir[0].avatar_data_url, None);
        assert_eq!(from_dir[1].profile_dir, "Profile 1");

        // 2. Direct Local State file
        let from_file =
            scan_chrome_profiles_from_path_detailed(&chrome_dir.join("Local State")).unwrap();
        assert_eq!(from_file.len(), 2);

        // 3. Parent Google directory
        let from_parent = scan_chrome_profiles_from_path_detailed(&tmp.join("Google")).unwrap();
        assert_eq!(from_parent.len(), 2);

        // 4. Nonexistent path returns NotFound
        let missing = scan_chrome_profiles_from_path_detailed(&tmp.join("DoesNotExist"));
        assert!(matches!(missing, Err(ChromeScanError::NotFound(_))));

        // 5. Invalid JSON or missing profile.info_cache returns Other
        let bad_file = tmp.join("bad.json");
        std::fs::write(&bad_file, "{}").unwrap();
        let missing_cache = scan_chrome_profiles_from_path_detailed(&bad_file);
        assert!(matches!(missing_cache, Err(ChromeScanError::Other(_))));

        std::fs::write(&bad_file, "not-json").unwrap();
        let bad_json = scan_chrome_profiles_from_path_detailed(&bad_file);
        assert!(matches!(bad_json, Err(ChromeScanError::Other(_))));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_parse_signing_mode_from_codesign() {
        assert_eq!(
            parse_signing_mode_from_codesign(
                "CodeDirectory v=20500 flags=0x10002(adhoc,runtime)\nSignature=adhoc\nTeamIdentifier=not set\n"
            ),
            "adhoc"
        );
        assert_eq!(
            parse_signing_mode_from_codesign("CodeDirectory flags=0x20002(linker-signed)\n"),
            "adhoc"
        );
        assert_eq!(
            parse_signing_mode_from_codesign(
                "Authority=Developer ID Application: Example Co (TEAM123456)\nTeamIdentifier=TEAM123456\n"
            ),
            "signed"
        );
        assert_eq!(parse_signing_mode_from_codesign(""), "unknown");
    }

    #[test]
    fn test_is_permission_io_error() {
        let eperm = std::io::Error::from_raw_os_error(1);
        assert!(is_permission_io_error(&eperm));

        let denied = std::io::Error::new(std::io::ErrorKind::PermissionDenied, "denied");
        assert!(is_permission_io_error(&denied));

        let busy = std::io::Error::from_raw_os_error(16);
        assert!(!is_permission_io_error(&busy));

        let not_found = std::io::Error::new(std::io::ErrorKind::NotFound, "missing");
        assert!(!is_permission_io_error(&not_found));
    }
}
