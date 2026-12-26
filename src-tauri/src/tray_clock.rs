use crate::commands::env::home_dir;
use chrono::{DateTime, Datelike, FixedOffset, Timelike, Utc, Weekday};
use serde::{Deserialize, Deserializer, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::Duration;
use tauri::Emitter;
use uuid::Uuid;

pub const TRAY_ICON_ID: &str = "openbox-tray";
pub const MENU_TOGGLE_BEIJING_CLOCK_ID: &str = "toggle-beijing-clock";
pub const MENU_TOGGLE_BEIJING_CLOCK_LABEL: &str = "菜单栏显示北京时间";
pub const EVENT_TRAY_CLOCK_SETTINGS_CHANGED: &str = "tray-clock-settings-changed";
pub const TOOLTIP_DISABLED: &str = "OpenBox";
pub const BEIJING_UTC_OFFSET_SECS: i32 = 8 * 3600;

pub const DEFAULT_CUSTOM_FORMAT: &str = "HH:mm";
pub const MAX_CUSTOM_FORMAT_CHARS: usize = 40;
pub const MAX_RENDERED_TITLE_CHARS: usize = 48;

const MAX_REFRESH_SLEEP_MS: u64 = 5_000;
const MINUTE_BOUNDARY_SLACK_MS: u64 = 50;
const SECOND_BOUNDARY_SLACK_MS: u64 = 25;

const FORMAT_TOKENS: [&str; 15] = [
    "YYYY", "EEEE", "EEE", "MM", "DD", "HH", "hh", "mm", "ss", "M", "D", "H", "h", "A", "a",
];

/// Supported menu bar Beijing clock display format presets.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum TrayClockFormatPreset {
    #[default]
    Hm,
    Hms,
    MdHm,
    WeekdayHm,
    MdWeekdayHm,
    PrefixHm,
    H12Hm,
    Custom,
}

fn deserialize_format_preset<'de, D>(deserializer: D) -> Result<TrayClockFormatPreset, D::Error>
where
    D: Deserializer<'de>,
{
    let opt = Option::<String>::deserialize(deserializer)?;
    Ok(match opt.as_deref() {
        Some("hm") => TrayClockFormatPreset::Hm,
        Some("hms") => TrayClockFormatPreset::Hms,
        Some("md_hm") => TrayClockFormatPreset::MdHm,
        Some("weekday_hm") => TrayClockFormatPreset::WeekdayHm,
        Some("md_weekday_hm") => TrayClockFormatPreset::MdWeekdayHm,
        Some("prefix_hm") => TrayClockFormatPreset::PrefixHm,
        Some("h12_hm") => TrayClockFormatPreset::H12Hm,
        Some("custom") => TrayClockFormatPreset::Custom,
        _ => TrayClockFormatPreset::Hm,
    })
}

/// Persistent tray clock preferences stored under Application Support.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TrayClockSettings {
    #[serde(default = "default_show_beijing_clock")]
    pub show_beijing_clock: bool,
    #[serde(default, deserialize_with = "deserialize_format_preset")]
    pub format_preset: TrayClockFormatPreset,
    #[serde(default = "default_custom_format")]
    pub custom_format: String,
    /// Shows the item in the middle of the menu bar instead of among the status icons.
    #[serde(default)]
    pub center_in_menu_bar: bool,
}

fn default_show_beijing_clock() -> bool {
    true
}

fn default_custom_format() -> String {
    DEFAULT_CUSTOM_FORMAT.to_string()
}

impl Default for TrayClockSettings {
    fn default() -> Self {
        Self {
            show_beijing_clock: true,
            format_preset: TrayClockFormatPreset::Hm,
            custom_format: default_custom_format(),
            center_in_menu_bar: false,
        }
    }
}

/// Strips control characters and enforces the 40-char template limit.
fn sanitize_template_str(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_control())
        .take(MAX_CUSTOM_FORMAT_CHARS)
        .collect()
}

/// Normalizes user-supplied tray clock settings before persistence or rendering.
pub fn sanitize_settings(mut settings: TrayClockSettings) -> TrayClockSettings {
    settings.custom_format = sanitize_template_str(&settings.custom_format);
    settings
}

/// Returns the fixed template string for a built-in preset, or `None` for custom mode.
pub fn preset_template(preset: TrayClockFormatPreset) -> Option<&'static str> {
    match preset {
        TrayClockFormatPreset::Hm => Some("HH:mm"),
        TrayClockFormatPreset::Hms => Some("HH:mm:ss"),
        TrayClockFormatPreset::MdHm => Some("MM/DD HH:mm"),
        TrayClockFormatPreset::WeekdayHm => Some("EEE HH:mm"),
        TrayClockFormatPreset::MdWeekdayHm => Some("MM/DD EEE HH:mm"),
        TrayClockFormatPreset::PrefixHm => Some("北京 HH:mm"),
        TrayClockFormatPreset::H12Hm => Some("A h:mm"),
        TrayClockFormatPreset::Custom => None,
    }
}

