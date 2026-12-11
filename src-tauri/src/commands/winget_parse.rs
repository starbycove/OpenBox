//! winget 文本输出的解析和参数拼装。
//!
//! 这个模块不启动进程，macOS 上的 `cargo test` 也能覆盖它。Windows 命令在
//! `winget.rs` 里调用这里的结果。非 Windows 测试构建里，部分函数只被 Windows
//! 命令引用，所以这里关掉 dead_code。
#![cfg_attr(not(target_os = "windows"), allow(dead_code))]

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WingetSourceRow {
    pub name: String,
    pub id: String,
    pub argument: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WingetSearchHit {
    pub name: String,
    pub id: String,
    pub version: String,
    pub source: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WingetInstalledPackage {
    pub name: String,
    pub id: String,
    pub version: String,
    pub available: String,
    pub source: String,
    pub manageable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallLine {
    pub stage: &'static str,
    pub progress: Option<u8>,
    pub replace_last: bool,
}

pub const APP_INSTALLER_STORE_URI: &str = "ms-windows-store://pdp/?ProductId=9NBLGGH4NNS1";
pub const APP_INSTALLER_WEB_URL: &str = "https://apps.microsoft.com/detail/9nblggh4nns1";

pub fn strip_ansi(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '\u{1b}' && i + 1 < chars.len() && chars[i + 1] == '[' {
            i += 2;
            while i < chars.len() && !chars[i].is_ascii_alphabetic() {
                i += 1;
            }
            if i < chars.len() {
                i += 1;
            }
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

pub fn normalize_output_lines(raw: &str) -> Vec<String> {
    strip_ansi(&raw.replace('\r', "\n"))
        .lines()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .collect()
}

pub fn parse_winget_version(output: &str) -> Option<String> {
    for line in normalize_output_lines(output) {
        if let Some(version) = find_version_token(&line) {
            return Some(version);
        }
    }
    None
}

fn find_version_token(text: &str) -> Option<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let start = if chars[i] == 'v' || chars[i] == 'V' {
            i + 1
        } else if chars[i].is_ascii_digit() {
            i
        } else {
            i += 1;
            continue;
        };
        if let Some(token) = scan_dotted_number(&chars, start) {
            if token.contains('.') {
                return Some(token);
            }
        }
        i += 1;
    }
    None
}

fn scan_dotted_number(chars: &[char], start: usize) -> Option<String> {
    if start >= chars.len() || !chars[start].is_ascii_digit() {
        return None;
    }
    let mut out = String::new();
    let mut i = start;
    let mut saw_digit = false;
    while i < chars.len() {
        let c = chars[i];
        if c.is_ascii_digit() {
            saw_digit = true;
            out.push(c);
            i += 1;
        } else if c == '.' && saw_digit && i + 1 < chars.len() && chars[i + 1].is_ascii_digit() {
            out.push('.');
            saw_digit = false;
            i += 1;
        } else {
            break;
        }
    }
    if out.is_empty() { None } else { Some(out) }
}

pub fn output_has_source_failure(output: &str) -> bool {
    let lower = output.to_lowercase();
    lower.contains("failed when opening source")
        || lower.contains("failed in attempting to update the source")
        || output.contains("无法打开源")
        || output.contains("打开源失败")
        || output.contains("尝试更新源时失败")
}

pub fn output_means_not_found(output: &str) -> bool {
    let lower = output.to_lowercase();
    lower.contains("no package found")
        || lower.contains("no installed package found")
        || output.contains("找不到与输入条件匹配")
        || output.contains("找不到匹配")
}

pub fn output_means_already_present(output: &str) -> bool {
    let lower = output.to_lowercase();
    lower.contains("already installed")
        || lower.contains("no available upgrade")
        || lower.contains("no applicable upgrade")
        || lower.contains("no newer package versions")
        || output.contains("已安装更高版本")
        || output.contains("没有适用的升级")
        || output.contains("没有可用的升级")
        || output.contains("已安装现有")
        || output.contains("找到已安装")
}

pub fn output_needs_elevation(output: &str, exit_code: i32) -> bool {
    // 740 = ERROR_ELEVATION_REQUIRED；-2147024891 = HRESULT_FROM_WIN32(ACCESS_DENIED)
    if exit_code == 740 || exit_code == -2147024891 {
        return true;
    }
    let lower = output.to_lowercase();
    lower.contains("0x80070005")
        || lower.contains("requires elevation")
        || lower.contains("requires administrator")
        || lower.contains("access is denied")
        || output.contains("需要提升")
        || output.contains("需要管理员")
        || output.contains("管理员权限")
        || output.contains("拒绝访问")
}

pub fn output_means_uac_cancelled(output: &str, exit_code: i32) -> bool {
    if exit_code == 1223 {
        return true;
    }
    let lower = output.to_lowercase();
    lower.contains("0x800704c7")
        || lower.contains("operation was canceled")
        || lower.contains("operation was cancelled")
        || output.contains("用户已取消")
        || output.contains("操作已被用户取消")
}

pub fn parse_percent(line: &str) -> Option<u8> {
    let idx = line.rfind('%')?;
    let digits: String = line[..idx]
        .chars()
        .rev()
        .take_while(|c| c.is_ascii_digit())
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    if digits.is_empty() {
        return None;
    }
    let value: u8 = digits.parse().ok()?;
    if value > 100 { None } else { Some(value) }
}

pub fn classify_install_line(line: &str) -> InstallLine {
    let trimmed = line.trim();
    let lower = trimmed.to_lowercase();
    let progress = parse_percent(trimmed);
    let bar = trimmed.contains('█')
        || trimmed.contains('▒')
        || trimmed.contains('░')
        || (progress.is_some() && trimmed.chars().filter(|c| c.is_ascii_alphanumeric()).count() <= 4);
    let stage = if lower.contains("download") || trimmed.contains("下载") {
        "download"
    } else if lower.contains("hash")
        || lower.contains("verif")
        || trimmed.contains("哈希")
        || trimmed.contains("校验")
    {
        "verify"
    } else if lower.contains("install") || trimmed.contains("安装") || trimmed.contains("卸载") {
        "install"
    } else {
        "run"
    };
    InstallLine {
        stage,
        progress,
        replace_last: bar,
    }
}

pub fn validate_package_id(id: &str) -> Result<(), String> {
    let ok = !id.is_empty()
        && id.len() <= 200
        && !id.contains('…')
        && !id.contains("...")
        && id.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '+'));
    if ok {
        Ok(())
    } else {
        Err(format!("winget 包标识无效：{id}"))
    }
}

pub fn validate_source_name(source: &str) -> Result<(), String> {
    let ok = !source.is_empty()
        && source.len() <= 64
        && source.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && source
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    if ok {
        Ok(())
    } else {
        Err(format!("winget 源名称无效：{source}"))
    }
}

pub fn list_args() -> Vec<String> {
    vec![
        "list".into(),
        "--accept-source-agreements".into(),
        "--disable-interactivity".into(),
    ]
}

pub fn search_args(query: &str, count: usize) -> Vec<String> {
    let count = count.clamp(1, 100);
    vec![
        "search".into(),
        "--query".into(),
        query.to_string(),
        "--count".into(),
        count.to_string(),
        "--accept-source-agreements".into(),
        "--disable-interactivity".into(),
    ]
}

/// Appends winget's per-execution `--proxy` when OpenBox has an in-app proxy.
/// An empty value adds nothing, including `--no-proxy`, so a disabled OpenBox
/// proxy does not override the Windows system proxy and does not write it.
pub fn append_in_app_proxy_args(mut args: Vec<String>, proxy_url: Option<&str>) -> Vec<String> {
    if let Some(url) = proxy_url.map(str::trim).filter(|value| !value.is_empty()) {
        args.push("--proxy".into());
        args.push(url.to_string());
    }
    args
}

pub fn package_args(verb: &str, id: &str, source: Option<&str>) -> Result<Vec<String>, String> {
    validate_package_id(id)?;
    let mut args = vec![
        verb.to_string(),
        "--id".into(),
        id.to_string(),
        "--exact".into(),
        "--accept-package-agreements".into(),
        "--accept-source-agreements".into(),
        "--disable-interactivity".into(),
    ];
    if let Some(source) = source.map(str::trim).filter(|s| !s.is_empty()) {
        validate_source_name(source)?;
        args.push("--source".into());
        args.push(source.to_string());
    }
    Ok(args)
}

pub fn summary_line(output: &str) -> String {
    let lines: Vec<String> = normalize_output_lines(output)
        .into_iter()
        .filter(|line| !is_separator(line) && parse_percent(line).is_none())
        .collect();
    lines
        .last()
        .cloned()
        .unwrap_or_else(|| "winget 没有返回可显示的结果".to_string())
}

pub fn parse_exit_code_marker(output: &str) -> Option<i32> {
    for line in normalize_output_lines(output).into_iter().rev() {
        if let Some(rest) = line.strip_prefix("EXITCODE=") {
            if let Ok(code) = rest.trim().parse::<i32>() {
                return Some(code);
            }
        }
    }
    None
}

pub fn parse_source_list(output: &str) -> Result<Vec<WingetSourceRow>, String> {
    if output_has_source_failure(output) {
        return Err(summary_line(output));
    }
    let mut rows = Vec::new();
    let mut header: Option<Vec<&'static str>> = None;
    for line in normalize_output_lines(output) {
        if is_separator(&line) {
            continue;
        }
        if let Some(keys) = table_header(&line) {
            if keys.contains(&"argument") && !keys.contains(&"version") {
                header = Some(keys);
            }
            continue;
        }
        let Some(ref keys) = header else { continue };
        let cells = split_on_multi_space(&line);
        if cells.is_empty() {
            continue;
        }
        let name = field(keys, &cells, "name");
        let id = field(keys, &cells, "id");
        let argument = field(keys, &cells, "argument");
        if name.is_empty() || id.is_empty() {
            continue;
        }
        rows.push(WingetSourceRow { name, id, argument });
    }
    Ok(rows)
}

pub fn parse_search_output(output: &str) -> Result<Vec<WingetSearchHit>, String> {
    if output_has_source_failure(output) {
        return Err(summary_line(output));
    }
    let mut hits = Vec::new();
    let mut header: Option<Vec<&'static str>> = None;
    for line in normalize_output_lines(output) {
        if is_separator(&line) {
            continue;
        }
        if let Some(keys) = table_header(&line) {
            if keys.contains(&"version") {
                header = Some(keys);
            }
            continue;
        }
        let Some(ref keys) = header else { continue };
        let cells = split_on_multi_space(&line);
        let id = field(keys, &cells, "id");
        if id.is_empty() || is_separator(&id) {
            continue;
        }
        let name = field(keys, &cells, "name");
        let version = field(keys, &cells, "version");
        let source = field(keys, &cells, "source");
        let truncated = is_truncated(&id) || is_truncated(&name);
        hits.push(WingetSearchHit {
            name: if name.is_empty() { id.clone() } else { name },
            id,
            version,
            source,
            truncated,
        });
    }
    if hits.is_empty() && header.is_none() && !output_means_not_found(output) && !output.trim().is_empty()
    {
        let lower = output.to_lowercase();
        if lower.contains("error") || lower.contains("failed") || output.contains("失败") || output.contains("错误")
        {
            return Err(summary_line(output));
        }
    }
    Ok(hits)
}

pub fn parse_list_output(output: &str) -> Result<Vec<WingetInstalledPackage>, String> {
    if output_has_source_failure(output) {
        return Err(summary_line(output));
    }
    let mut rows = Vec::new();
    let mut header: Option<Vec<&'static str>> = None;
    for line in normalize_output_lines(output) {
        if is_separator(&line) {
            continue;
        }
        if let Some(keys) = table_header(&line) {
            if keys.contains(&"id") {
                header = Some(keys);
            }
            continue;
        }
        let Some(ref keys) = header else { continue };
        if let Some(package) = package_from_list_row(keys, &split_on_multi_space(&line)) {
            rows.push(package);
        }
    }
    if rows.is_empty() && header.is_none() && !output_means_not_found(output) && !output.trim().is_empty()
    {
        let lower = output.to_lowercase();
        if lower.contains("error") || lower.contains("failed") || output.contains("失败") || output.contains("错误")
        {
            return Err(summary_line(output));
        }
    }
    Ok(rows)
}

fn package_from_list_row(header: &[&str], cells: &[String]) -> Option<WingetInstalledPackage> {
    if cells.len() < 2 {
        return None;
    }
    let aligned = if cells.len() == header.len() {
        cells.to_vec()
    } else if header.contains(&"available")
        && cells.len() + 1 == header.len()
        && cells.last().is_some_and(|cell| is_source_name(cell))
    {
        let mut expanded = cells.to_vec();
        let available_at = header.iter().position(|key| *key == "available")?;
        if available_at <= expanded.len() {
            expanded.insert(available_at, String::new());
        }
        expanded
    } else {
        let mut expanded = cells.to_vec();
        if expanded.last().is_some_and(|cell| is_source_name(cell)) && expanded.len() < header.len() {
            let source = expanded.pop().unwrap_or_default();
            while expanded.len() + 1 < header.len() {
                expanded.push(String::new());
            }
            expanded.push(source);
        } else {
            while expanded.len() < header.len() {
                expanded.push(String::new());
            }
        }
        expanded
    };
    if aligned.len() < header.len() {
        return None;
    }
    let id = field(header, &aligned, "id");
    if id.is_empty() || is_separator(&id) {
        return None;
    }
    let name = field(header, &aligned, "name");
    let manageable = validate_package_id(&id).is_ok();
    Some(WingetInstalledPackage {
        name: if name.is_empty() { id.clone() } else { name },
        id,
        version: field(header, &aligned, "version"),
        available: field(header, &aligned, "available"),
        source: field(header, &aligned, "source"),
        manageable,
    })
}

fn is_source_name(value: &str) -> bool {
    let value = value.trim();
    !value.is_empty()
        && value.len() <= 64
        && !value.chars().any(|c| c.is_ascii_digit())
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn is_separator(line: &str) -> bool {
    let trimmed = line.trim();
    trimmed.len() >= 8
        && trimmed
            .chars()
            .all(|c| c == '-' || c == '─' || c == '—' || c.is_whitespace())
}

fn is_truncated(value: &str) -> bool {
    value.contains('…') || value.ends_with("...")
}

fn canonical_header(token: &str) -> Option<&'static str> {
    match token {
        "Name" | "名称" => Some("name"),
        "Id" | "ID" | "标识" => Some("id"),
        "Version" | "版本" => Some("version"),
        "Source" | "源" => Some("source"),
        "Available" | "可用" => Some("available"),
        "Argument" | "Arg" | "参数" => Some("argument"),
        "Match" | "匹配" | "Tag" | "标记" => Some("match"),
        _ => None,
    }
}

fn table_header(line: &str) -> Option<Vec<&'static str>> {
    let cells = split_on_multi_space(line);
    if cells.len() < 2 {
        return None;
    }
    let mut keys = Vec::with_capacity(cells.len());
    for cell in &cells {
        keys.push(canonical_header(cell.trim())?);
    }
    if keys.contains(&"name") && keys.contains(&"id") {
        Some(keys)
    } else {
        None
    }
}

