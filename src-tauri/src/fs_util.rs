//! Small filesystem helpers shared by the config/storage modules.

use std::io::Write;
use std::path::Path;

/// Write `contents` to `path` atomically: write a sibling temp file, fsync it,
/// then rename it over the target. A crash mid-write leaves the old file intact
/// instead of a truncated one. `mode` (unix permissions) is applied to the temp
/// file before the rename, so the final file is never briefly more readable.
pub fn atomic_write(path: &Path, contents: impl AsRef<[u8]>, mode: Option<u32>) -> std::io::Result<()> {
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("openbox");
    let tmp_name = format!(".{file_name}.{}.tmp", uuid::Uuid::new_v4());
    let tmp_path = match path.parent() {
        Some(parent) => parent.join(tmp_name),
        None => std::path::PathBuf::from(tmp_name),
    };

    let result = (|| {
        let mut file = std::fs::File::create(&tmp_path)?;
        #[cfg(unix)]
        if let Some(mode) = mode {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(std::fs::Permissions::from_mode(mode))?;
        }
        #[cfg(not(unix))]
        let _ = mode;
        file.write_all(contents.as_ref())?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp_path, path)
    })();

    if result.is_err() {
        let _ = std::fs::remove_file(&tmp_path);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_write_replaces_content_and_cleans_up() {
        let dir = std::env::temp_dir().join(format!("openbox-fsutil-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("cfg.json");
        atomic_write(&target, "one", None).unwrap();
        atomic_write(&target, "two", Some(0o600)).unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "two");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&target).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        let leftovers = std::fs::read_dir(&dir).unwrap().count();
        assert_eq!(leftovers, 1, "temp file should be renamed away");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
