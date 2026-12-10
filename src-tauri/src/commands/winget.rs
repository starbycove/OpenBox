//! Windows 安装引擎：只调用本机的 winget（Microsoft App Installer）。
//!
//! 没有 winget 时引导用户安装 App Installer。不捆绑 Scoop 或 Chocolatey。
//! 普通安装先不提权；winget 报告需要管理员时，再弹出 Windows UAC。

use super::winget_parse::{
    append_in_app_proxy_args, classify_install_line, normalize_output_lines, output_has_source_failure,
    output_means_already_present, output_means_not_found, output_means_uac_cancelled, output_needs_elevation,
    package_args, parse_exit_code_marker, list_args, parse_list_output, parse_search_output, parse_source_list,
    parse_winget_version, search_args, summary_line, APP_INSTALLER_STORE_URI, APP_INSTALLER_WEB_URL,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

use std::os::windows::process::CommandExt;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::Command;

const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Clone)]
struct TaskControl {
    cancelled: Arc<AtomicBool>,
    child_pid: Arc<Mutex<Option<u32>>>,
}

impl TaskControl {
    fn new() -> Self {
        Self {
            cancelled: Arc::new(AtomicBool::new(false)),
            child_pid: Arc::new(Mutex::new(None)),
        }
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    fn set_pid(&self, pid: Option<u32>) {
        let mut guard = self.child_pid.lock().unwrap_or_else(|err| err.into_inner());
        *guard = pid;
    }

    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        let pid = {
            let mut guard = self.child_pid.lock().unwrap_or_else(|err| err.into_inner());
            guard.take()
        };
        if let Some(pid) = pid {
            kill_process_tree(pid);
        }
    }
}

struct TaskGuard {
    task_id: String,
    ctrl: TaskControl,
}

impl TaskGuard {
    fn register(task_id: &str) -> Self {
        let ctrl = TaskControl::new();
        active_tasks()
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .insert(task_id.to_string(), ctrl.clone());
        Self {
            task_id: task_id.to_string(),
            ctrl,
        }
    }
}

impl Drop for TaskGuard {
    fn drop(&mut self) {
        active_tasks()
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .remove(&self.task_id);
    }
}

static ACTIVE_TASKS: OnceLock<Mutex<HashMap<String, TaskControl>>> = OnceLock::new();

fn active_tasks() -> &'static Mutex<HashMap<String, TaskControl>> {
    ACTIVE_TASKS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Debug, Clone, Serialize)]
struct InstallProgressEvent {
    task_id: String,
    app_id: String,
    stage: String,
    message: String,
    progress: Option<u8>,
    done: bool,
    success: bool,
    #[serde(default)]
    replace_last: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct WingetStatus {
    pub installed: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub sources_available: bool,
    pub sources: Vec<super::winget_parse::WingetSourceRow>,
    pub source_error: Option<String>,
    pub app_installer_store_url: String,
    pub guidance: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct WingetInstallItem {
    id: String,
    name: String,
    #[serde(default)]
    kind: String,
    #[serde(default)]
    winget_id: Option<String>,
    #[serde(default)]
    winget_source: Option<String>,
}

struct Captured {
    code: i32,
    text: String,
}

fn decode_bytes(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return decode_utf16_le(&bytes[2..]);
    }
    if bytes.len() >= 4 && bytes[1] == 0 && bytes[3] == 0 {
        return decode_utf16_le(bytes);
    }
    String::from_utf8_lossy(bytes).into_owned()
}

fn decode_utf16_le(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
        .collect();
    String::from_utf16_lossy(&units)
}

fn kill_process_tree(pid: u32) {
    if pid == 0 {
        return;
    }
    let _ = std::process::Command::new("taskkill")
        .args(["/F", "/T", "/PID", &pid.to_string()])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
}

fn find_winget_path() -> Option<PathBuf> {
    if let Ok(output) = std::process::Command::new("where.exe")
        .arg("winget")
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        if output.status.success() {
            let text = decode_bytes(&output.stdout);
            if let Some(line) = text.lines().map(str::trim).find(|line| !line.is_empty()) {
                return Some(PathBuf::from(line));
            }
        }
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let alias = PathBuf::from(local).join(r"Microsoft\WindowsApps\winget.exe");
        if alias.exists() {
            return Some(alias);
        }
    }
    None
}