/// Resolves the active format template for the given settings, falling back to `HH:mm`.
pub fn effective_template(settings: &TrayClockSettings) -> String {
    if let Some(tpl) = preset_template(settings.format_preset) {
        return tpl.to_string();
    }
    let cleaned = sanitize_template_str(&settings.custom_format);
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        DEFAULT_CUSTOM_FORMAT.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Returns true if a template contains the `ss` seconds token.
pub fn template_has_seconds(template: &str) -> bool {
    let cleaned = sanitize_template_str(template);
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return false;
    }

    let mut idx = 0;
    while idx < trimmed.len() {
        let rest = &trimmed[idx..];
        if let Some(&token) = FORMAT_TOKENS.iter().find(|&&tok| rest.starts_with(tok)) {
            if token == "ss" {
                return true;
            }
            idx += token.len();
        } else if let Some(ch) = rest.chars().next() {
            idx += ch.len_utf8();
        } else {
            break;
        }
    }
    false
}

/// Returns true when the clock is visible and its active template displays seconds.
pub fn needs_second_ticks(settings: &TrayClockSettings) -> bool {
    settings.show_beijing_clock && template_has_seconds(&effective_template(settings))
}

/// Rendered state applied to the tray item.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayClockDisplay {
    pub enabled: bool,
    pub title: String,
    pub tooltip: String,
    pub centered: bool,
}

struct TrayClockState {
    settings: TrayClockSettings,
    stop: bool,
    generation: u64,
    last_applied: Option<TrayClockDisplay>,
}

struct TrayClockController {
    persist_lock: Mutex<()>,
    state: Mutex<TrayClockState>,
    cv: Condvar,
    worker: Mutex<Option<JoinHandle<()>>>,
    menu_toggle_item: Mutex<Option<tauri::menu::CheckMenuItem<tauri::Wry>>>,
}

impl TrayClockController {
    fn new(
        settings: TrayClockSettings,
        initial_display: TrayClockDisplay,
        menu_toggle_item: Option<tauri::menu::CheckMenuItem<tauri::Wry>>,
    ) -> Self {
        Self {
            persist_lock: Mutex::new(()),
            state: Mutex::new(TrayClockState {
                settings,
                stop: false,
                generation: 1,
                last_applied: Some(initial_display),
            }),
            cv: Condvar::new(),
            worker: Mutex::new(None),
            menu_toggle_item: Mutex::new(menu_toggle_item),
        }
    }
}

static TRAY_CLOCK_CONTROLLER: OnceLock<Arc<TrayClockController>> = OnceLock::new();

/// Fixed `UTC+8` (`+28800` seconds) offset for Beijing Time with no DST.
pub fn beijing_offset() -> FixedOffset {
    FixedOffset::east_opt(BEIJING_UTC_OFFSET_SECS).expect("UTC+8 fixed offset is valid")
}

fn chinese_weekday_short(weekday: Weekday) -> &'static str {
    match weekday {
        Weekday::Mon => "周一",
        Weekday::Tue => "周二",
        Weekday::Wed => "周三",
        Weekday::Thu => "周四",
        Weekday::Fri => "周五",
        Weekday::Sat => "周六",
        Weekday::Sun => "周日",
    }
}

fn chinese_weekday_long(weekday: Weekday) -> &'static str {
    match weekday {
        Weekday::Mon => "星期一",
        Weekday::Tue => "星期二",
        Weekday::Wed => "星期三",
        Weekday::Thu => "星期四",
        Weekday::Fri => "星期五",
        Weekday::Sat => "星期六",
        Weekday::Sun => "星期日",
    }
}

/// Formats a UTC instant in strict `UTC+8` Beijing time according to a template string.
pub fn format_beijing_template(template: &str, utc: DateTime<Utc>) -> String {
    let cleaned = sanitize_template_str(template);
    let trimmed = cleaned.trim();
    let effective = if trimmed.is_empty() {
        DEFAULT_CUSTOM_FORMAT
    } else {
        trimmed
    };

    let bj = utc.with_timezone(&beijing_offset());
    let hour24 = bj.hour();
    let hour12 = match hour24 % 12 {
        0 => 12,
        h => h,
    };

    let mut out = String::with_capacity(effective.len() + 16);
    let mut idx = 0;
    while idx < effective.len() {
        let rest = &effective[idx..];
        if let Some(&token) = FORMAT_TOKENS.iter().find(|&&tok| rest.starts_with(tok)) {
            match token {
                "YYYY" => out.push_str(&format!("{:04}", bj.year())),
                "EEEE" => out.push_str(chinese_weekday_long(bj.weekday())),
                "EEE" => out.push_str(chinese_weekday_short(bj.weekday())),
                "MM" => out.push_str(&format!("{:02}", bj.month())),
                "M" => out.push_str(&bj.month().to_string()),
                "DD" => out.push_str(&format!("{:02}", bj.day())),
                "D" => out.push_str(&bj.day().to_string()),
                "HH" => out.push_str(&format!("{:02}", hour24)),
                "H" => out.push_str(&hour24.to_string()),
                "hh" => out.push_str(&format!("{:02}", hour12)),
                "h" => out.push_str(&hour12.to_string()),
                "mm" => out.push_str(&format!("{:02}", bj.minute())),
                "ss" => out.push_str(&format!("{:02}", bj.second())),
                "A" => out.push_str(if hour24 < 12 { "上午" } else { "下午" }),
                "a" => out.push_str(if hour24 < 12 { "AM" } else { "PM" }),
                _ => {}
            }
            idx += token.len();
        } else if let Some(ch) = rest.chars().next() {
            out.push(ch);
            idx += ch.len_utf8();
        } else {
            break;
        }
    }

    let capped: String = out.chars().take(MAX_RENDERED_TITLE_CHARS).collect();
    let final_title = capped.trim();
    if final_title.is_empty() {
        format_beijing_hm(utc)
    } else {
        final_title.to_string()
    }
}

