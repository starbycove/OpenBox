use crate::commands::env::home_dir;
use chrono::{DateTime, FixedOffset, Utc};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::Duration;
use uuid::Uuid;

pub const TRAY_ICON_ID: &str = "openbox-tray";
pub const MENU_TOGGLE_BEIJING_CLOCK_ID: &str = "toggle-beijing-clock";
pub const MENU_TOGGLE_BEIJING_CLOCK_LABEL: &str = "菜单栏显示北京时间";
pub const TOOLTIP_DISABLED: &str = "OpenBox";
pub const BEIJING_UTC_OFFSET_SECS: i32 = 8 * 3600;

const MAX_REFRESH_SLEEP_MS: u64 = 5_000;
const MINUTE_BOUNDARY_SLACK_MS: u64 = 50;

/// Persistent tray clock preferences stored under Application Support.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TrayClockSettings {
    #[serde(default = "default_show_beijing_clock")]
    pub show_beijing_clock: bool,
}

fn default_show_beijing_clock() -> bool {
    true
}

impl Default for TrayClockSettings {
    fn default() -> Self {
        Self {
            show_beijing_clock: true,
        }
    }
}

/// Rendered state applied to the tray item.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayClockDisplay {
    pub enabled: bool,
    pub title: String,
    pub tooltip: String,
}

struct TrayClockState {
    enabled: bool,
    stop: bool,
    generation: u64,
    last_applied: Option<TrayClockDisplay>,
}