fn missing_winget_status() -> WingetStatus {
    WingetStatus {
        installed: false,
        path: None,
        version: None,
        sources_available: false,
        sources: Vec::new(),
        source_error: None,
        app_installer_store_url: APP_INSTALLER_STORE_URI.to_string(),
        guidance: Some(
            "本机没有可用的 winget。请安装 Microsoft App Installer（里面包含 Windows 程序包管理器），装好后重新检测。OpenBox 只调用系统里的 winget，不会捆绑 Scoop 或 Chocolatey。".to_string(),
        ),
    }
}

fn in_app_download_args(args: Vec<String>) -> Vec<String> {
    append_in_app_proxy_args(args, crate::commands::proxy::active_proxy_url().as_deref())
}

fn proxy_process_preamble() -> String {
    if let Some(url) = crate::commands::proxy::active_proxy_url() {
        let quoted = shell_quote(&url);
        format!(
            "$env:http_proxy = {quoted}\r\n\
             $env:https_proxy = {quoted}\r\n\
             $env:HTTP_PROXY = {quoted}\r\n\
             $env:HTTPS_PROXY = {quoted}\r\n\
             $env:all_proxy = {quoted}\r\n\
             $env:ALL_PROXY = {quoted}\r\n"
        )
    } else {
        "$env:http_proxy = $null\r\n\
         $env:https_proxy = $null\r\n\
         $env:HTTP_PROXY = $null\r\n\
         $env:HTTPS_PROXY = $null\r\n\
         $env:all_proxy = $null\r\n\
         $env:ALL_PROXY = $null\r\n"
            .to_string()
    }
}

fn without_proxy_flag(args: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut skip_value = false;
    for arg in args {
        if skip_value {
            skip_value = false;
            continue;
        }
        if arg == "--proxy" {
            skip_value = true;
            continue;
        }
        out.push(arg.clone());
    }
    out
}

fn output_rejects_proxy_flag(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    let mentions_flag = lower.contains("--proxy") || text.contains("proxy");
    let unrecognized = lower.contains("unrecognized")
        || lower.contains("unexpected")
        || lower.contains("unknown option")
        || text.contains("无法识别")
        || text.contains("未知");
    mentions_flag && unrecognized
}

async fn run_capturing(winget: &Path, args: &[String], timeout: Duration) -> Result<Captured, String> {
    let mut command = Command::new(winget);
    command
        .args(args)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .env("NO_COLOR", "1");
    crate::commands::proxy::apply_proxy_env(&mut command);
    let child = command
        .spawn()
        .map_err(|err| format!("无法启动 winget：{err}"))?;
    match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(Ok(output)) => Ok(Captured {
            code: output.status.code().unwrap_or(-1),
            text: combine_output(&output.stdout, &output.stderr),
        }),
        Ok(Err(err)) => Err(format!("winget 执行失败：{err}")),
        Err(_) => Err(format!("winget 超过 {} 秒没有返回", timeout.as_secs())),
    }
}

fn combine_output(stdout: &[u8], stderr: &[u8]) -> String {
    let mut text = decode_bytes(stdout);
    let err = decode_bytes(stderr);
    if !err.trim().is_empty() {
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text.push_str(&err);
    }
    text
}