/// Formats a UTC instant in Beijing time using the configured settings preset/template.
pub fn format_beijing_with_settings(settings: &TrayClockSettings, utc: DateTime<Utc>) -> String {
    format_beijing_template(&effective_template(settings), utc)
}

/// Formats a UTC instant as strict 24-hour zero-padded Beijing time (`HH:mm`).
pub fn format_beijing_hm(utc: DateTime<Utc>) -> String {
    utc.with_timezone(&beijing_offset())
        .format("%H:%M")
        .to_string()
}

/// Formats the tray tooltip containing full Beijing date and time context.
pub fn format_beijing_tooltip(utc: DateTime<Utc>) -> String {
    format!(
        "OpenBox · 北京时间 {} (UTC+8)",
        utc.with_timezone(&beijing_offset()).format("%Y-%m-%d %H:%M")
    )
}

/// Formats the tray tooltip with optional seconds precision.
pub fn format_beijing_tooltip_with_seconds(utc: DateTime<Utc>, include_seconds: bool) -> String {
    if include_seconds {
        format!(
            "OpenBox · 北京时间 {} (UTC+8)",
            utc.with_timezone(&beijing_offset())
                .format("%Y-%m-%d %H:%M:%S")
        )
    } else {
        format_beijing_tooltip(utc)
    }
}

/// Builds the tray title and tooltip for the given settings and instant.
pub fn build_display_state(settings: &TrayClockSettings, utc: DateTime<Utc>) -> TrayClockDisplay {
    if settings.show_beijing_clock {
        let with_seconds = needs_second_ticks(settings);
        TrayClockDisplay {
            enabled: true,
            title: format_beijing_with_settings(settings, utc),
            tooltip: format_beijing_tooltip_with_seconds(utc, with_seconds),
            centered: settings.center_in_menu_bar,
        }
    } else {
        TrayClockDisplay {
            enabled: false,
            title: String::new(),
            tooltip: TOOLTIP_DISABLED.to_string(),
            centered: settings.center_in_menu_bar,
        }
    }
}

/// Computes the next wake delay for either second-level or minute-level cadence.
pub fn next_refresh_delay_for_cadence(utc: DateTime<Utc>, with_seconds: bool) -> Duration {
    if with_seconds {
        let ms_into_second = utc.timestamp_millis().rem_euclid(1_000) as u64;
        let ms_until_next_second = 1_000 - ms_into_second;
        return Duration::from_millis(ms_until_next_second + SECOND_BOUNDARY_SLACK_MS);
    }

    next_refresh_delay(utc)
}

/// Computes the next wake delay capped at 5s and aligned cleanly past minute `:00`.
pub fn next_refresh_delay(utc: DateTime<Utc>) -> Duration {
    let ms_into_minute = utc.timestamp_millis().rem_euclid(60_000) as u64;
    let ms_until_next_minute = 60_000 - ms_into_minute;
    let sleep_ms = if ms_until_next_minute <= MAX_REFRESH_SLEEP_MS {
        // Add a small slack past the boundary so wakeups land safely at `:00.050`.
        ms_until_next_minute + MINUTE_BOUNDARY_SLACK_MS
    } else {
        MAX_REFRESH_SLEEP_MS
    };
    Duration::from_millis(sleep_ms)
}

/// Returns the canonical OpenBox tray settings file path.
pub fn tray_settings_path() -> PathBuf {
    home_dir()
        .join("Library/Application Support/com.starbycove.openbox")
        .join("tray_settings.json")
}

/// Loads tray clock settings from `path`, defaulting on missing or invalid data.
pub fn load_settings_from_path(path: &Path) -> TrayClockSettings {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<TrayClockSettings>(&s).ok())
        .map(sanitize_settings)
        .unwrap_or_default()
}

/// Atomically persists tray clock settings to `path`.
pub fn save_settings_to_path(path: &Path, settings: &TrayClockSettings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建托盘配置目录失败: {e}"))?;
    }
    let sanitized = sanitize_settings(settings.clone());
    let json = serde_json::to_string_pretty(&sanitized).map_err(|e| e.to_string())?;
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("tray_settings.json");
    let tmp_name = format!(".{file_name}.{}.tmp", Uuid::new_v4());
    let tmp_path = match path.parent() {
        Some(parent) => parent.join(tmp_name),
        None => PathBuf::from(tmp_name),
    };

    if let Err(e) = std::fs::write(&tmp_path, json) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("写入托盘配置临时文件失败: {e}"));
    }
    if let Err(e) = std::fs::rename(&tmp_path, path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("保存托盘配置失败: {e}"));
    }
    Ok(())
}

/// Loads persisted tray clock settings from disk.
pub fn load_settings() -> TrayClockSettings {
    load_settings_from_path(&tray_settings_path())
}