struct TrayClockController {
    state: Mutex<TrayClockState>,
    cv: Condvar,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl TrayClockController {
    fn new(enabled: bool, initial_display: TrayClockDisplay) -> Self {
        Self {
            state: Mutex::new(TrayClockState {
                enabled,
                stop: false,
                generation: 1,
                last_applied: Some(initial_display),
            }),
            cv: Condvar::new(),
            worker: Mutex::new(None),
        }
    }
}

static TRAY_CLOCK_CONTROLLER: OnceLock<Arc<TrayClockController>> = OnceLock::new();

/// Fixed `UTC+8` (`+28800` seconds) offset for Beijing Time with no DST.
pub fn beijing_offset() -> FixedOffset {
    FixedOffset::east_opt(BEIJING_UTC_OFFSET_SECS).expect("UTC+8 fixed offset is valid")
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

/// Builds the tray title and tooltip for the given visibility state and instant.
pub fn build_display_state(enabled: bool, utc: DateTime<Utc>) -> TrayClockDisplay {
    if enabled {
        TrayClockDisplay {
            enabled: true,
            title: format_beijing_hm(utc),
            tooltip: format_beijing_tooltip(utc),
        }
    } else {
        TrayClockDisplay {
            enabled: false,
            title: String::new(),
            tooltip: TOOLTIP_DISABLED.to_string(),
        }
    }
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

/// Loads tray clock settings from `path`, defaulting to enabled on missing or invalid data.
pub fn load_settings_from_path(path: &Path) -> TrayClockSettings {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<TrayClockSettings>(&s).ok())
        .unwrap_or_default()
}

/// Atomically persists tray clock settings to `path`.
pub fn save_settings_to_path(path: &Path, settings: &TrayClockSettings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建托盘配置目录失败: {e}"))?;
    }
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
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
    // Configure imagePosition & tabular font before set_title so NSStatusBarButton
    // and tray-icon's TrayTarget subview size to the exact `HH:mm [Icon]` bounds.
    #[cfg(target_os = "macos")]
    configure_macos_status_button(tray, display.enabled);

    let _ = tray.set_title(Some(display.title.as_str()));
    let _ = tray.set_tooltip(Some(display.tooltip.as_str()));

    #[cfg(target_os = "macos")]
    ensure_macos_image_position(tray, display.enabled);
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

                if !guard.enabled {
                    guard = match ctrl.cv.wait(guard) {
                        Ok(g) => g,
                        Err(poisoned) => poisoned.into_inner(),
                    };
                    continue;
                }

                let delay = next_refresh_delay(Utc::now());
                let (next_guard, _) = match ctrl.cv.wait_timeout(guard, delay) {
                    Ok(res) => res,
                    Err(poisoned) => poisoned.into_inner(),
                };
                guard = next_guard;

                if guard.stop || !guard.enabled {
                    continue;
                }

                let candidate = build_display_state(true, Utc::now());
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
pub fn init_and_start(app: tauri::AppHandle, tray: &tauri::tray::TrayIcon, enabled: bool) {
    let initial_display = build_display_state(enabled, Utc::now());
    apply_display_to_tray(tray, &initial_display);

    let controller = TRAY_CLOCK_CONTROLLER
        .get_or_init(|| Arc::new(TrayClockController::new(enabled, initial_display)))
        .clone();
    spawn_worker(app, controller);
}

/// Returns whether the menu bar Beijing clock is currently enabled.
pub fn is_enabled() -> bool {
    TRAY_CLOCK_CONTROLLER
        .get()
        .map(|ctrl| {
            let state = match ctrl.state.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            state.enabled
        })
        .unwrap_or(true)
}

/// Updates visibility state, persists the setting, and schedules immediate main-thread refresh.
pub fn set_enabled(app: &tauri::AppHandle, enabled: bool) {
    let _ = save_settings(&TrayClockSettings {
        show_beijing_clock: enabled,
    });

    let display = build_display_state(enabled, Utc::now());

    if let Some(controller) = TRAY_CLOCK_CONTROLLER.get() {
        let expected_gen = {
            let mut state = match controller.state.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            state.generation = state.generation.wrapping_add(1);
            state.enabled = enabled;
            state.last_applied = Some(display.clone());
            controller.cv.notify_all();
            state.generation
        };

        let app_for_main = app.clone();
        let ctrl_for_main = Arc::clone(controller);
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
            }
        });
    } else {
        let app_for_main = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(tray) = app_for_main.tray_by_id(TRAY_ICON_ID) {
                apply_display_to_tray(&tray, &display);
            }
        });
    }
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
        assert_eq!(
            build_display_state(true, now),
            TrayClockDisplay {
                enabled: true,
                title: "11:24".to_string(),
                tooltip: "OpenBox · 北京时间 2026-06-15 11:24 (UTC+8)".to_string(),
            }
        );
        assert_eq!(
            build_display_state(false, now),
            TrayClockDisplay {
                enabled: false,
                title: String::new(),
                tooltip: "OpenBox".to_string(),
            }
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
    fn persists_and_defaults_tray_clock_settings() {
        let base = std::env::temp_dir().join(format!("openbox-tray-clock-test-{}", Uuid::new_v4()));
        let settings_file = base.join("nested").join("tray_settings.json");

        // Missing file defaults to enabled
        assert_eq!(
            load_settings_from_path(&settings_file),
            TrayClockSettings {
                show_beijing_clock: true,
            }
        );

        // Empty JSON object defaults to enabled
        std::fs::create_dir_all(settings_file.parent().unwrap()).unwrap();
        std::fs::write(&settings_file, "{}").unwrap();
        assert_eq!(
            load_settings_from_path(&settings_file),
            TrayClockSettings {
                show_beijing_clock: true,
            }
        );

        // Malformed JSON falls back to enabled
        std::fs::write(&settings_file, "not-valid-json").unwrap();
        assert_eq!(
            load_settings_from_path(&settings_file),
            TrayClockSettings {
                show_beijing_clock: true,
            }
        );

        // Saving false persists across reloads
        save_settings_to_path(
            &settings_file,
            &TrayClockSettings {
                show_beijing_clock: false,
            },
        )
        .unwrap();
        assert_eq!(
            load_settings_from_path(&settings_file),
            TrayClockSettings {
                show_beijing_clock: false,
            }
        );

        // Saving true persists across reloads
        save_settings_to_path(
            &settings_file,
            &TrayClockSettings {
                show_beijing_clock: true,
            },
        )
        .unwrap();
        assert_eq!(
            load_settings_from_path(&settings_file),
            TrayClockSettings {
                show_beijing_clock: true,
            }
        );

        let _ = std::fs::remove_dir_all(&base);
    }
}
