use crate::commands::env::home_dir;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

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
    home_dir().join("Library/Application Support/Google/Chrome")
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

pub fn scan_chrome_profiles_impl() -> Result<Vec<ChromeProfileInfo>, String> {
    let chrome_dir = chrome_user_data_dir();
    let local_state_path = chrome_dir.join("Local State");
    if !local_state_path.exists() {
        return Ok(Vec::new());
    }
    let content = std::fs::read_to_string(&local_state_path)
        .map_err(|e| format!("读取 Chrome Local State 失败: {e}"))?;
    let root: Value = serde_json::from_str(&content)
        .map_err(|e| format!("解析 Chrome Local State 失败: {e}"))?;

    let Some(cache) = root
        .get("profile")
        .and_then(|p| p.get("info_cache"))
        .and_then(|c| c.as_object())
    else {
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
            read_avatar_data_url(&chrome_dir, dir_name, &avatar_file)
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

fn find_chrome_binary() -> Option<PathBuf> {
    let candidates = [
        PathBuf::from("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
        home_dir().join("Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
    ];
    candidates.into_iter().find(|p| p.exists() && p.is_file())
}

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
    spawn_and_reap(&mut cmd, "无法拉起 Google Chrome")
}