/// Persists tray clock settings to disk.
pub fn save_settings(settings: &TrayClockSettings) -> Result<(), String> {
    save_settings_to_path(&tray_settings_path(), settings)
}

#[cfg(target_os = "macos")]
fn configure_macos_status_button(tray: &tauri::tray::TrayIcon, show_clock: bool) {
    use objc2_app_kit::{NSCellImagePosition, NSFont, NSFontWeightRegular};
    use objc2_foundation::MainThreadMarker;

    let _ = tray.with_inner_tray_icon(move |inner| {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let Some(status_item) = inner.ns_status_item() else {
            return;
        };
        let Some(button) = status_item.button(mtm) else {
            return;
        };

        let desired_position = if show_clock {
            NSCellImagePosition::ImageRight
        } else {
            NSCellImagePosition::ImageOnly
        };
        if button.imagePosition() != desired_position {
            button.setImagePosition(desired_position);
        }

        if show_clock {
            let point_size = button
                .font()
                .map(|f| f.pointSize())
                .filter(|size| *size > 0.0)
                .unwrap_or_else(|| NSFont::menuBarFontOfSize(0.0).pointSize());
            // SAFETY: `NSFontWeightRegular` is an immutable AppKit extern constant.
            let font = NSFont::monospacedDigitSystemFontOfSize_weight(point_size, unsafe {
                NSFontWeightRegular
            });
            button.setFont(Some(&font));
        }
    });
}

#[cfg(target_os = "macos")]
fn ensure_macos_image_position(tray: &tauri::tray::TrayIcon, show_clock: bool) {
    use objc2_app_kit::NSCellImagePosition;
    use objc2_foundation::MainThreadMarker;

    let _ = tray.with_inner_tray_icon(move |inner| {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let Some(status_item) = inner.ns_status_item() else {
            return;
        };
        let Some(button) = status_item.button(mtm) else {
            return;
        };
        let desired_position = if show_clock {
            NSCellImagePosition::ImageRight
        } else {
            NSCellImagePosition::ImageOnly
        };
        if button.imagePosition() != desired_position {
            button.setImagePosition(desired_position);
        }
    });
}

/// Applies title, tooltip, and macOS button layout on the main thread.
fn apply_display_to_tray(tray: &tauri::tray::TrayIcon, display: &TrayClockDisplay) {
    #[cfg(target_os = "macos")]
    if display.centered {
        // The strip draws the clock and icon; the status item itself is collapsed.
        let _ = tray.set_title(None::<&str>);
        let _ = tray.set_tooltip(Some(display.tooltip.as_str()));
        crate::tray_center::apply(tray, display);
        return;
    }

    // Configure imagePosition & tabular font before set_title so NSStatusBarButton
    // and tray-icon's TrayTarget subview size to the exact `[clock] [Icon]` bounds.
    #[cfg(target_os = "macos")]
    configure_macos_status_button(tray, display.enabled);

    let _ = tray.set_title(Some(display.title.as_str()));
    let _ = tray.set_tooltip(Some(display.tooltip.as_str()));

    #[cfg(target_os = "macos")]
    {
        ensure_macos_image_position(tray, display.enabled);
        crate::tray_center::apply(tray, display);
    }
}

fn spawn_worker(app: tauri::AppHandle, controller: Arc<TrayClockController>) {
    let mut worker_guard = match controller.worker.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    if worker_guard.is_some() {
        return;
    }

    let app_handle = app;
    let ctrl = Arc::clone(&controller);
    if let Ok(handle) = std::thread::Builder::new()
        .name("openbox-tray-clock".to_string())
        .spawn(move || {
            let mut guard = match ctrl.state.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };

            loop {
                if guard.stop {
                    break;
                }

                if !guard.settings.show_beijing_clock {
                    guard = match ctrl.cv.wait(guard) {
                        Ok(g) => g,
                        Err(poisoned) => poisoned.into_inner(),
                    };
                    continue;
                }

                let with_seconds = needs_second_ticks(&guard.settings);
                let delay = next_refresh_delay_for_cadence(Utc::now(), with_seconds);
                let (next_guard, _) = match ctrl.cv.wait_timeout(guard, delay) {
                    Ok(res) => res,
                    Err(poisoned) => poisoned.into_inner(),
                };
                guard = next_guard;

                if guard.stop || !guard.settings.show_beijing_clock {
                    continue;
                }

                let candidate = build_display_state(&guard.settings, Utc::now());
                if guard.last_applied.as_ref() == Some(&candidate) {
                    continue;
                }

                guard.last_applied = Some(candidate.clone());
                let expected_gen = guard.generation;
                drop(guard);

                let app_for_main = app_handle.clone();
                let ctrl_for_main = Arc::clone(&ctrl);
                let _ = app_handle.run_on_main_thread(move || {
                    let should_apply = {
                        let state = match ctrl_for_main.state.lock() {
                            Ok(g) => g,
                            Err(poisoned) => poisoned.into_inner(),
                        };
                        !state.stop && state.generation == expected_gen
                    };
                    if should_apply {
                        if let Some(tray) = app_for_main.tray_by_id(TRAY_ICON_ID) {
                            apply_display_to_tray(&tray, &candidate);
                        }
                    }
                });

                guard = match ctrl.state.lock() {
                    Ok(g) => g,
                    Err(poisoned) => poisoned.into_inner(),
                };
            }
        })
    {
        *worker_guard = Some(handle);
    }
}