fn field(header: &[&str], cells: &[String], key: &str) -> String {
    header
        .iter()
        .position(|item| *item == key)
        .and_then(|idx| cells.get(idx))
        .map(|value| value.trim().to_string())
        .unwrap_or_default()
}

fn split_on_multi_space(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut space_run = 0;
    for ch in line.chars() {
        if ch == ' ' {
            space_run += 1;
            if space_run == 1 {
                current.push(' ');
            }
            continue;
        }
        if space_run >= 2 {
            let trimmed = current.trim();
            if !trimmed.is_empty() {
                out.push(trimmed.to_string());
            }
            current.clear();
        }
        space_run = 0;
        current.push(ch);
    }
    let trimmed = current.trim();
    if !trimmed.is_empty() {
        out.push(trimmed.to_string());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const ENGLISH_SEARCH: &str = "\
Name                             Id                             Version   Source\n\
--------------------------------------------------------------------------------\n\
Visual Studio Code               Microsoft.VisualStudioCode     1.96.2    winget\n\
VSCodium                         XP9KHM4BK9FZ7Q                 1.96.2    msstore\n";

    const CHINESE_SEARCH: &str = "\
名称                             ID                             版本      源\n\
--------------------------------------------------------------------------------\n\
Visual Studio Code               Microsoft.VisualStudioCode     1.96.2    winget\n";

    #[test]
    fn parses_english_and_chinese_search_tables() {
        let english = parse_search_output(ENGLISH_SEARCH).unwrap();
        assert_eq!(english.len(), 2);
        assert_eq!(english[0].id, "Microsoft.VisualStudioCode");
        assert_eq!(english[0].name, "Visual Studio Code");
        assert_eq!(english[0].version, "1.96.2");
        assert_eq!(english[0].source, "winget");
        assert!(!english[0].truncated);
        assert_eq!(english[1].source, "msstore");

        let chinese = parse_search_output(CHINESE_SEARCH).unwrap();
        assert_eq!(chinese[0].id, "Microsoft.VisualStudioCode");
        assert_eq!(chinese[0].source, "winget");
    }

    #[test]
    fn empty_search_is_not_an_error() {
        let english = parse_search_output("No package found matching input criteria.\n").unwrap();
        assert!(english.is_empty());
        let chinese = parse_search_output("找不到与输入条件匹配的程序包。\n").unwrap();
        assert!(chinese.is_empty());
    }

    #[test]
    fn source_open_failure_is_an_error() {
        let err = parse_search_output(
            "Failed when opening source(s); try the 'source reset' command if the problem persists.\n",
        )
        .unwrap_err();
        assert!(err.contains("Failed when opening source"));
    }

    #[test]
    fn parses_source_list_and_strips_ansi() {
        let output = "\u{1b}[32mName   Id                                      Argument\u{1b}[0m\n\
-------------------------------------------------------------------\n\
msstore  Microsoft.Winget.Source_8wekyb3d8bbwe   https://storeedgefd.dsx.mp.microsoft.com/v9.0\n\
winget   Microsoft.Winget.Source_8wekyb3d8bbwe   https://cdn.winget.microsoft.com/cache\n";
        let rows = parse_source_list(output).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1].name, "winget");
        assert!(rows[1].argument.contains("cdn.winget.microsoft.com"));
    }

    #[test]
    fn parses_version_banner() {
        assert_eq!(parse_winget_version("v1.10.340\n").as_deref(), Some("1.10.340"));
        assert_eq!(
            parse_winget_version("Windows Package Manager v1.7.10861\n").as_deref(),
            Some("1.7.10861")
        );
    }

    #[test]
    fn classifies_progress_and_splits_carriage_returns() {
        let lines = normalize_output_lines("Downloading https://example.test\r  ████  40%\r  ████  80%\n");
        assert!(lines.iter().any(|line| line.contains("Downloading")));
        assert_eq!(classify_install_line(&lines[0]).stage, "download");
        let classified = classify_install_line(lines.iter().find(|line| line.contains('%')).unwrap());
        assert_eq!(classified.progress, Some(40));
        assert!(classified.replace_last);
    }

    #[test]
    fn package_args_call_winget_directly_and_reject_bad_ids() {
        let args = package_args("install", "Git.Git", Some("winget")).unwrap();
        let joined = args.join(" ");
        assert!(joined.contains("install --id Git.Git --exact"));
        assert!(joined.contains("--accept-package-agreements"));
        assert!(joined.contains("--accept-source-agreements"));
        assert!(joined.contains("--disable-interactivity"));
        assert!(joined.contains("--source winget"));
        let lower = joined.to_lowercase();
        assert!(!lower.contains("scoop"));
        assert!(!lower.contains("choco"));
        assert!(validate_package_id("Git.Git…").is_err());
        assert!(package_args("install", "Git Git", None).is_err());
    }

    #[test]
    fn in_app_proxy_flag_is_per_execution_and_absent_when_direct() {
        let base = package_args("install", "Git.Git", None).unwrap();
        let direct = append_in_app_proxy_args(base.clone(), None);
        assert!(!direct.iter().any(|arg| arg == "--proxy" || arg == "--no-proxy"));

        let proxied = append_in_app_proxy_args(base, Some("http://192.168.1.8:7890"));
        assert_eq!(
            proxied[proxied.len() - 2..],
            ["--proxy".to_string(), "http://192.168.1.8:7890".to_string()]
        );
        assert!(!proxied.iter().any(|arg| arg == "--no-proxy"));
    }

    #[test]
    fn detects_elevation_already_installed_and_exit_marker() {
        assert!(output_needs_elevation("Access is denied. 0x80070005", 1));
        assert!(output_needs_elevation("安装程序需要管理员权限", 0));
        assert!(output_means_already_present(
            "Found an existing package already installed."
        ));
        assert!(output_means_uac_cancelled("The operation was canceled by the user.", 1223));
        assert_eq!(parse_exit_code_marker("hello\nEXITCODE=5\n"), Some(5));
    }

    const ENGLISH_LIST: &str = "\
Name                    Id                          Version    Available  Source\n\
-------------------------------------------------------------------------------\n\
Visual Studio Code      Microsoft.VisualStudioCode  1.96.2     1.97.0     winget\n\
7-Zip                   7zip.7zip                   24.08                 winget\n\
Old Installer           ARP\\Machine\\X64\\OldApp    1.0.0\n\
Store App               XP9KHM4BK9FZ7Q              1.2.3                 msstore\n";

    #[test]
    fn parses_installed_list_and_marks_manageable_ids() {
        let rows = parse_list_output(ENGLISH_LIST).unwrap();
        assert_eq!(rows.len(), 4);
        assert_eq!(rows[0].id, "Microsoft.VisualStudioCode");
        assert_eq!(rows[0].available, "1.97.0");
        assert_eq!(rows[0].source, "winget");
        assert!(rows[0].manageable);
        assert_eq!(rows[1].id, "7zip.7zip");
        assert_eq!(rows[1].available, "");
        assert_eq!(rows[1].source, "winget");
        assert!(rows[1].manageable);
        assert!(!rows[2].manageable);
        assert_eq!(rows[3].source, "msstore");
        assert!(rows[3].manageable);

        let chinese = "\
名称                    ID                          版本       可用       源\n\
-------------------------------------------------------------------------------\n\
Visual Studio Code      Microsoft.VisualStudioCode  1.96.2     1.97.0     winget\n";
        let zh = parse_list_output(chinese).unwrap();
        assert_eq!(zh[0].id, "Microsoft.VisualStudioCode");
        assert_eq!(zh[0].available, "1.97.0");
        assert!(parse_list_output("No installed package found matching input criteria.\n")
            .unwrap()
            .is_empty());
        let args = list_args().join(" ");
        assert!(args.starts_with("list "));
        assert!(!args.to_lowercase().contains("scoop"));
        assert!(!args.to_lowercase().contains("choco"));
    }

    #[test]
    fn starter_winget_map_only_uses_real_starter_ids_and_valid_package_ids() {
        let map: serde_json::Value =
            serde_json::from_str(include_str!("../../../catalog/winget-starter.json")).unwrap();
        let featured: serde_json::Value =
            serde_json::from_str(include_str!("../../../catalog/featured.json")).unwrap();
        let starter_ids: std::collections::HashSet<&str> = featured["starter_pack"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|group| group["apps"].as_array().unwrap())
            .map(|id| id.as_str().unwrap())
            .collect();
        let mut mapped = std::collections::HashSet::new();
        for app in map["apps"].as_array().unwrap() {
            let featured_id = app["featured_id"].as_str().unwrap();
            let winget_id = app["winget_id"].as_str().unwrap();
            assert!(
                starter_ids.contains(featured_id),
                "{featured_id} is not in the Mac starter pack"
            );
            validate_package_id(winget_id).unwrap();
            assert_eq!(app["winget_source"].as_str(), Some("winget"));
            assert!(mapped.insert(featured_id), "duplicate mapping {featured_id}");
        }
        let omitted: Vec<&str> = map["omitted"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| entry["featured_id"].as_str().unwrap())
            .collect();
        assert_eq!(omitted, vec!["featured-openidea"]);

        let apps = featured["apps"].as_array().unwrap();
        let by_id = |id: &str| {
            let matches: Vec<_> = apps.iter().filter(|app| app["id"] == id).collect();
            assert_eq!(matches.len(), 1, "{id} should appear once");
            matches[0]
        };
        let openbot = by_id("featured-openbot");
        assert_eq!(openbot["region"], "global");
        assert_eq!(openbot["kind"], "github");
        assert_eq!(openbot["github_repo"], "nightly-labs/openbot");
        assert!(openbot["brew_casks"].as_array().unwrap().is_empty());
        let orca = by_id("featured-orca");
        assert_eq!(orca["region"], "global");
        assert_eq!(orca["brew_casks"][0], "stablyai/orca/orca");
        let muse = by_id("featured-muse");
        assert_eq!(muse["region"], "global");
        assert_eq!(muse["kind"], "direct");
        assert!(muse["brew_casks"].as_array().unwrap().is_empty());
        assert!(muse["website"].as_str().unwrap().contains("muse"));
        let grok_bot = by_id("featured-grok-bot");
        assert_eq!(grok_bot["region"], "global");
        assert_eq!(grok_bot["brew_casks"][0], "grok-bot");
        let gh = by_id("featured-gh");
        assert_eq!(gh["region"], "global");
        assert_eq!(gh["kind"], "formula");
        assert_eq!(gh["brew_formula"], "gh");
        assert!(starter_ids.contains("featured-gh"));
        for id in &starter_ids {
            assert!(
                mapped.contains(id) || omitted.contains(id),
                "starter app {id} was neither mapped nor omitted"
            );
        }
    }
}
