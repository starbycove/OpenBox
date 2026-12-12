//! 硬盘占用分析：扫描磁盘占用、保存快照、与基线对比，并给出清理建议。
//!
//! 快照格式与 `disk_scan.sh` 保持一致：每行 `KB<TAB>路径`，APFS 卷写作
//! `[卷] 卷名`，只记录 ≥10MB 的目录。另存一个同名 `.json` 记录扫描时间、
//! 卷角色和容量，脚本生成的快照没有它也能读取。
//!
//! 本模块从不直接删除文件：「移到废纸篓」只接受当前清理建议里标为可移除
//! 的路径，Homebrew 缓存交给 `brew cleanup`，其余只在访达中显示。

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// 快照里只记录不小于这个大小的目录（KB）。
pub const MIN_ENTRY_KB: u64 = 10 * 1024;
const VOLUME_PREFIX: &str = "[卷] ";
const MB: u64 = 1024; // in KB
const GB: u64 = 1024 * 1024; // in KB

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DiskVolume {
    pub name: String,
    /// System / Data / Preboot / Recovery / VM / Update / Other
    pub role: String,
    pub used_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SnapshotMeta {
    pub scanned_at: String,
    #[serde(default)]
    pub disk_total_bytes: u64,
    #[serde(default)]
    pub disk_free_bytes: u64,
    #[serde(default)]
    pub volumes: Vec<DiskVolume>,
    /// 设为基线时记录来源快照 id。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Snapshot {
    pub id: String,
    pub meta: SnapshotMeta,
    /// 路径 → KB（不含卷）
    pub entries: BTreeMap<String, u64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DiskEntry {
    pub path: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DiskCategory {
    pub id: String,
    pub label: String,
    pub description: String,
    pub bytes: u64,
    pub paths: Vec<String>,
    pub children: Vec<DiskEntry>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DiskChange {
    pub path: String,
    pub old_bytes: u64,
    pub new_bytes: u64,
    pub delta_bytes: i64,
    /// grown / shrunk / new / gone
    pub status: String,
    /// 变化基本都来自列表里的子目录（父目录会包含子目录的变化）。
    pub redundant: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct CleanupSuggestion {
    pub id: String,
    pub path: String,
    pub title: String,
    pub detail: String,
    pub bytes: u64,
    /// safe / review
    pub level: String,
    /// brew_cleanup / trash / reveal
    pub action: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SnapshotInfo {
    pub id: String,
    pub scanned_at: String,
    /// 「你的数据」（Data 卷占用）；拿不到卷信息时用 已用 − 系统 估算，仍拿不到为 0。
    #[serde(default)]
    pub user_data_bytes: u64,
    #[serde(default)]
    pub disk_total_bytes: u64,
    #[serde(default)]
    pub disk_free_bytes: u64,
    /// 基线：来自哪次扫描；None 表示从文件导入。普通扫描记录为 None。
    #[serde(default)]
    pub source_id: Option<String>,
}

/// 基线 + 全部扫描记录（新到旧），给「基线与记录」页用。
#[derive(Debug, Clone, Serialize)]
pub struct DiskHistory {
    pub baseline: Option<SnapshotInfo>,
    pub snapshots: Vec<SnapshotInfo>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CompareInfo {
    pub id: String,
    pub scanned_at: String,
    /// baseline / previous
    pub mode: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DiskReport {
    pub snapshot_id: String,
    pub scanned_at: String,
    pub disk_total_bytes: u64,
    pub disk_free_bytes: u64,
    pub volumes: Vec<DiskVolume>,
    /// 非 Data 卷合计（系统固定开销）；拿不到卷信息时为 0。
    pub system_bytes: u64,
    /// Data 卷占用；拿不到卷信息时用 已用 − 系统 估算。
    pub user_data_bytes: u64,
    pub categories: Vec<DiskCategory>,
    /// Data 卷里没有被任何分类统计到的部分（系统数据、无权限读取等）。
    pub unaccounted_bytes: u64,
    pub top_entries: Vec<DiskEntry>,
    pub compare_mode: String,
    pub compare_to: Option<CompareInfo>,
    pub user_data_delta_bytes: Option<i64>,
    pub threshold_mb: u64,
    pub changes: Vec<DiskChange>,
    pub suggestions: Vec<CleanupSuggestion>,
    pub baseline: Option<SnapshotInfo>,
    pub snapshots: Vec<SnapshotInfo>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DiskScanProgress {
    pub step: u32,
    pub total: u32,
    pub label: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DiskCleanupResult {
    pub message: String,
    pub freed_bytes: u64,
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/// 解析 `KB<TAB>路径` 文本（du 输出与快照文件同格式）。
/// 返回 (目录 → KB, 卷名 → KB)。同一路径出现多次时取最大值。
pub fn parse_tsv(text: &str) -> (BTreeMap<String, u64>, BTreeMap<String, u64>) {
    let mut entries = BTreeMap::new();
    let mut volumes = BTreeMap::new();
    for line in text.lines() {
        let Some((kb, path)) = line.split_once('\t') else {
            continue;
        };
        let Ok(kb) = kb.trim().parse::<u64>() else {
            continue;
        };
        let path = path.trim_end_matches(['\r', '\n']);
        if path.is_empty() {
            continue;
        }
        if let Some(name) = path.strip_prefix(VOLUME_PREFIX) {
            volumes.insert(name.to_string(), kb);
            continue;
        }
        let path = normalize_path(path);
        let slot = entries.entry(path).or_insert(0);
        *slot = (*slot).max(kb);
    }
    (entries, volumes)
}

fn normalize_path(p: &str) -> String {
    if p.len() > 1 {
        p.trim_end_matches('/').to_string()
    } else {
        p.to_string()
    }
}

/// 没有 meta 时，从卷名猜角色（`diskutil` 的默认卷名）。
pub fn guess_volume_role(name: &str) -> String {
    let n = name.to_ascii_lowercase();
    let role = if n == "data" || n.ends_with(" - data") {
        "Data"
    } else if n.contains("preboot") {
        "Preboot"
    } else if n.contains("recovery") {
        "Recovery"
    } else if n == "vm" {
        "VM"
    } else if n == "update" {
        "Update"
    } else {
        "System"
    };
    role.to_string()
}

/// 把 `diskutil apfs list -plist <container>` 转成 JSON 后的内容解析为
/// (容量上限, 可用, 卷列表)。
pub fn parse_apfs_container_json(json: &str) -> Option<(u64, u64, Vec<DiskVolume>)> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    let container = v.get("Containers")?.as_array()?.first()?;
    let total = container.get("CapacityCeiling")?.as_u64()?;
    let free = container
        .get("CapacityFree")
        .and_then(|x| x.as_u64())
        .unwrap_or(0);
    let mut volumes = Vec::new();
    for vol in container.get("Volumes")?.as_array()? {
        let name = vol
            .get("Name")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        if name.is_empty() {
            continue;
        }
        let used = vol
            .get("CapacityInUse")
            .and_then(|x| x.as_u64())
            .unwrap_or(0);
        let role = vol
            .get("Roles")
            .and_then(|r| r.as_array())
            .and_then(|r| r.first())
            .and_then(|r| r.as_str())
            .map(|r| r.to_string())
            .unwrap_or_else(|| guess_volume_role(&name));
        volumes.push(DiskVolume {
            name,
            role,
            used_bytes: used,
        });
    }
    Some((total, free, volumes))
}

/// 解析 `df -k /` 的第二行：(总量, 可用)，单位字节。
pub fn parse_df(text: &str) -> Option<(u64, u64)> {
    let line = text.lines().nth(1)?;
    let cols: Vec<&str> = line.split_whitespace().collect();
    let total = cols.get(1)?.parse::<u64>().ok()?;
    let avail = cols.get(3)?.parse::<u64>().ok()?;
    Some((total * 1024, avail * 1024))
}

/// 生成快照文本：按路径排序，过滤小目录，卷总是保留。
pub fn render_snapshot_tsv(entries: &BTreeMap<String, u64>, volumes: &[DiskVolume]) -> String {
    let mut lines: Vec<(String, u64)> = Vec::new();
    for v in volumes {
        lines.push((format!("{VOLUME_PREFIX}{}", v.name), v.used_bytes / 1024));
    }
    for (p, kb) in entries {
        if *kb >= MIN_ENTRY_KB {
            lines.push((p.clone(), *kb));
        }
    }
    lines.sort_by(|a, b| a.0.cmp(&b.0));
    let mut out = String::new();
    for (p, kb) in lines {
        out.push_str(&format!("{kb}\t{p}\n"));
    }
    out
}

/// 从 TSV + 可选 meta 组装快照；没有 meta 时卷角色用卷名猜。
pub fn build_snapshot(
    id: &str,
    tsv: &str,
    meta: Option<SnapshotMeta>,
    fallback_time: &str,
) -> Snapshot {
    let (entries, vols) = parse_tsv(tsv);
    let mut meta = meta.unwrap_or_default();
    if meta.scanned_at.is_empty() {
        meta.scanned_at = fallback_time.to_string();
    }
    if meta.volumes.is_empty() {
        meta.volumes = vols
            .into_iter()
            .map(|(name, kb)| DiskVolume {
                role: guess_volume_role(&name),
                name,
                used_bytes: kb * 1024,
            })
            .collect();
    }
    Snapshot {
        id: id.to_string(),
        meta,
        entries,
    }
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

fn parent_of(path: &str) -> Option<&str> {
    let idx = path.rfind('/')?;
    if idx == 0 {
        Some("/")
    } else {
        Some(&path[..idx])
    }
}

fn is_descendant(child: &str, ancestor: &str) -> bool {
    child.len() > ancestor.len()
        && child.starts_with(ancestor)
        && (ancestor == "/" || child.as_bytes()[ancestor.len()] == b'/')
}

fn last_component(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn kb(entries: &BTreeMap<String, u64>, path: &str) -> u64 {
    entries.get(path).copied().unwrap_or(0)
}

/// `parents` 的直接子目录，按大小降序，排除 `exclude`。
fn children_of(
    entries: &BTreeMap<String, u64>,
    parents: &[String],
    exclude: &BTreeSet<String>,
    limit: usize,
) -> Vec<DiskEntry> {
    let mut out: Vec<DiskEntry> = entries
        .iter()
        .filter(|(p, _)| {
            !exclude.contains(*p)
                && parent_of(p)
                    .map(|par| parents.iter().any(|x| x == par))
                    .unwrap_or(false)
        })
        .map(|(p, k)| DiskEntry {
            path: p.clone(),
            bytes: k * 1024,
        })
        .collect();
    out.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    out.truncate(limit);
    out
}

pub fn categorize(entries: &BTreeMap<String, u64>, home: &str) -> Vec<DiskCategory> {
    let h = |s: &str| format!("{home}/{s}");
    let personal = [
        "Desktop",
        "Documents",
        "Downloads",
        "Movies",
        "Music",
        "Pictures",
        "Public",
    ];

    struct Def {
        id: &'static str,
        label: &'static str,
        description: &'static str,
        paths: Vec<String>,
    }

    let defs = vec![
        Def {
            id: "app_support",
            label: "应用数据",
            description: "~/Library/Application Support：各应用的数据、模型、虚拟机镜像等",
            paths: vec![h("Library/Application Support")],
        },
        Def {
            id: "applications",
            label: "已安装应用",
            description: "/Applications 里的应用本体",
            paths: vec!["/Applications".to_string()],
        },
        Def {
            id: "caches",
            label: "缓存",
            description: "~/Library/Caches 与 ~/.cache，大多可以重新生成",
            paths: vec![h("Library/Caches"), h(".cache")],
        },
        Def {
            id: "containers",
            label: "沙盒应用数据",
            description: "~/Library/Containers 与 Group Containers（App Store 应用、微信等）",
            paths: vec![h("Library/Containers"), h("Library/Group Containers")],
        },
        Def {
            id: "developer",
            label: "开发者数据",
            description: "~/Library/Developer：Xcode 编译产物、模拟器等",
            paths: vec![h("Library/Developer")],
        },
        Def {
            id: "personal",
            label: "个人文件夹",
            description: "桌面、文稿、下载、影片、音乐、图片",
            paths: personal.iter().map(|p| h(p)).collect(),
        },
        Def {
            id: "homebrew",
            label: "Homebrew / /opt",
            description: "/opt 下安装的命令行工具（Homebrew 等）",
            paths: vec!["/opt".to_string()],
        },
        Def {
            id: "system_library",
            label: "系统资源库",
            description: "/Library：Command Line Tools、驱动、共享组件",
            paths: vec!["/Library".to_string()],
        },
        Def {
            id: "temp",
            label: "系统临时文件",
            description: "/private/var/folders，由系统自动管理",
            paths: vec!["/private/var/folders".to_string()],
        },
    ];

    let mut cats: Vec<DiskCategory> = Vec::new();
    let mut counted_in_home = 0u64;
    let mut claimed: BTreeSet<String> = BTreeSet::new();
    for d in &defs {
        let bytes: u64 = d.paths.iter().map(|p| kb(entries, p)).sum::<u64>() * 1024;
        for p in &d.paths {
            claimed.insert(p.clone());
            if is_descendant(p, home) {
                counted_in_home += kb(entries, p);
            }
        }
        let children = if d.id == "personal" {
            let mut c: Vec<DiskEntry> = d
                .paths
                .iter()
                .filter(|p| kb(entries, p) > 0)
                .map(|p| DiskEntry {
                    path: p.clone(),
                    bytes: kb(entries, p) * 1024,
                })
                .collect();
            c.sort_by(|a, b| b.bytes.cmp(&a.bytes));
            c
        } else {
            children_of(entries, &d.paths, &BTreeSet::new(), 12)
        };
        cats.push(DiskCategory {
            id: d.id.to_string(),
            label: d.label.to_string(),
            description: d.description.to_string(),
            bytes,
            paths: d.paths.clone(),
            children,
        });
    }

    // 个人目录里剩下的部分（隐藏目录、~/Library 其他子目录等）+ /Users/Shared
    let home_total = kb(entries, home);
    let other_home = home_total.saturating_sub(counted_in_home);
    let shared = kb(entries, "/Users/Shared");
    let library = h("Library");
    let mut exclude = claimed.clone();
    exclude.insert(library.clone());
    let other_children = children_of(
        entries,
        &[home.to_string(), library.clone(), "/Users".to_string()],
        &exclude,
        12,
    )
    .into_iter()
    .filter(|e| e.path != home)
    .collect();
    cats.push(DiskCategory {
        id: "other_home".to_string(),
        label: "其他个人数据".to_string(),
        description: "隐藏目录（.npm、.cargo 等）、~/Library 其余部分、/Users/Shared".to_string(),
        bytes: (other_home + shared) * 1024,
        paths: vec![home.to_string(), "/Users/Shared".to_string()],
        children: other_children,
    });

    cats.retain(|c| c.bytes > 0);
    cats.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    cats
}

pub fn top_entries(entries: &BTreeMap<String, u64>, home: &str, limit: usize) -> Vec<DiskEntry> {
    // 只列「叶子」意义上的大目录：跳过 home 本身和 home/Library 这类汇总层。
    let skip: BTreeSet<String> = [
        home.to_string(),
        format!("{home}/Library"),
        "/Applications".to_string(),
        "/Library".to_string(),
        "/opt".to_string(),
    ]
    .into_iter()
    .collect();
    let mut out: Vec<DiskEntry> = entries
        .iter()
        .filter(|(p, _)| !skip.contains(*p))
        .map(|(p, k)| DiskEntry {
            path: p.clone(),
            bytes: k * 1024,
        })
        .collect();
    out.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    out.truncate(limit);
    out
}

/// 对比两份快照，列出变化超过阈值的目录。增长按变化量降序在前，减少在后。
pub fn diff_snapshots(
    old: &BTreeMap<String, u64>,
    new: &BTreeMap<String, u64>,
    threshold_kb: u64,
) -> Vec<DiskChange> {
    let th = threshold_kb as i64;
    let mut out = Vec::new();
    let paths: BTreeSet<&String> = old.keys().chain(new.keys()).collect();
    for p in paths {
        let o = old.get(p).copied();
        let n = new.get(p).copied();
        let d = n.unwrap_or(0) as i64 - o.unwrap_or(0) as i64;
        if d.abs() < th {
            continue;
        }
        let status = match (o, n) {
            (None, Some(_)) => "new",
            (Some(_), None) => "gone",
            _ if d > 0 => "grown",
            _ => "shrunk",
        };
        out.push(DiskChange {
            path: p.clone(),
            old_bytes: o.unwrap_or(0) * 1024,
            new_bytes: n.unwrap_or(0) * 1024,
            delta_bytes: d * 1024,
            status: status.to_string(),
            redundant: false,
        });
    }

    // 父目录的变化如果 ≥90% 来自已列出的直接子项（同方向），标记为冗余。
    let snapshot: Vec<(String, i64)> = out
        .iter()
        .map(|c| (c.path.clone(), c.delta_bytes))
        .collect();
    for c in out.iter_mut() {
        let descendants: Vec<&(String, i64)> = snapshot
            .iter()
            .filter(|(p, _)| is_descendant(p, &c.path))
            .collect();
        let direct_sum: i64 = descendants
            .iter()
            .filter(|(p, _)| {
                !descendants
                    .iter()
                    .any(|(q, _)| q != p && is_descendant(p, q))
            })
            .map(|(_, d)| *d)
            .filter(|d| d.signum() == c.delta_bytes.signum())
            .sum();
        if direct_sum != 0 && (direct_sum.abs() as f64) >= 0.9 * (c.delta_bytes.abs() as f64) {
            c.redundant = true;
        }
    }

    out.sort_by(|a, b| {
        let ga = a.delta_bytes > 0;
        let gb = b.delta_bytes > 0;
        gb.cmp(&ga).then_with(|| {
            if ga {
                b.delta_bytes.cmp(&a.delta_bytes)
            } else {
                a.delta_bytes.cmp(&b.delta_bytes)
            }
        })
    });
    out
}

const SAFE_DOT_CACHE: &[&str] = &[
    "pip",
    "uv",
    "go-build",
    "yarn",
    "pnpm",
    "node-gyp",
    "pre-commit",
    "typescript",
    "Homebrew",
];

/// 根据快照生成清理建议。只做建议，不做任何文件操作。
pub fn build_suggestions(entries: &BTreeMap<String, u64>, home: &str) -> Vec<CleanupSuggestion> {
    let h = |s: &str| format!("{home}/{s}");
    let mut safe: Vec<CleanupSuggestion> = Vec::new();
    let mut review: Vec<CleanupSuggestion> = Vec::new();
    let mk = |path: &str, title: String, detail: &str, k: u64, level: &str, action: &str| {
        CleanupSuggestion {
            id: format!("{action}:{path}"),
            path: path.to_string(),
            title,
            detail: detail.to_string(),
            bytes: k * 1024,
            level: level.to_string(),
            action: action.to_string(),
        }
    };

    // --- 安全，可重新生成 ---
    let brew_cache = h("Library/Caches/Homebrew");
    let brew_kb = kb(entries, &brew_cache);
    if brew_kb >= 100 * MB {
        safe.push(mk(
            &brew_cache,
            "Homebrew 下载缓存".to_string(),
            "运行 brew cleanup --prune=all，只清理旧版本和下载的安装包，已安装的工具不受影响",
            brew_kb,
            "safe",
            "brew_cleanup",
        ));
    }

    let caches = h("Library/Caches");
    for (p, k) in entries.iter() {
        if parent_of(p) != Some(caches.as_str()) || *p == brew_cache || *k < 200 * MB {
            continue;
        }
        let name = last_component(p);
        if name.starts_with("com.apple.") || name == "CloudKit" {
            continue;
        }
        safe.push(mk(
            p,
            format!("{name} 缓存"),
            "应用缓存，退出该应用后再清理，下次打开会自动重建",
            *k,
            "safe",
            "trash",
        ));
    }

    let dot_cache = h(".cache");
    for (p, k) in entries.iter() {
        if parent_of(p) != Some(dot_cache.as_str()) || *k < 200 * MB {
            continue;
        }
        let name = last_component(p);
        if SAFE_DOT_CACHE.iter().any(|s| s.eq_ignore_ascii_case(name)) {
            safe.push(mk(
                p,
                format!("~/.cache/{name}"),
                "包管理器下载缓存，删除后按需重新下载",
                *k,
                "safe",
                "trash",
            ));
        } else if *k >= 300 * MB {
            review.push(mk(
                p,
                format!("~/.cache/{name}"),
                "运行时或模型缓存，删掉后下次使用会重新下载；不常用可以清理",
                *k,
                "review",
                "trash",
            ));
        }
    }

    for (rel, title, detail, min_kb) in [
        (
            "Library/Developer/Xcode/DerivedData",
            "Xcode 编译缓存（DerivedData）",
            "Xcode 的中间编译产物，删除后下次编译会重新生成",
            200 * MB,
        ),
        (
            ".npm/_cacache",
            "npm 下载缓存",
            "npm 的下载缓存，删除后按需重新下载",
            300 * MB,
        ),
        (
            ".gradle/caches",
            "Gradle 缓存",
            "Gradle 依赖缓存，删除后下次构建重新下载",
            500 * MB,
        ),
    ] {
        let p = h(rel);
        let k = kb(entries, &p);
        if k >= min_kb {
            safe.push(mk(&p, title.to_string(), detail, k, "safe", "trash"));
        }
    }

    let trash = h(".Trash");
    let trash_kb = kb(entries, &trash);
    if trash_kb >= 200 * MB {
        safe.push(mk(
            &trash,
            "废纸篓".to_string(),
            "废纸篓里的文件仍占用空间，请在访达中确认后自行清倒",
            trash_kb,
            "safe",
            "reveal",
        ));
    }

    // --- 需要你确认 ---
    let app_support = h("Library/Application Support");
    for (p, k) in entries.iter() {
        if parent_of(p) != Some(app_support.as_str()) || *k < 500 * MB {
            continue;
        }
        let name = last_component(p);
        let detail = match name {
            "MobileSync" => "iPhone / iPad 的本地备份，确认已有其他备份后可在访达中删除旧备份",
            "Claude" => "Claude 桌面版数据，其中 vm_bundles 是虚拟机镜像，删了下次使用会重新下载，通常建议保留",
            _ => "应用数据，可能包含登录状态、聊天记录、模型或虚拟机镜像。请先确认用途，再在访达中处理",
        };
        review.push(mk(
            p,
            format!("{name}（应用数据）"),
            detail,
            *k,
            "review",
            "reveal",
        ));
    }

    let mut apps: Vec<(&String, &u64)> = entries
        .iter()
        .filter(|(p, k)| {
            parent_of(p) == Some("/Applications") && p.ends_with(".app") && **k >= 500 * MB
        })
        .collect();
    apps.sort_by(|a, b| b.1.cmp(a.1));
    for (p, k) in apps.into_iter().take(6) {
        let name = last_component(p).trim_end_matches(".app");
        review.push(mk(
            p,
            format!("{name}（应用）"),
            "如果已经不再使用，可以卸载这个应用",
            *k,
            "review",
            "reveal",
        ));
    }

    for (rel, title, detail, min_kb) in [
        (
            "Downloads",
            "下载文件夹",
            "下载过的安装包和文件，挑不需要的删除",
            GB,
        ),
        (
            "Library/Developer/CoreSimulator",
            "iOS 模拟器",
            "旧版本模拟器可以在 Xcode 的 Devices and Simulators 中删除",
            GB,
        ),
    ] {
        let p = h(rel);
        let k = kb(entries, &p);
        if k >= min_kb {
            review.push(mk(&p, title.to_string(), detail, k, "review", "reveal"));
        }
    }

    let containers = h("Library/Containers");
    for (p, k) in entries.iter() {
        if parent_of(p) == Some(containers.as_str()) && *k >= GB {
            let name = last_component(p);
            review.push(mk(
                p,
                format!("{name}（沙盒数据）"),
                "App Store / 沙盒应用的数据（如微信聊天记录），建议在应用内清理",
                *k,
                "review",
                "reveal",
            ));
        }
    }

    safe.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    review.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    review.truncate(16);
    safe.extend(review);
    safe
}

/// 只有当前建议里 action=trash 的路径才允许移到废纸篓。
pub fn validate_trash_target(
    path: &str,
    home: &str,
    suggestions: &[CleanupSuggestion],
) -> Result<(), String> {
    if path.contains("/../") || path.ends_with("/..") || path.contains("/./") {
        return Err("路径不合法".to_string());
    }
    let allowed_roots = [
        format!("{home}/Library/Caches"),
        format!("{home}/.cache"),
        format!("{home}/Library/Developer/Xcode/DerivedData"),
        format!("{home}/.npm"),
        format!("{home}/.gradle"),
    ];
    let under_root = allowed_roots
        .iter()
        .any(|r| path == r.as_str() && r.ends_with("DerivedData") || is_descendant(path, r));
    if !under_root {
        return Err("只允许清理缓存类目录".to_string());
    }
    if !suggestions
        .iter()
        .any(|s| s.action == "trash" && s.path == path)
    {
        return Err("这个路径不在当前的清理建议中，请重新扫描后再试".to_string());
    }
    Ok(())
}

pub struct ReportInput<'a> {
    pub current: &'a Snapshot,
    pub compare: Option<&'a Snapshot>,
    pub compare_mode: &'a str,
    pub threshold_mb: u64,
    pub home: &'a str,
    pub baseline: Option<SnapshotInfo>,
    pub snapshots: Vec<SnapshotInfo>,
}

fn data_volume_bytes(meta: &SnapshotMeta) -> Option<u64> {
    let v: u64 = meta
        .volumes
        .iter()
        .filter(|v| v.role == "Data")
        .map(|v| v.used_bytes)
        .sum();
    (v > 0).then_some(v)
}

fn system_volume_bytes(meta: &SnapshotMeta) -> u64 {
    meta.volumes
        .iter()
        .filter(|v| v.role != "Data")
        .map(|v| v.used_bytes)
        .sum()
}

/// 「你的数据」：优先 Data 卷；否则 已用 − 系统卷；都拿不到时用 fallback。
fn user_data_of(meta: &SnapshotMeta, fallback: u64) -> u64 {
    data_volume_bytes(meta).unwrap_or_else(|| {
        let used = meta.disk_total_bytes.saturating_sub(meta.disk_free_bytes);
        if used > 0 {
            used.saturating_sub(system_volume_bytes(meta))
        } else {
            fallback
        }
    })
}

/// 扫描记录列表里的一行。
pub fn snapshot_info(snap: &Snapshot) -> SnapshotInfo {
    SnapshotInfo {
        id: snap.id.clone(),
        scanned_at: snap.meta.scanned_at.clone(),
        user_data_bytes: user_data_of(&snap.meta, 0),
        disk_total_bytes: snap.meta.disk_total_bytes,
        disk_free_bytes: snap.meta.disk_free_bytes,
        source_id: snap.meta.source_id.clone(),
    }
}

/// 超出上限时要删掉的旧扫描（ids 新到旧）；基线来源那次扫描永远保留。
pub fn ids_to_prune(ids: &[String], keep: usize, protected: Option<&str>) -> Vec<String> {
    ids.iter()
        .filter(|id| Some(id.as_str()) != protected)
        .skip(keep.saturating_sub(usize::from(
            protected.is_some_and(|p| ids.iter().any(|i| i == p)),
        )))
        .cloned()
        .collect()
}

pub fn build_report(input: ReportInput) -> DiskReport {
    let cur = input.current;
    let meta = &cur.meta;
    let system_bytes = system_volume_bytes(meta);
    let categories = categorize(&cur.entries, input.home);
    let counted: u64 = categories.iter().map(|c| c.bytes).sum();
    let user_data_bytes = user_data_of(meta, counted);
    let unaccounted_bytes = user_data_bytes.saturating_sub(counted);

    let threshold_kb = input.threshold_mb.max(1) * MB;
    let (changes, compare_to, user_data_delta_bytes) = match input.compare {
        Some(old) => {
            let changes = diff_snapshots(&old.entries, &cur.entries, threshold_kb);
            let delta = match (data_volume_bytes(&old.meta), data_volume_bytes(meta)) {
                (Some(o), Some(n)) => Some(n as i64 - o as i64),
                _ => None,
            };
            (
                changes,
                Some(CompareInfo {
                    id: old.id.clone(),
                    scanned_at: old.meta.scanned_at.clone(),
                    mode: input.compare_mode.to_string(),
                }),
                delta,
            )
        }
        None => (Vec::new(), None, None),
    };

    DiskReport {
        snapshot_id: cur.id.clone(),
        scanned_at: meta.scanned_at.clone(),
        disk_total_bytes: meta.disk_total_bytes,
        disk_free_bytes: meta.disk_free_bytes,
        volumes: meta.volumes.clone(),
        system_bytes,
        user_data_bytes,
        categories,
        unaccounted_bytes,
        top_entries: top_entries(&cur.entries, input.home, 15),
        compare_mode: input.compare_mode.to_string(),
        compare_to,
        user_data_delta_bytes,
        threshold_mb: input.threshold_mb,
        changes,
        suggestions: build_suggestions(&cur.entries, input.home),
        baseline: input.baseline,
        snapshots: input.snapshots,
    }
}

// ---------------------------------------------------------------------------
// macOS: scanning, storage and Tauri commands
// ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use crate::commands::env::{find_brew_path, home_dir};
    use crate::fs_util::atomic_write;
    use chrono::{DateTime, Local};
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicBool, Ordering};
    use tauri::{AppHandle, Emitter};
    use tokio::process::Command;

    /// 每份快照只有几 KB，扫描记录基本全部保留；这里只是防止无限增长的安全上限。
    const MAX_SNAPSHOTS: usize = 500;
    const BASELINE_ID: &str = "baseline";
    static SCANNING: AtomicBool = AtomicBool::new(false);

    struct ScanGuard;
    impl Drop for ScanGuard {
        fn drop(&mut self) {
            SCANNING.store(false, Ordering::SeqCst);
        }
    }

    fn snapshot_dir() -> PathBuf {
        home_dir()
            .join("Library/Application Support/com.starbycove.openbox")
            .join("disk-snapshots")
    }

    fn home_str() -> String {
        normalize_path(&home_dir().to_string_lossy())
    }

    fn valid_id(id: &str) -> bool {
        id == BASELINE_ID
            || (!id.is_empty()
                && id.len() <= 32
                && id
                    .chars()
                    .all(|c| c.is_ascii_digit() || c == '-' || c == '_'))
    }

    fn file_time(path: &Path) -> String {
        std::fs::metadata(path)
            .and_then(|m| m.modified())
            .map(|t| DateTime::<Local>::from(t).to_rfc3339())
            .unwrap_or_default()
    }

    fn load_snapshot(dir: &Path, id: &str) -> Option<Snapshot> {
        if !valid_id(id) {
            return None;
        }
        let tsv_path = dir.join(format!("{id}.tsv"));
        let tsv = std::fs::read_to_string(&tsv_path).ok()?;
        let meta = std::fs::read_to_string(dir.join(format!("{id}.json")))
            .ok()
            .and_then(|s| serde_json::from_str::<SnapshotMeta>(&s).ok());
        Some(build_snapshot(id, &tsv, meta, &file_time(&tsv_path)))
    }

    /// 时间戳快照，按 id（即时间）从新到旧。
    fn list_snapshot_ids(dir: &Path) -> Vec<String> {
        let Ok(rd) = std::fs::read_dir(dir) else {
            return Vec::new();
        };
        let mut ids: Vec<String> = rd
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().to_string();
                let id = name.strip_suffix(".tsv")?.to_string();
                (id.starts_with("20") && valid_id(&id)).then_some(id)
            })
            .collect();
        ids.sort();
        ids.reverse();
        ids
    }

    fn snapshot_infos(dir: &Path) -> Vec<SnapshotInfo> {
        list_snapshot_ids(dir)
            .into_iter()
            .filter_map(|id| load_snapshot(dir, &id).map(|s| snapshot_info(&s)))
            .collect()
    }

    fn baseline_info(dir: &Path) -> Option<SnapshotInfo> {
        load_snapshot(dir, BASELINE_ID).map(|s| snapshot_info(&s))
    }

    fn remove_snapshot_files(dir: &Path, id: &str) {
        let _ = std::fs::remove_file(dir.join(format!("{id}.tsv")));
        let _ = std::fs::remove_file(dir.join(format!("{id}.json")));
    }

    fn prune(dir: &Path) {
        let protected = baseline_info(dir).and_then(|b| b.source_id);
        let ids = list_snapshot_ids(dir);
        for id in ids_to_prune(&ids, MAX_SNAPSHOTS, protected.as_deref()) {
            remove_snapshot_files(dir, &id);
        }
    }

    fn write_snapshot(dir: &Path, id: &str, tsv: &str, meta: &SnapshotMeta) -> Result<(), String> {
        std::fs::create_dir_all(dir).map_err(|e| format!("无法创建快照目录: {e}"))?;
        atomic_write(&dir.join(format!("{id}.tsv")), tsv, None)
            .map_err(|e| format!("保存快照失败: {e}"))?;
        let json = serde_json::to_string_pretty(meta).map_err(|e| e.to_string())?;
        atomic_write(&dir.join(format!("{id}.json")), json, None)
            .map_err(|e| format!("保存快照信息失败: {e}"))
    }

    fn make_report(
        dir: &Path,
        current_id: Option<&str>,
        compare: &str,
        threshold_mb: u64,
    ) -> Option<DiskReport> {
        let ids = list_snapshot_ids(dir);
        let cur_id = match current_id {
            Some(id) => id.to_string(),
            None => ids.first()?.clone(),
        };
        let current = load_snapshot(dir, &cur_id)?;
        let baseline = load_snapshot(dir, BASELINE_ID);
        let compare_snap = if compare == "previous" {
            ids.iter()
                .skip_while(|id| **id != cur_id)
                .nth(1)
                .and_then(|id| load_snapshot(dir, id))
        } else {
            // 基线正是这次扫描本身时，没有可对比的内容。
            baseline
                .clone()
                .filter(|b| b.meta.source_id.as_deref() != Some(cur_id.as_str()))
        };
        let home = home_str();
        Some(build_report(ReportInput {
            current: &current,
            compare: compare_snap.as_ref(),
            compare_mode: if compare == "previous" {
                "previous"
            } else {
                "baseline"
            },
            threshold_mb,
            home: &home,
            baseline: baseline.map(|b| snapshot_info(&b)),
            snapshots: snapshot_infos(dir),
        }))
    }

    async fn shell_output(cmd: &str) -> Option<String> {
        let out = Command::new("/bin/sh")
            .arg("-c")
            .arg(cmd)
            .output()
            .await
            .ok()?;
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).to_string())
    }

    async fn read_volumes() -> (u64, u64, Vec<DiskVolume>) {
        let container =
            shell_output("/usr/sbin/diskutil info -plist / | /usr/bin/plutil -convert json -o - -")
                .await
                .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
                .and_then(|v| {
                    v.get("APFSContainerReference")?
                        .as_str()
                        .map(|s| s.to_string())
                })
                .filter(|r| r.starts_with("disk") && r[4..].chars().all(|c| c.is_ascii_digit()));
        if let Some(container) = container {
            let cmd = format!(
                "/usr/sbin/diskutil apfs list -plist {container} | /usr/bin/plutil -convert json -o - -"
            );
            if let Some(parsed) = shell_output(&cmd)
                .await
                .and_then(|s| parse_apfs_container_json(&s))
            {
                return parsed;
            }
        }
        let (total, free) = shell_output("/bin/df -k /")
            .await
            .and_then(|s| parse_df(&s))
            .unwrap_or((0, 0));
        (total, free, Vec::new())
    }

    async fn run_du(args: &[&str]) -> String {
        // du 遇到无权限的目录会返回非 0，但 stdout 仍然有效。
        match Command::new("/usr/bin/du").args(args).output().await {
            Ok(out) => String::from_utf8_lossy(&out.stdout).to_string(),
            Err(_) => String::new(),
        }
    }

    fn emit_progress(app: &AppHandle, step: u32, total: u32, label: &str) {
        let _ = app.emit(
            "disk-scan-progress",
            DiskScanProgress {
                step,
                total,
                label: label.to_string(),
            },
        );
    }

    #[tauri::command]
    pub async fn scan_disk_usage(
        app: AppHandle,
        compare: String,
        threshold_mb: u64,
    ) -> Result<DiskReport, String> {
        if SCANNING.swap(true, Ordering::SeqCst) {
            return Err("正在扫描中，请稍候".to_string());
        }
        let _guard = ScanGuard;
        let home = home_str();
        let total_steps = 5;

        emit_progress(&app, 1, total_steps, "读取 APFS 卷信息");
        let (disk_total, disk_free, volumes) = read_volumes().await;

        let mut text = String::new();
        let jobs: [(&str, Vec<&str>); 4] = [
            (
                "扫描个人目录（最久，约 1–2 分钟）",
                vec!["-xk", "-d", "3", home.as_str()],
            ),
            (
                "扫描 /Applications",
                vec!["-xk", "-d", "1", "/Applications"],
            ),
            (
                "扫描 /Library 与 /opt",
                vec!["-xk", "-d", "2", "/Library", "/opt"],
            ),
            (
                "扫描系统临时文件",
                vec!["-xk", "-d", "0", "/private/var/folders", "/Users/Shared"],
            ),
        ];
        for (i, (label, args)) in jobs.iter().enumerate() {
            emit_progress(&app, i as u32 + 2, total_steps, label);
            text.push_str(&run_du(args).await);
        }

        let (entries, _) = parse_tsv(&text);
        if entries.is_empty() {
            return Err("没有读取到任何目录大小，请检查 OpenBox 的文件访问权限".to_string());
        }
        let now = Local::now();
        let id = now.format("%Y-%m-%d_%H%M%S").to_string();
        let meta = SnapshotMeta {
            scanned_at: now.to_rfc3339(),
            disk_total_bytes: disk_total,
            disk_free_bytes: disk_free,
            volumes: volumes.clone(),
            source_id: None,
        };
        let tsv = render_snapshot_tsv(&entries, &volumes);
        let dir = snapshot_dir();
        write_snapshot(&dir, &id, &tsv, &meta)?;
        if !dir.join(format!("{BASELINE_ID}.tsv")).exists() {
            let base_meta = SnapshotMeta {
                source_id: Some(id.clone()),
                ..meta.clone()
            };
            write_snapshot(&dir, BASELINE_ID, &tsv, &base_meta)?;
        }
        prune(&dir);

        make_report(&dir, Some(&id), &compare, threshold_mb)
            .ok_or_else(|| "读取快照失败".to_string())
    }

    #[tauri::command]
    pub async fn load_disk_report(
        compare: String,
        threshold_mb: u64,
        snapshot_id: Option<String>,
    ) -> Result<Option<DiskReport>, String> {
        let dir = snapshot_dir();
        if let Some(id) = snapshot_id.as_deref() {
            if !valid_id(id) || id == BASELINE_ID {
                return Err("快照 id 不合法".to_string());
            }
        }
        Ok(make_report(
            &dir,
            snapshot_id.as_deref(),
            &compare,
            threshold_mb,
        ))
    }

    #[tauri::command]
    pub async fn set_disk_baseline(snapshot_id: String) -> Result<(), String> {
        let dir = snapshot_dir();
        if snapshot_id == BASELINE_ID || !valid_id(&snapshot_id) {
            return Err("快照 id 不合法".to_string());
        }
        let snap = load_snapshot(&dir, &snapshot_id).ok_or("找不到这份快照")?;
        let tsv = std::fs::read_to_string(dir.join(format!("{snapshot_id}.tsv")))
            .map_err(|e| format!("读取快照失败: {e}"))?;
        let meta = SnapshotMeta {
            source_id: Some(snapshot_id),
            ..snap.meta
        };
        write_snapshot(&dir, BASELINE_ID, &tsv, &meta)
    }

    #[tauri::command]
    pub async fn list_disk_snapshots() -> Result<DiskHistory, String> {
        let dir = snapshot_dir();
        Ok(DiskHistory {
            baseline: baseline_info(&dir),
            snapshots: snapshot_infos(&dir),
        })
    }

    /// 删除一次扫描记录（只删 OpenBox 自己保存的快照文件，不影响基线副本）。
    #[tauri::command]
    pub async fn delete_disk_snapshot(snapshot_id: String) -> Result<(), String> {
        if snapshot_id == BASELINE_ID || !valid_id(&snapshot_id) {
            return Err("快照 id 不合法".to_string());
        }
        let dir = snapshot_dir();
        if !dir.join(format!("{snapshot_id}.tsv")).exists() {
            return Err("找不到这份扫描记录".to_string());
        }
        remove_snapshot_files(&dir, &snapshot_id);
        Ok(())
    }

    /// 导入 disk_scan.sh 生成的快照（如 snapshots/baseline.tsv）作为基线。
    #[tauri::command]
    pub async fn import_disk_baseline(path: String) -> Result<(), String> {
        let p = PathBuf::from(path.trim());
        let size = std::fs::metadata(&p)
            .map_err(|e| format!("无法读取文件: {e}"))?
            .len();
        if size > 20 * 1024 * 1024 {
            return Err("文件过大，不像是磁盘快照".to_string());
        }
        let text = std::fs::read_to_string(&p).map_err(|e| format!("无法读取文件: {e}"))?;
        let snap = build_snapshot(BASELINE_ID, &text, None, &file_time(&p));
        if snap.entries.is_empty() {
            return Err("文件里没有「KB<TAB>路径」格式的记录".to_string());
        }
        let tsv = render_snapshot_tsv(&snap.entries, &snap.meta.volumes);
        write_snapshot(&snapshot_dir(), BASELINE_ID, &tsv, &snap.meta)
    }

    async fn dir_kb(path: &str) -> u64 {
        let out = run_du(&["-sk", path]).await;
        parse_tsv(&out).0.values().next().copied().unwrap_or(0)
    }

    fn move_to_trash(path: &Path, home: &Path) -> Result<(), String> {
        let trash = home.join(".Trash");
        let name = path
            .file_name()
            .ok_or("路径不合法")?
            .to_string_lossy()
            .to_string();
        let mut target = trash.join(&name);
        if target.exists() {
            target = trash.join(format!("{name} {}", Local::now().format("%H.%M.%S")));
        }
        if std::fs::rename(path, &target).is_ok() {
            return Ok(());
        }
        // 直接移入 ~/.Trash 失败（权限）时，交给访达处理。
        let escaped = path
            .to_string_lossy()
            .replace('\\', "\\\\")
            .replace('"', "\\\"");
        let script = format!("tell application \"Finder\" to delete (POSIX file \"{escaped}\")");
        let status = std::process::Command::new("/usr/bin/osascript")
            .args(["-e", &script])
            .status()
            .map_err(|e| format!("移到废纸篓失败: {e}"))?;
        if status.success() {
            Ok(())
        } else {
            Err("移到废纸篓失败，可能需要在「系统设置 › 隐私与安全性 › 自动化」中允许 OpenBox 控制访达".to_string())
        }
    }

    #[tauri::command]
    pub async fn run_disk_cleanup(
        action: String,
        path: String,
    ) -> Result<DiskCleanupResult, String> {
        let home = home_str();
        let dir = snapshot_dir();
        let latest = list_snapshot_ids(&dir)
            .first()
            .and_then(|id| load_snapshot(&dir, id))
            .ok_or("还没有扫描记录，请先扫描")?;
        let suggestions = build_suggestions(&latest.entries, &home);

        match action.as_str() {
            "brew_cleanup" => {
                let brew = find_brew_path().ok_or("没有找到 Homebrew")?;
                let cache = format!("{home}/Library/Caches/Homebrew");
                let before = dir_kb(&cache).await;
                let out = Command::new(&brew)
                    .args(["cleanup", "--prune=all"])
                    .env("HOMEBREW_NO_AUTO_UPDATE", "1")
                    .output()
                    .await
                    .map_err(|e| format!("运行 brew cleanup 失败: {e}"))?;
                if !out.status.success() {
                    let err = String::from_utf8_lossy(&out.stderr);
                    return Err(format!("brew cleanup 失败: {}", err.trim()));
                }
                let after = dir_kb(&cache).await;
                let freed = before.saturating_sub(after) * 1024;
                Ok(DiskCleanupResult {
                    message: "Homebrew 缓存已清理".to_string(),
                    freed_bytes: freed,
                })
            }
            "trash" => {
                let path = normalize_path(path.trim());
                validate_trash_target(&path, &home, &suggestions)?;
                let p = PathBuf::from(&path);
                if !p.exists() {
                    return Err("目录已经不存在".to_string());
                }
                let freed = kb(&latest.entries, &path) * 1024;
                move_to_trash(&p, &home_dir())?;
                Ok(DiskCleanupResult {
                    message: format!(
                        "已移到废纸篓：{}（清倒废纸篓后才会释放空间）",
                        last_component(&path)
                    ),
                    freed_bytes: freed,
                })
            }
            _ => Err("不支持的清理操作".to_string()),
        }
    }

    #[tauri::command]
    pub async fn reveal_disk_path(path: String) -> Result<(), String> {
        let p = PathBuf::from(path.trim());
        if !p.is_absolute() || !p.exists() {
            return Err("路径不存在".to_string());
        }
        let status = Command::new("/usr/bin/open")
            .arg("-R")
            .arg(&p)
            .status()
            .await
            .map_err(|e| format!("无法打开访达: {e}"))?;
        if status.success() {
            Ok(())
        } else {
            Err("打开访达失败".to_string())
        }
    }

    #[tauri::command]
    pub async fn open_disk_snapshot_dir() -> Result<(), String> {
        let dir = snapshot_dir();
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        Command::new("/usr/bin/open")
            .arg(&dir)
            .status()
            .await
            .map_err(|e| format!("无法打开访达: {e}"))?;
        Ok(())
    }
}

#[cfg(target_os = "macos")]
pub use mac::*;

#[cfg(test)]
mod tests {
    use super::*;

    const HOME: &str = "/Users/me";

    fn map(items: &[(&str, u64)]) -> BTreeMap<String, u64> {
        items.iter().map(|(p, k)| (p.to_string(), *k)).collect()
    }

    #[test]
    fn parses_script_snapshot_with_volumes() {
        let text = "14000000\t[卷] Macintosh HD\n47185920\t[卷] Macintosh HD - Data\n11534336\t/Users/me/Library/Application Support\n20480\t/Applications/Foo.app/\nbad line\n";
        let snap = build_snapshot("baseline", text, None, "t");
        assert_eq!(snap.entries.len(), 2);
        assert!(snap.entries.contains_key("/Applications/Foo.app"));
        assert_eq!(snap.meta.volumes.len(), 2);
        let data = snap.meta.volumes.iter().find(|v| v.role == "Data").unwrap();
        assert_eq!(data.name, "Macintosh HD - Data");
        assert_eq!(data.used_bytes, 47185920 * 1024);
    }

    #[test]
    fn render_then_parse_roundtrips_and_filters_small_dirs() {
        let entries = map(&[("/a", 20 * MB), ("/b", 5 * MB)]);
        let vols = vec![DiskVolume {
            name: "VM".into(),
            role: "VM".into(),
            used_bytes: 1024 * 1024,
        }];
        let tsv = render_snapshot_tsv(&entries, &vols);
        let (e, v) = parse_tsv(&tsv);
        assert_eq!(e.len(), 1);
        assert_eq!(v.get("VM"), Some(&1024));
    }

    #[test]
    fn parses_apfs_json_and_df() {
        let json = r#"{"Containers":[{"CapacityCeiling":245000000000,"CapacityFree":172000000000,
            "Volumes":[{"Name":"Macintosh HD","CapacityInUse":13800000000,"Roles":["System"]},
                       {"Name":"Macintosh HD - Data","CapacityInUse":45000000000,"Roles":["Data"]},
                       {"Name":"Preboot","CapacityInUse":10000000000,"Roles":["Preboot"]}]}]}"#;
        let (total, free, vols) = parse_apfs_container_json(json).unwrap();
        assert_eq!(total, 245_000_000_000);
        assert_eq!(free, 172_000_000_000);
        assert_eq!(vols[1].role, "Data");
        let df = "Filesystem 1024-blocks Used Available Capacity\n/dev/disk3s1s1 239362496 14000000 167000000 8% /\n";
        assert_eq!(parse_df(df), Some((239362496 * 1024, 167000000 * 1024)));
    }

    #[test]
    fn diff_respects_threshold_and_marks_redundant_parents() {
        let old = map(&[
            ("/Users/me", 10 * GB),
            ("/Users/me/Library", 6 * GB),
            ("/Users/me/Library/Caches", 1 * GB),
            ("/Users/me/Downloads", 300 * MB),
            ("/Users/me/Gone", 500 * MB),
        ]);
        let new = map(&[
            ("/Users/me", 12 * GB),
            ("/Users/me/Library", 8 * GB),
            ("/Users/me/Library/Caches", 3 * GB),
            ("/Users/me/Downloads", 350 * MB), // +50MB, below threshold
            ("/Users/me/New", 200 * MB),
        ]);
        let changes = diff_snapshots(&old, &new, 100 * MB);
        let paths: Vec<&str> = changes.iter().map(|c| c.path.as_str()).collect();
        assert!(!paths.contains(&"/Users/me/Downloads"));
        let caches = changes
            .iter()
            .find(|c| c.path == "/Users/me/Library/Caches")
            .unwrap();
        assert_eq!(caches.status, "grown");
        assert!(!caches.redundant);
        let lib = changes
            .iter()
            .find(|c| c.path == "/Users/me/Library")
            .unwrap();
        assert!(lib.redundant, "Library growth is fully explained by Caches");
        let gone = changes.iter().find(|c| c.path == "/Users/me/Gone").unwrap();
        assert_eq!(gone.status, "gone");
        assert!(changes
            .iter()
            .any(|c| c.path == "/Users/me/New" && c.status == "new"));
        // growth first, then shrink
        assert!(changes.first().unwrap().delta_bytes > 0);
        assert!(changes.last().unwrap().delta_bytes < 0);
    }

    #[test]
    fn categorizes_user_data() {
        let e = map(&[
            ("/Users/me", 20 * GB),
            ("/Users/me/Library", 17 * GB),
            ("/Users/me/Library/Application Support", 11 * GB),
            ("/Users/me/Library/Application Support/Claude", 7 * GB),
            ("/Users/me/Library/Caches", 5 * GB),
            ("/Users/me/Library/Caches/Homebrew", 3 * GB),
            ("/Users/me/.cache", 1 * GB),
            ("/Users/me/Documents", 200 * MB),
            ("/Users/me/.npm", 500 * MB),
            ("/Applications", 11 * GB),
            ("/Applications/ChatGPT.app", 1536 * MB),
        ]);
        let cats = categorize(&e, HOME);
        let get = |id: &str| cats.iter().find(|c| c.id == id).unwrap();
        assert_eq!(get("app_support").bytes, 11 * GB * 1024);
        assert_eq!(get("caches").bytes, 6 * GB * 1024);
        assert_eq!(
            get("app_support").children[0].path,
            "/Users/me/Library/Application Support/Claude"
        );
        // home 20GB - (11 + 5 + 1 + 0.2) = 2.8GB
        let other = get("other_home");
        assert_eq!(
            other.bytes,
            (20 * GB - 11 * GB - 5 * GB - GB - 200 * MB) * 1024
        );
        assert!(other.children.iter().any(|c| c.path == "/Users/me/.npm"));
        assert!(!other
            .children
            .iter()
            .any(|c| c.path == "/Users/me/Library/Caches"));
        assert_eq!(cats[0].id, "app_support");
    }

    #[test]
    fn suggestions_split_safe_and_review() {
        let e = map(&[
            ("/Users/me/Library/Caches/Homebrew", 3 * GB),
            ("/Users/me/Library/Caches/com.apple.Safari", 1 * GB),
            ("/Users/me/Library/Caches/Google", 500 * MB),
            ("/Users/me/Library/Caches/Tiny", 50 * MB),
            ("/Users/me/.cache/codex-runtimes", 1200 * MB),
            ("/Users/me/.cache/pip", 400 * MB),
            ("/Users/me/Library/Application Support/Claude", 7 * GB),
            ("/Applications/ChatGPT.app", 1536 * MB),
            ("/Applications/Small.app", 100 * MB),
        ]);
        let s = build_suggestions(&e, HOME);
        let find = |p: &str| s.iter().find(|x| x.path == p);
        assert_eq!(
            find("/Users/me/Library/Caches/Homebrew").unwrap().action,
            "brew_cleanup"
        );
        assert!(find("/Users/me/Library/Caches/com.apple.Safari").is_none());
        assert!(find("/Users/me/Library/Caches/Tiny").is_none());
        assert_eq!(
            find("/Users/me/Library/Caches/Google").unwrap().level,
            "safe"
        );
        assert_eq!(find("/Users/me/.cache/pip").unwrap().level, "safe");
        assert_eq!(
            find("/Users/me/.cache/codex-runtimes").unwrap().level,
            "review"
        );
        let claude = find("/Users/me/Library/Application Support/Claude").unwrap();
        assert_eq!(
            (claude.level.as_str(), claude.action.as_str()),
            ("review", "reveal")
        );
        assert_eq!(find("/Applications/ChatGPT.app").unwrap().action, "reveal");
        assert!(find("/Applications/Small.app").is_none());
        // safe items come first
        let first_review = s.iter().position(|x| x.level == "review").unwrap();
        assert!(s[..first_review].iter().all(|x| x.level == "safe"));
    }

    #[test]
    fn trash_validation_only_allows_suggested_cache_dirs() {
        let e = map(&[
            ("/Users/me/Library/Caches/Google", 500 * MB),
            ("/Users/me/Library/Application Support/Claude", 7 * GB),
        ]);
        let s = build_suggestions(&e, HOME);
        assert!(validate_trash_target("/Users/me/Library/Caches/Google", HOME, &s).is_ok());
        assert!(validate_trash_target("/Users/me/Library/Caches", HOME, &s).is_err());
        assert!(validate_trash_target("/Users/me/Library/Caches/Other", HOME, &s).is_err());
        assert!(
            validate_trash_target("/Users/me/Library/Application Support/Claude", HOME, &s)
                .is_err()
        );
        assert!(validate_trash_target("/Users/me/Library/Caches/../Mail", HOME, &s).is_err());
        assert!(validate_trash_target("/Users/me", HOME, &s).is_err());
    }

    #[test]
    fn prune_keeps_newest_and_baseline_source() {
        let ids: Vec<String> = ["5", "4", "3", "2", "1"].iter().map(|s| s.to_string()).collect();
        assert_eq!(ids_to_prune(&ids, 3, None), vec!["2", "1"]);
        // 基线来源 "1" 永远保留，并占一个名额
        assert_eq!(ids_to_prune(&ids, 3, Some("1")), vec!["3", "2"]);
        // 基线来源已在最新几次里
        assert_eq!(ids_to_prune(&ids, 3, Some("4")), vec!["2", "1"]);
        // 基线来源已被删除（导入的基线等）
        assert_eq!(ids_to_prune(&ids, 3, Some("x")), vec!["2", "1"]);
        assert!(ids_to_prune(&ids, 10, Some("1")).is_empty());
    }

    #[test]
    fn snapshot_info_estimates_user_data() {
        let mut meta = SnapshotMeta {
            scanned_at: "t".into(),
            disk_total_bytes: 100,
            disk_free_bytes: 40,
            volumes: vec![DiskVolume {
                name: "Macintosh HD".into(),
                role: "System".into(),
                used_bytes: 15,
            }],
            source_id: Some("2026-12-12_093500".into()),
        };
        let snap = Snapshot {
            id: "baseline".into(),
            meta: meta.clone(),
            entries: BTreeMap::new(),
        };
        let info = snapshot_info(&snap);
        assert_eq!(info.user_data_bytes, 45);
        assert_eq!(info.source_id.as_deref(), Some("2026-12-12_093500"));
        meta.volumes.push(DiskVolume {
            name: "Data".into(),
            role: "Data".into(),
            used_bytes: 42,
        });
        let snap = Snapshot { meta, ..snap };
        assert_eq!(snapshot_info(&snap).user_data_bytes, 42);
    }

    #[test]
    fn report_uses_volumes_for_system_vs_user() {
        let snap = Snapshot {
            id: "2026-12-12_093500".into(),
            meta: SnapshotMeta {
                scanned_at: "t".into(),
                disk_total_bytes: 245 * GB * 1024,
                disk_free_bytes: 172 * GB * 1024,
                volumes: vec![
                    DiskVolume {
                        name: "Macintosh HD".into(),
                        role: "System".into(),
                        used_bytes: 14 * GB * 1024,
                    },
                    DiskVolume {
                        name: "Preboot".into(),
                        role: "Preboot".into(),
                        used_bytes: 10 * GB * 1024,
                    },
                    DiskVolume {
                        name: "Macintosh HD - Data".into(),
                        role: "Data".into(),
                        used_bytes: 45 * GB * 1024,
                    },
                ],
                source_id: None,
            },
            entries: map(&[("/Users/me", 20 * GB), ("/Applications", 11 * GB)]),
        };
        let r = build_report(ReportInput {
            current: &snap,
            compare: None,
            compare_mode: "baseline",
            threshold_mb: 100,
            home: HOME,
            baseline: None,
            snapshots: vec![],
        });
        assert_eq!(r.system_bytes, 24 * GB * 1024);
        assert_eq!(r.user_data_bytes, 45 * GB * 1024);
        assert_eq!(r.unaccounted_bytes, 14 * GB * 1024);
        assert!(r.compare_to.is_none());
    }
}