/// Immediately renders the initial tray clock state (main thread) and starts the background refresher.
pub fn init_and_start(
    app: tauri::AppHandle,
    tray: &tauri::tray::TrayIcon,
    initial_settings: TrayClockSettings,
    menu_toggle_item: Option<tauri::menu::CheckMenuItem<tauri::Wry>>,
) {
    let sanitized = sanitize_settings(initial_settings);
    let initial_display = build_display_state(&sanitized, Utc::now());
    apply_display_to_tray(tray, &initial_display);

    let controller = TRAY_CLOCK_CONTROLLER
        .get_or_init(|| {
            Arc::new(TrayClockController::new(
                sanitized,
                initial_display,
                menu_toggle_item,
            ))
        })
        .clone();
    spawn_worker(app, controller);
}

/// Returns the active tray clock settings in memory, or loads from disk before startup.
pub fn current_settings() -> TrayClockSettings {
    TRAY_CLOCK_CONTROLLER
        .get()
        .map(|ctrl| {
            let state = match ctrl.state.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            state.settings.clone()
        })
        .unwrap_or_else(load_settings)
}

/// Returns whether the menu bar Beijing clock is currently enabled.
pub fn is_enabled() -> bool {
    current_settings().show_beijing_clock
}

/// Persists new settings, refreshes tray UI & menu checkmark, wakes refresher, and notifies frontend windows.
pub fn apply_settings(
    app: &tauri::AppHandle,
    settings: TrayClockSettings,
) -> Result<TrayClockSettings, String> {
    let sanitized = sanitize_settings(settings);

    if let Some(controller) = TRAY_CLOCK_CONTROLLER.get() {
        let _persist_guard = match controller.persist_lock.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };

        save_settings(&sanitized)?;

        let display = build_display_state(&sanitized, Utc::now());
        let expected_gen = {
            let mut state = match controller.state.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            state.generation = state.generation.wrapping_add(1);
            state.settings = sanitized.clone();
            state.last_applied = Some(display.clone());
            controller.cv.notify_all();
            state.generation
        };

        let menu_item = {
            let guard = match controller.menu_toggle_item.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.clone()
        };

        drop(_persist_guard);

        let app_for_main = app.clone();
        let ctrl_for_main = Arc::clone(controller);
        let checked = sanitized.show_beijing_clock;
        let _ = app.run_on_main_thread(move || {
            let should_apply = {
                let state = match ctrl_for_main.state.lock() {
                    Ok(g) => g,
                    Err(poisoned) => poisoned.into_inner(),
                };
                !state.stop && state.generation == expected_gen
            };
            if should_apply {
                if let Some(tray) = app_for_main.tray_by_id(TRAY_ICON_ID) {
                    apply_display_to_tray(&tray, &display);
                }
                if let Some(item) = menu_item {
                    let _ = item.set_checked(checked);
                }
            }
        });
    } else {
        save_settings(&sanitized)?;
        let display = build_display_state(&sanitized, Utc::now());
        let app_for_main = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(tray) = app_for_main.tray_by_id(TRAY_ICON_ID) {
                apply_display_to_tray(&tray, &display);
            }
        });
    }

    let _ = app.emit(EVENT_TRAY_CLOCK_SETTINGS_CHANGED, &sanitized);
    Ok(sanitized)
}

/// Updates visibility state while preserving format preferences, persists, and refreshes UI.
pub fn set_enabled(app: &tauri::AppHandle, enabled: bool) {
    let mut next = current_settings();
    next.show_beijing_clock = enabled;
    let _ = apply_settings(app, next);
}