fn emit_progress(
    app: &AppHandle,
    task_id: &str,
    app_id: &str,
    stage: &str,
    message: impl Into<String>,
    progress: Option<u8>,
    done: bool,
    success: bool,
    replace_last: bool,
) {
    let _ = app.emit(
        "install-progress",
        InstallProgressEvent {
            task_id: task_id.to_string(),
            app_id: app_id.to_string(),
            stage: stage.to_string(),
            message: message.into(),
            progress,
            done,
            success,
            replace_last,
        },
    );
}

fn emit_output_line(app: &AppHandle, task_id: &str, app_id: &str, line: &str, last_was_bar: &mut bool) {
    if line.starts_with("EXITCODE=") {
        return;
    }
    let classified = classify_install_line(line);
    let replace = classified.replace_last && *last_was_bar;
    *last_was_bar = classified.replace_last;
    emit_progress(
        app,
        task_id,
        app_id,
        classified.stage,
        line.to_string(),
        classified.progress,
        false,
        false,
        replace,
    );
}

fn spawn_reader<R>(stream: Option<R>, tx: tokio::sync::mpsc::UnboundedSender<String>)
where
    R: AsyncRead + Unpin + Send + 'static,
{
    let Some(mut stream) = stream else {
        return;
    };
    tokio::spawn(async move {
        let mut pending = Vec::new();
        let mut buf = [0u8; 512];
        loop {
            let read = match stream.read(&mut buf).await {
                Ok(0) => {
                    flush_pending(&pending, &tx);
                    break;
                }
                Ok(n) => n,
                Err(_) => break,
            };
            pending.extend_from_slice(&buf[..read]);
            while let Some(pos) = pending.iter().position(|byte| *byte == b'\n' || *byte == b'\r') {
                let line: Vec<u8> = pending.drain(..=pos).collect();
                let line = &line[..line.len().saturating_sub(1)];
                send_line(line, &tx);
            }
        }
    });
}

fn flush_pending(pending: &[u8], tx: &tokio::sync::mpsc::UnboundedSender<String>) {
    if !pending.is_empty() {
        send_line(pending, tx);
    }
}

fn send_line(bytes: &[u8], tx: &tokio::sync::mpsc::UnboundedSender<String>) {
    let clean = normalize_output_lines(&decode_bytes(bytes));
    for line in clean {
        if tx.send(line).is_err() {
            break;
        }
    }
}

