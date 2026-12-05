use crate::commands::env::home_dir;
use crate::commands::profile::save_profile;
use crate::models::StarBoxProfile;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalGoogleDrive {
    pub email: String,
    pub mount_path: String,
    pub my_drive_path: String,
    pub starbox_profile_exists: bool,
    pub starbox_profile_updated_at: Option<String>,
}

fn cloud_storage_root() -> PathBuf {
    home_dir().join("Library/CloudStorage")
}

fn resolve_my_drive_dir(mount_dir: &Path) -> PathBuf {
    for candidate in ["My Drive", "我的云端硬盘"] {
        let p = mount_dir.join(candidate);
        if p.exists() && p.is_dir() {
            return p;
        }
    }
    mount_dir.to_path_buf()
}

pub fn find_drive_mount_for_email(email: &str) -> Option<String> {
    let target = email.trim().to_lowercase();
    if target.is_empty() {
        return None;
    }
    let root = cloud_storage_root();
    let entries = std::fs::read_dir(&root).ok()?;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if let Some(rest) = name.strip_prefix("GoogleDrive-") {
            if rest.eq_ignore_ascii_case(&target) {
                return Some(resolve_my_drive_dir(&entry.path()).to_string_lossy().to_string());
            }
        }
    }
    None
}

pub fn scan_google_drives_impl() -> Vec<LocalGoogleDrive> {
    let root = cloud_storage_root();
    let Ok(entries) = std::fs::read_dir(&root) else {
        return Vec::new();
    };
    let mut drives = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(email) = name.strip_prefix("GoogleDrive-") else {
            continue;
        };
        let my_drive = resolve_my_drive_dir(&path);
        let profile_file = my_drive.join("StarBox").join("profile.json");
        let (exists, updated_at) = if profile_file.exists() {
            let ts = std::fs::read_to_string(&profile_file)
                .ok()
                .and_then(|raw| serde_json::from_str::<StarBoxProfile>(&raw).ok())
                .map(|p| p.updated_at);
            (true, ts)
        } else {
            (false, None)
        };
        drives.push(LocalGoogleDrive {
            email: email.to_string(),
            mount_path: path.to_string_lossy().to_string(),
            my_drive_path: my_drive.to_string_lossy().to_string(),
            starbox_profile_exists: exists,
            starbox_profile_updated_at: updated_at,
        });
    }
    drives.sort_by(|a, b| a.email.cmp(&b.email));
    drives
}

fn validate_drive_path(my_drive_path: &str) -> Result<PathBuf, String> {
    let root = cloud_storage_root();
    let canonical_root = root
        .canonicalize()
        .map_err(|_| "未检测到 ~/Library/CloudStorage 目录".to_string())?;
    let target = PathBuf::from(my_drive_path);
    let canonical_target = target
        .canonicalize()
        .map_err(|e| format!("Google Drive 目录无效: {e}"))?;

    if !canonical_target.starts_with(&canonical_root) {
        return Err("只允许同步至 ~/Library/CloudStorage/GoogleDrive-* 目录".to_string());
    }
    let rel = canonical_target
        .strip_prefix(&canonical_root)
        .map_err(|_| "Google Drive 路径校验失败".to_string())?;
    let first_comp = rel
        .components()
        .next()
        .map(|c| c.as_os_str().to_string_lossy().to_string())
        .unwrap_or_default();
    if !first_comp.starts_with("GoogleDrive-") {
        return Err("所选目录不是有效的 Google Drive 挂载目录".to_string());
    }
    Ok(canonical_target)
}

pub async fn sync_profile_google_drive_impl(
    my_drive_path: String,
    direction: String,
    profile: Option<StarBoxProfile>,
) -> Result<StarBoxProfile, String> {
    let base = validate_drive_path(&my_drive_path)?;
    let dir = base.join("StarBox");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建 Google Drive 同步目录失败: {e}"))?;
    let file = dir.join("profile.json");

    match direction.as_str() {
        "push" => {
            let p = profile.ok_or_else(|| "缺少待同步的配置数据".to_string())?;
            let saved = save_profile(p).await?;
            let json = serde_json::to_string_pretty(&saved)
                .map_err(|e| format!("序列化失败: {e}"))?;
            std::fs::write(&file, json)
                .map_err(|e| format!("写入 Google Drive 失败: {e}"))?;
            Ok(saved)
        }
        "pull" => {
            if !file.exists() {
                return Err("该 Google Drive 中还没有 Star Box 配置文件，请先上传".to_string());
            }
            let content = std::fs::read_to_string(&file)
                .map_err(|e| format!("读取 Google Drive 配置失败: {e}"))?;
            let imported: StarBoxProfile = serde_json::from_str(&content)
                .map_err(|e| format!("Google Drive 配置解析失败: {e}"))?;
            save_profile(imported).await
        }
        _ => Err("不支持的同步方向".to_string()),
    }
}