/// Stops the background clock thread cleanly on application exit.
pub fn shutdown() {
    let Some(controller) = TRAY_CLOCK_CONTROLLER.get() else {
        return;
    };

    {
        let mut state = match controller.state.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        state.stop = true;
        state.generation = state.generation.wrapping_add(1);
        controller.cv.notify_all();
    }

    let handle = {
        let mut worker = match controller.worker.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        worker.take()
    };

    if let Some(handle) = handle {
        if handle.thread().id() != std::thread::current().id() {
            let _ = handle.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn utc(year: i32, month: u32, day: u32, hour: u32, min: u32, sec: u32, ms: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(year, month, day, hour, min, sec)
            .single()
            .expect("valid UTC timestamp")
            + chrono::Duration::milliseconds(ms as i64)
    }

    #[test]
    fn formats_24h_beijing_time_and_midnight_rollovers() {
        // 16:00 UTC -> 00:00 Beijing next day
        assert_eq!(format_beijing_hm(utc(2026, 5, 1, 16, 0, 0, 0)), "00:00");
        // 01:05 UTC -> 09:05 Beijing
        assert_eq!(format_beijing_hm(utc(2026, 5, 1, 1, 5, 30, 0)), "09:05");
        // 03:24 UTC -> 11:24 Beijing
        assert_eq!(format_beijing_hm(utc(2026, 5, 1, 3, 24, 0, 0)), "11:24");
        // 15:59 UTC -> 23:59 Beijing same day
        assert_eq!(format_beijing_hm(utc(2026, 5, 1, 15, 59, 59, 0)), "23:59");
        // 23:59 UTC -> 07:59 Beijing next day
        assert_eq!(format_beijing_hm(utc(2026, 5, 1, 23, 59, 0, 0)), "07:59");
    }

    #[test]
    fn formats_tooltip_for_leap_day_non_leap_feb_and_year_rollover() {
        // Leap day 2024-02-29
        assert_eq!(
            format_beijing_tooltip(utc(2024, 2, 28, 16, 0, 0, 0)),
            "OpenBox · 北京时间 2024-02-29 00:00 (UTC+8)"
        );
        assert_eq!(
            format_beijing_tooltip(utc(2024, 2, 29, 15, 59, 59, 0)),
            "OpenBox · 北京时间 2024-02-29 23:59 (UTC+8)"
        );
        assert_eq!(
            format_beijing_tooltip(utc(2024, 2, 29, 16, 0, 0, 0)),
            "OpenBox · 北京时间 2024-03-01 00:00 (UTC+8)"
        );

        // Non-leap year 2025-02-28 -> 2025-03-01
        assert_eq!(
            format_beijing_tooltip(utc(2025, 2, 28, 16, 0, 0, 0)),
            "OpenBox · 北京时间 2025-03-01 00:00 (UTC+8)"
        );

        // Year rollover 2025-12-31 -> 2026-01-01
        assert_eq!(
            format_beijing_tooltip(utc(2025, 12, 31, 15, 59, 0, 0)),
            "OpenBox · 北京时间 2025-12-31 23:59 (UTC+8)"
        );
        assert_eq!(
            format_beijing_tooltip(utc(2025, 12, 31, 16, 0, 0, 0)),
            "OpenBox · 北京时间 2026-01-01 00:00 (UTC+8)"
        );
        assert_eq!(
            format_beijing_tooltip(utc(2025, 12, 31, 23, 59, 0, 0)),
            "OpenBox · 北京时间 2026-01-01 07:59 (UTC+8)"
        );
    }

    #[test]
    fn builds_enabled_and_disabled_display_states() {
        let now = utc(2026, 6, 15, 3, 24, 12, 0);
        let enabled = TrayClockSettings::default();
        assert_eq!(
            build_display_state(&enabled, now),
            TrayClockDisplay {
                enabled: true,
                title: "11:24".to_string(),
                tooltip: "OpenBox · 北京时间 2026-06-15 11:24 (UTC+8)".to_string(),
                centered: false,
            }
        );

        let enabled_hms = TrayClockSettings {
            show_beijing_clock: true,
            format_preset: TrayClockFormatPreset::Hms,
            custom_format: DEFAULT_CUSTOM_FORMAT.to_string(),
            center_in_menu_bar: false,
        };
        assert_eq!(
            build_display_state(&enabled_hms, now),
            TrayClockDisplay {
                enabled: true,
                title: "11:24:12".to_string(),
                tooltip: "OpenBox · 北京时间 2026-06-15 11:24:12 (UTC+8)".to_string(),
                centered: false,
            }
        );

        let disabled = TrayClockSettings {
            show_beijing_clock: false,
            format_preset: TrayClockFormatPreset::Hms,
            custom_format: "MM/DD HH:mm:ss".to_string(),
            center_in_menu_bar: false,
        };
        assert_eq!(
            build_display_state(&disabled, now),
            TrayClockDisplay {
                enabled: false,
                title: String::new(),
                tooltip: "OpenBox".to_string(),
                centered: false,
            }
        );
    }

    #[test]
    fn formats_all_presets_in_strict_beijing_time() {
        // 2026-12-07 05:22:08 UTC -> 2026-12-07 13:22:08 Beijing (Monday)
        let instant = utc(2026, 12, 7, 5, 22, 8, 0);

        let cases = [
            (TrayClockFormatPreset::Hm, "13:22"),
            (TrayClockFormatPreset::Hms, "13:22:08"),
            (TrayClockFormatPreset::MdHm, "12/07 13:22"),
            (TrayClockFormatPreset::WeekdayHm, "周一 13:22"),
            (TrayClockFormatPreset::MdWeekdayHm, "12/07 周一 13:22"),
            (TrayClockFormatPreset::PrefixHm, "北京 13:22"),
            (TrayClockFormatPreset::H12Hm, "下午 1:22"),
        ];

        for (preset, expected) in cases {
            let settings = TrayClockSettings {
                show_beijing_clock: true,
                format_preset: preset,
                custom_format: DEFAULT_CUSTOM_FORMAT.to_string(),
                center_in_menu_bar: false,
            };
            assert_eq!(format_beijing_with_settings(&settings, instant), expected);
        }
    }

    #[test]
    fn formats_12h_boundaries_and_all_chinese_weekdays() {
        // 00:05 Beijing -> 16:05 UTC prev day
        assert_eq!(
            format_beijing_template("A h:mm · hh:mm a", utc(2026, 12, 6, 16, 5, 0, 0)),
            "上午 12:05 · 12:05 AM"
        );
        // 09:05 Beijing -> 01:05 UTC
        assert_eq!(
            format_beijing_template("A h:mm · hh:mm a", utc(2026, 12, 7, 1, 5, 0, 0)),
            "上午 9:05 · 09:05 AM"
        );
        // 12:00 Beijing -> 04:00 UTC
        assert_eq!(
            format_beijing_template("A h:mm · hh:mm a", utc(2026, 12, 7, 4, 0, 0, 0)),
            "下午 12:00 · 12:00 PM"
        );
        // 13:22 Beijing -> 05:22 UTC
        assert_eq!(
            format_beijing_template("A h:mm · hh:mm a", utc(2026, 12, 7, 5, 22, 0, 0)),
            "下午 1:22 · 01:22 PM"
        );
        // 23:59 Beijing -> 15:59 UTC
        assert_eq!(
            format_beijing_template("A h:mm · hh:mm a", utc(2026, 12, 7, 15, 59, 0, 0)),
            "下午 11:59 · 11:59 PM"
        );

        // 2026-12-07 is Monday -> loop Mon..Sun
        let expected_days = [
            (7, "周一 星期一"),
            (8, "周二 星期二"),
            (9, "周三 星期三"),
            (10, "周四 星期四"),
            (11, "周五 星期五"),
            (12, "周六 星期六"),
            (13, "周日 星期日"),
        ];
        for (day, expected) in expected_days {
            assert_eq!(
                format_beijing_template("EEE EEEE", utc(2026, 12, day, 4, 0, 0, 0)),
                expected
            );
        }
    }

    #[test]
    fn formats_custom_tokens_literals_and_guardrails() {
        // 2026-03-04 01:05:09 UTC -> 2026-03-04 09:05:09 Beijing (Wednesday)
        let instant = utc(2026, 3, 4, 1, 5, 9, 0);

        assert_eq!(
            format_beijing_template("YYYY-MM-DD (M/D) H:mm:ss HH [EEE]", instant),
            "2026-03-04 (3/4) 9:05:09 09 [周三]"
        );
        assert_eq!(format_beijing_template("M月D日 EEEE", instant), "3月4日 星期三");
        assert_eq!(format_beijing_template("BJ HH:mm", instant), "BJ 09:05");

        // Empty or whitespace-only custom template falls back safely to HH:mm
        assert_eq!(format_beijing_template("", instant), "09:05");
        assert_eq!(format_beijing_template("   \t\n  ", instant), "09:05");

        // Control chars stripped and multibyte >40 chars truncated cleanly
        let long_cjk = format!("{}HH:mm", "北".repeat(38));
        let rendered_cjk = format_beijing_template(&long_cjk, instant);
        assert!(rendered_cjk.chars().count() <= MAX_RENDERED_TITLE_CHARS);
        assert!(rendered_cjk.ends_with("09")); // 38 + "HH" = 40 chars kept

        // Rendered output capped at 48 Unicode chars even when 40-char tokens expand to 80 chars
        let am_explosion = "a".repeat(40);
        assert_eq!(
            format_beijing_template(&am_explosion, instant).chars().count(),
            MAX_RENDERED_TITLE_CHARS
        );
        let cjk_explosion = "A".repeat(40);
        assert_eq!(
            format_beijing_template(&cjk_explosion, instant).chars().count(),
            MAX_RENDERED_TITLE_CHARS
        );

        // Control characters removed during sanitize_settings
        let dirty = TrayClockSettings {
            show_beijing_clock: true,
            format_preset: TrayClockFormatPreset::Custom,
            custom_format: "北京\n HH:mm\t ".to_string(),
            center_in_menu_bar: false,
        };
        let cleaned = sanitize_settings(dirty);
        assert_eq!(cleaned.custom_format, "北京 HH:mm ");
        assert_eq!(format_beijing_with_settings(&cleaned, instant), "北京 09:05");
    }

    #[test]
    fn detects_second_ticks_and_computes_cadence_delays() {
        let hm = TrayClockSettings {
            show_beijing_clock: true,
            format_preset: TrayClockFormatPreset::Hm,
            custom_format: "HH:mm:ss".to_string(),
            center_in_menu_bar: false,
        };
        assert!(!needs_second_ticks(&hm));

        let hms = TrayClockSettings {
            show_beijing_clock: true,
            format_preset: TrayClockFormatPreset::Hms,
            custom_format: "HH:mm".to_string(),
            center_in_menu_bar: false,
        };
        assert!(needs_second_ticks(&hms));

        let custom_ss = TrayClockSettings {
            show_beijing_clock: true,
            format_preset: TrayClockFormatPreset::Custom,
            custom_format: "EEE HH:mm:ss".to_string(),
            center_in_menu_bar: false,
        };
        assert!(needs_second_ticks(&custom_ss));

        let custom_no_ss = TrayClockSettings {
            show_beijing_clock: true,
            format_preset: TrayClockFormatPreset::Custom,
            custom_format: "MM/DD HH:mm".to_string(),
            center_in_menu_bar: false,
        };
        assert!(!needs_second_ticks(&custom_no_ss));

        let custom_empty = TrayClockSettings {
            show_beijing_clock: true,
            format_preset: TrayClockFormatPreset::Custom,
            custom_format: "   ".to_string(),
            center_in_menu_bar: false,
        };
        assert!(!needs_second_ticks(&custom_empty));

        let disabled_hms = TrayClockSettings {
            show_beijing_clock: false,
            format_preset: TrayClockFormatPreset::Hms,
            custom_format: "HH:mm:ss".to_string(),
            center_in_menu_bar: false,
        };
        assert!(!needs_second_ticks(&disabled_hms));

        // Second-level cadence alignments
        assert_eq!(
            next_refresh_delay_for_cadence(utc(2026, 6, 15, 3, 24, 12, 0), true),
            Duration::from_millis(1_025)
        );
        assert_eq!(
            next_refresh_delay_for_cadence(utc(2026, 6, 15, 3, 24, 12, 25), true),
            Duration::from_millis(1_000)
        );
        assert_eq!(
            next_refresh_delay_for_cadence(utc(2026, 6, 15, 3, 24, 12, 500), true),
            Duration::from_millis(525)
        );
        assert_eq!(
            next_refresh_delay_for_cadence(utc(2026, 6, 15, 3, 24, 12, 999), true),
            Duration::from_millis(26)
        );
    }

    #[test]
    fn computes_minute_aligned_refresh_delays_capped_at_5s() {
        assert_eq!(
            next_refresh_delay(utc(2026, 6, 15, 3, 24, 0, 0)),
            Duration::from_millis(5_000)
        );
        assert_eq!(
            next_refresh_delay(utc(2026, 6, 15, 3, 24, 30, 0)),
            Duration::from_millis(5_000)
        );
        assert_eq!(
            next_refresh_delay(utc(2026, 6, 15, 3, 24, 54, 999)),
            Duration::from_millis(5_000)
        );
        assert_eq!(
            next_refresh_delay(utc(2026, 6, 15, 3, 24, 55, 0)),
            Duration::from_millis(5_050)
        );
        assert_eq!(
            next_refresh_delay(utc(2026, 6, 15, 3, 24, 58, 200)),
            Duration::from_millis(1_850)
        );
        assert_eq!(
            next_refresh_delay(utc(2026, 6, 15, 3, 24, 59, 999)),
            Duration::from_millis(51)
        );
    }

    #[test]
    fn persists_and_preserves_v007_backward_compatibility() {
        let base = std::env::temp_dir().join(format!("openbox-tray-clock-test-{}", Uuid::new_v4()));
        let settings_file = base.join("nested").join("tray_settings.json");

        // Missing file defaults to enabled + hm
        assert_eq!(
            load_settings_from_path(&settings_file),
            TrayClockSettings::default()
        );

        // v0.0.7 legacy JSON with false preserves false and fills new defaults
        std::fs::create_dir_all(settings_file.parent().unwrap()).unwrap();
        std::fs::write(&settings_file, r#"{"show_beijing_clock":false}"#).unwrap();
        assert_eq!(
            load_settings_from_path(&settings_file),
            TrayClockSettings {
                show_beijing_clock: false,
                format_preset: TrayClockFormatPreset::Hm,
                custom_format: "HH:mm".to_string(),
                center_in_menu_bar: false,
            }
        );

        // v0.0.7 legacy JSON with true
        std::fs::write(&settings_file, r#"{"show_beijing_clock":true}"#).unwrap();
        assert_eq!(
            load_settings_from_path(&settings_file),
            TrayClockSettings::default()
        );

        // Unknown format_preset falls back to Hm without discarding show_beijing_clock
        std::fs::write(
            &settings_file,
            r#"{"show_beijing_clock":false,"format_preset":"future_v2","custom_format":"HH:mm"}"#,
        )
        .unwrap();
        assert_eq!(
            load_settings_from_path(&settings_file),
            TrayClockSettings {
                show_beijing_clock: false,
                format_preset: TrayClockFormatPreset::Hm,
                custom_format: "HH:mm".to_string(),
                center_in_menu_bar: false,
            }
        );

        // Empty JSON object defaults to enabled
        std::fs::write(&settings_file, "{}").unwrap();
        assert_eq!(
            load_settings_from_path(&settings_file),
            TrayClockSettings::default()
        );

        // Malformed JSON falls back to default
        std::fs::write(&settings_file, "not-valid-json").unwrap();
        assert_eq!(
            load_settings_from_path(&settings_file),
            TrayClockSettings::default()
        );

        // Custom preset + custom template round-trip
        let custom = TrayClockSettings {
            show_beijing_clock: false,
            format_preset: TrayClockFormatPreset::Custom,
            custom_format: "MM/DD EEE HH:mm:ss".to_string(),
            center_in_menu_bar: true,
        };
        save_settings_to_path(&settings_file, &custom).unwrap();
        assert_eq!(load_settings_from_path(&settings_file), custom);

        // Preset round-trip
        let h12 = TrayClockSettings {
            show_beijing_clock: true,
            format_preset: TrayClockFormatPreset::H12Hm,
            custom_format: "北京 HH:mm".to_string(),
            center_in_menu_bar: false,
        };
        save_settings_to_path(&settings_file, &h12).unwrap();
        assert_eq!(load_settings_from_path(&settings_file), h12);

        let _ = std::fs::remove_dir_all(&base);
    }
}