async fn run_streaming(
    winget: &Path,
    args: &[String],
    app: &AppHandle,
    task_id: &str,
    app_id: &str,
    ctrl: &TaskControl,
) -> Result<Captured, String> {
    let mut command = Command::new(winget);
    command
        .args(args)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .env("NO_COLOR", "1");
    crate::commands::proxy::apply_proxy_env(&mut command);
    let mut child = command
        .spawn()
        .map_err(|err| format!("无法启动 winget：{err}"))?;
    let pid = child.id().unwrap_or(0);
    if pid != 0 {
        ctrl.set_pid(Some(pid));
    }
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    spawn_reader(stdout, tx.clone());
    spawn_reader(stderr, tx);

    let mut combined = String::new();
    let mut last_was_bar = false;
    let mut exit_code = None;
    let mut readers_done = false;
    let wait_fut = child.wait();
    tokio::pin!(wait_fut);

    loop {
        if readers_done && exit_code.is_some() {
            break;
        }
        tokio::select! {
            biased;
            line = rx.recv(), if !readers_done => {
                match line {
                    Some(line) => {
                        if !combined.is_empty() {
                            combined.push('\n');
                        }
                        combined.push_str(&line);
                        emit_output_line(app, task_id, app_id, &line, &mut last_was_bar);
                    }
                    None => readers_done = true,
                }
            }
            status = &mut wait_fut, if exit_code.is_none() => {
                exit_code = Some(status.map_err(|err| format!("winget 执行失败：{err}"))?.code().unwrap_or(-1));
            }
            _ = tokio::time::sleep(Duration::from_millis(400)) => {
                if ctrl.is_cancelled() {
                    kill_process_tree(pid);
                    return Err("已手动终止".to_string());
                }
            }
        }
    }

    if ctrl.is_cancelled() {
        kill_process_tree(pid);
        return Err("已手动终止".to_string());
    }
    Ok(Captured {
        code: exit_code.unwrap_or(-1),
        text: combined,
    })
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn write_elevated_script(dir: &Path, winget: &Path, args: &[String], log_path: &Path) -> Result<PathBuf, String> {
    let script_path = dir.join("winget-task.ps1");
    let arg_list = args
        .iter()
        .map(|arg| shell_quote(arg))
        .collect::<Vec<_>>()
        .join(", ");
    let body = format!(
        "$ErrorActionPreference = 'Continue'\r\n\
         {proxy_env}\
         $winget = {winget}\r\n\
         $log = {log}\r\n\
         $argsList = @({arg_list})\r\n\
         & $winget @argsList *>&1 | Out-File -FilePath $log -Encoding utf8\r\n\
         \"EXITCODE=$LASTEXITCODE\" | Out-File -FilePath $log -Append -Encoding utf8\r\n",
        proxy_env = proxy_process_preamble(),
        winget = shell_quote(&winget.display().to_string()),
        log = shell_quote(&log_path.display().to_string()),
    );
    let mut file = fs::File::create(&script_path).map_err(|err| format!("无法写入提权脚本：{err}"))?;
    file.write_all(body.as_bytes())
        .map_err(|err| format!("无法写入提权脚本：{err}"))?;
    Ok(script_path)
}

async fn run_elevated(
    winget: &Path,
    args: &[String],
    app: &AppHandle,
    task_id: &str,
    app_id: &str,
    ctrl: &TaskControl,
) -> Result<Captured, String> {
    let dir = std::env::temp_dir().join(format!("openbox-winget-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&dir).map_err(|err| format!("无法创建临时目录：{err}"))?;
    let log_path = dir.join("winget.log");
    let script = write_elevated_script(&dir, winget, args, &log_path)?;
    let command = format!(
        "Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',{}) -Verb RunAs -Wait -WindowStyle Hidden",
        shell_quote(&script.display().to_string())
    );
    emit_progress(
        app,
        task_id,
        app_id,
        "uac",
        "需要管理员权限，正在交给 Windows UAC。请在系统提示里选择“是”。",
        Some(45),
        false,
        false,
        false,
    );

    let mut launcher = Command::new("powershell.exe");
    launcher
        .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", &command])
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW);
    let mut child = launcher
        .spawn()
        .map_err(|err| format!("无法请求管理员权限：{err}"))?;
    if let Some(pid) = child.id() {
        ctrl.set_pid(Some(pid));
    }

    let mut offset = 0usize;
    let mut last_was_bar = false;
    let mut streamed = String::new();
    let status = loop {
        if ctrl.is_cancelled() {
            if let Some(pid) = child.id() {
                kill_process_tree(pid);
            }
            let _ = fs::remove_dir_all(&dir);
            return Err("已手动终止".to_string());
        }
        stream_log_growth(&log_path, &mut offset, &mut streamed, app, task_id, app_id, &mut last_was_bar);
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => tokio::time::sleep(Duration::from_millis(300)).await,
            Err(err) => {
                let _ = fs::remove_dir_all(&dir);
                return Err(format!("等待 UAC 安装时失败：{err}"));
            }
        }
    };
    stream_log_growth(&log_path, &mut offset, &mut streamed, app, task_id, app_id, &mut last_was_bar);
    let mut launcher_text = String::new();
    if let Some(stdout) = child.stdout.take() {
        let mut buf = Vec::new();
        let mut stdout = stdout;
        let _ = stdout.read_to_end(&mut buf).await;
        launcher_text.push_str(&decode_bytes(&buf));
    }
    if let Some(stderr) = child.stderr.take() {
        let mut buf = Vec::new();
        let mut stderr = stderr;
        let _ = stderr.read_to_end(&mut buf).await;
        if !launcher_text.is_empty() {
            launcher_text.push('\n');
        }
        launcher_text.push_str(&decode_bytes(&buf));
    }
    let code = parse_exit_code_marker(&streamed).unwrap_or_else(|| status.code().unwrap_or(-1));
    let text = if streamed.trim().is_empty() {
        launcher_text
    } else if launcher_text.trim().is_empty() {
        streamed
    } else {
        format!("{streamed}\n{launcher_text}")
    };
    let _ = fs::remove_dir_all(&dir);
    Ok(Captured { code, text })
}

fn stream_log_growth(
    log_path: &Path,
    offset: &mut usize,
    streamed: &mut String,
    app: &AppHandle,
    task_id: &str,
    app_id: &str,
    last_was_bar: &mut bool,
) {
    let Ok(bytes) = fs::read(log_path) else {
        return;
    };
    if bytes.len() <= *offset {
        return;
    }
    let chunk = decode_bytes(&bytes[*offset..]);
    *offset = bytes.len();
    for line in normalize_output_lines(&chunk) {
        if !streamed.is_empty() {
            streamed.push('\n');
        }
        streamed.push_str(&line);
        emit_output_line(app, task_id, app_id, &line, last_was_bar);
    }
}

fn resolve_package(item: &WingetInstallItem) -> Result<(String, Option<String>), String> {
    let id = item
        .winget_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or_else(|| {
            if item.kind == "winget" {
                let trimmed = item.id.trim();
                if trimmed.is_empty() { None } else { Some(trimmed.to_string()) }
            } else {
                None
            }
        })
        .ok_or_else(|| "这个软件没有 winget 包标识，当前只能通过 winget 安装".to_string())?;
    let source = item
        .winget_source
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    Ok((id, source))
}

fn finish_success(app: &AppHandle, task_id: &str, app_id: &str, message: &str) {
    emit_progress(app, task_id, app_id, "done", message.to_string(), Some(100), true, true, false);
}

fn finish_error(app: &AppHandle, task_id: &str, app_id: &str, message: &str) -> String {
    emit_progress(app, task_id, app_id, "error", message.to_string(), None, true, false, false);
    message.to_string()
}

async fn run_package_verb(
    app: AppHandle,
    task_id: String,
    item: WingetInstallItem,
    verb: &str,
) -> Result<(), String> {
    let guard = TaskGuard::register(&task_id);
    let ctrl = &guard.ctrl;
    let (package_id, source) = resolve_package(&item)?;
    let mut args = package_args(verb, &package_id, source.as_deref())?;
    if verb != "uninstall" {
        args = in_app_download_args(args);
    }
    let winget = find_winget_path().ok_or_else(|| {
        finish_error(
            &app,
            &task_id,
            &item.id,
            "没有找到 winget。请先到本机环境安装 App Installer。",
        )
    })?;

    if verb != "uninstall" {
        let channel = format!(
            "应用内下载通道：{}。只作用于这一次 winget，不修改 Windows 系统代理。",
            crate::commands::proxy::describe_active_proxy()
        );
        emit_progress(&app, &task_id, &item.id, "start", channel, Some(6), false, false, false);
    }
    let rendered = format!("$ winget {}", args.join(" "));
    emit_progress(&app, &task_id, &item.id, "start", rendered, Some(8), false, false, false);

    let mut captured = run_streaming(&winget, &args, &app, &task_id, &item.id, ctrl).await?;
    if verb != "uninstall" && output_rejects_proxy_flag(&captured.text) {
        let fallback = without_proxy_flag(&args);
        emit_progress(
            &app,
            &task_id,
            &item.id,
            "start",
            "当前 winget 不认识 --proxy，这次改为直连下载。没有修改 Windows 系统代理。",
            Some(8),
            false,
            false,
            false,
        );
        captured = run_streaming(&winget, &fallback, &app, &task_id, &item.id, ctrl).await?;
        args = fallback;
    }
    if ctrl.is_cancelled() {
        return Err(finish_error(&app, &task_id, &item.id, "已手动终止"));
    }

    let success_without_elevation = captured.code == 0
        || (verb != "uninstall" && output_means_already_present(&captured.text));
    if success_without_elevation && !output_needs_elevation(&captured.text, captured.code) {
        let message = if captured.code == 0 {
            format!("{verb} 完成：{}", item.name)
        } else {
            format!("{} 已是最新安装状态", item.name)
        };
        finish_success(&app, &task_id, &item.id, &message);
        return Ok(());
    }

    if output_needs_elevation(&captured.text, captured.code) {
        let elevated = run_elevated(&winget, &args, &app, &task_id, &item.id, ctrl).await?;
        if output_means_uac_cancelled(&elevated.text, elevated.code) {
            return Err(finish_error(&app, &task_id, &item.id, "已取消管理员权限请求"));
        }
        let elevated_ok = elevated.code == 0
            || (verb != "uninstall" && output_means_already_present(&elevated.text));
        if elevated_ok {
            finish_success(&app, &task_id, &item.id, &format!("{verb} 完成：{}", item.name));
            return Ok(());
        }
        let message = failure_text(&elevated.text, elevated.code);
        return Err(finish_error(&app, &task_id, &item.id, &message));
    }

    let message = failure_text(&captured.text, captured.code);
    Err(finish_error(&app, &task_id, &item.id, &message))
}

fn failure_text(output: &str, code: i32) -> String {
    let line = summary_line(output);
    if line.contains("没有返回可显示的结果") {
        format!("winget 失败，退出码 {code}")
    } else {
        format!("{line}（退出码 {code}）")
    }
}

fn try_open_url(url: &str) -> bool {
    std::process::Command::new("cmd")
        .args(["/C", "start", "", url])
        .creation_flags(CREATE_NO_WINDOW)
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

#[tauri::command]
pub async fn cancel_install_task(task_id: String) -> Result<(), String> {
    if let Some(ctrl) = active_tasks()
        .lock()
        .unwrap_or_else(|err| err.into_inner())
        .get(&task_id)
        .cloned()
    {
        ctrl.cancel();
    }
    Ok(())
}

#[tauri::command]
pub async fn get_winget_status() -> Result<WingetStatus, String> {
    let Some(path) = find_winget_path() else {
        return Ok(missing_winget_status());
    };
    let version_out = run_capturing(&path, &["--version".to_string()], Duration::from_secs(20)).await;
    let version = match version_out {
        Ok(captured) => parse_winget_version(&captured.text),
        Err(_) => None,
    };
    if version.is_none() {
        let mut status = missing_winget_status();
        status.path = Some(path.display().to_string());
        status.guidance = Some(
            "找到了 winget 的入口，但无法读取版本。请确认 Microsoft App Installer 已安装完成，然后重新检测。".to_string(),
        );
        return Ok(status);
    }

    let source_out = run_capturing(
        &path,
        &in_app_download_args(vec![
            "source".into(),
            "list".into(),
            "--accept-source-agreements".into(),
            "--disable-interactivity".into(),
        ]),
        Duration::from_secs(40),
    )
    .await;
    let (sources, source_error) = match source_out {
        Ok(captured) => match parse_source_list(&captured.text) {
            Ok(rows) => {
                if rows.is_empty() {
                    (rows, Some("winget 没有列出可用的软件源".to_string()))
                } else {
                    (rows, None)
                }
            }
            Err(err) => (Vec::new(), Some(err)),
        },
        Err(err) => (Vec::new(), Some(err)),
    };

    let mut sources_available = source_error.is_none() && !sources.is_empty();
    let mut probe_error = None;
    if sources_available {
        let source_name = sources
            .iter()
            .find(|row| row.name.eq_ignore_ascii_case("winget"))
            .map(|row| row.name.clone())
            .or_else(|| sources.first().map(|row| row.name.clone()));
        if let Some(source_name) = source_name {
            let mut args = search_args("winget", 1);
            args.push("--source".into());
            args.push(source_name);
            let args = in_app_download_args(args);
            match run_capturing(&path, &args, Duration::from_secs(40)).await {
                Ok(captured) => {
                    let opened = !output_has_source_failure(&captured.text)
                        && (captured.code == 0
                            || output_means_not_found(&captured.text)
                            || parse_search_output(&captured.text).map(|hits| !hits.is_empty()).unwrap_or(false));
                    if !opened {
                        sources_available = false;
                        probe_error = Some(summary_line(&captured.text));
                    }
                }
                Err(err) => {
                    sources_available = false;
                    probe_error = Some(err);
                }
            }
        }
    }

    Ok(WingetStatus {
        installed: true,
        path: Some(path.display().to_string()),
        version,
        sources_available,
        sources,
        source_error: probe_error.or(source_error),
        app_installer_store_url: APP_INSTALLER_STORE_URI.to_string(),
        guidance: None,
    })
}

#[tauri::command]
pub async fn open_app_installer() -> Result<(), String> {
    if try_open_url(APP_INSTALLER_STORE_URI) || try_open_url(APP_INSTALLER_WEB_URL) {
        return Ok(());
    }
    Err("无法打开 App Installer 的安装页面".to_string())
}

#[tauri::command]
pub async fn list_installed_winget() -> Result<Vec<super::winget_parse::WingetInstalledPackage>, String> {
    let winget = find_winget_path().ok_or_else(|| "没有找到 winget。请先安装 App Installer。".to_string())?;
    let captured = run_capturing(&winget, &list_args(), Duration::from_secs(90)).await?;
    if output_has_source_failure(&captured.text) {
        return Err(summary_line(&captured.text));
    }
    let rows = parse_list_output(&captured.text)?;
    if rows.is_empty() && captured.code != 0 && !output_means_not_found(&captured.text) {
        return Err(failure_text(&captured.text, captured.code));
    }
    Ok(rows)
}

#[tauri::command]
pub async fn search_winget_catalog(
    query: String,
    limit: Option<usize>,
) -> Result<Vec<super::winget_parse::WingetSearchHit>, String> {
    let query = query.trim();
    if query.is_empty() {
        return Err("请输入要搜索的软件名或包标识".to_string());
    }
    let winget = find_winget_path().ok_or_else(|| "没有找到 winget。请先安装 App Installer。".to_string())?;
    let count = limit.unwrap_or(40).clamp(1, 100);
    let captured = run_capturing(
        &winget,
        &in_app_download_args(search_args(query, count)),
        Duration::from_secs(45),
    )
    .await?;
    if output_has_source_failure(&captured.text) {
        return Err(summary_line(&captured.text));
    }
    let hits = parse_search_output(&captured.text)?;
    if hits.is_empty() && captured.code != 0 && !output_means_not_found(&captured.text) {
        return Err(failure_text(&captured.text, captured.code));
    }
    Ok(hits.into_iter().take(count).collect())
}

#[tauri::command]
pub async fn install_app(
    app: AppHandle,
    task_id: String,
    item: WingetInstallItem,
    mirror_preset: String,
) -> Result<(), String> {
    let _ = mirror_preset;
    run_package_verb(app, task_id, item, "install").await
}

#[tauri::command]
pub async fn upgrade_app(
    app: AppHandle,
    task_id: String,
    item: WingetInstallItem,
    mirror_preset: String,
) -> Result<(), String> {
    let _ = mirror_preset;
    run_package_verb(app, task_id, item, "upgrade").await
}

#[tauri::command]
pub async fn uninstall_app(app: AppHandle, task_id: String, item: WingetInstallItem) -> Result<(), String> {
    run_package_verb(app, task_id, item, "uninstall").await
}
