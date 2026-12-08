//! Default size and remembered frame of the main window.
//!
//! First launch: about 75% of the monitor's work area (menu bar and Dock
//! excluded), clamped to 1100×720 … 1600×1000, centered. After that the last
//! size and position are restored, unless they no longer fit on any monitor.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{LogicalPosition, LogicalSize, Monitor, WebviewWindow};

use crate::commands::env::home_dir;

const DEFAULT_SCALE: f64 = 0.75;
const DEFAULT_MIN: (f64, f64) = (1100.0, 720.0);
const DEFAULT_MAX: (f64, f64) = (1600.0, 1000.0);
/// Smallest saved size worth restoring; matches the window's minWidth/minHeight.
const RESTORE_MIN: (f64, f64) = (960.0, 640.0);
/// Share of a saved frame that must lie on some monitor's work area.
const MIN_VISIBLE_SHARE: f64 = 0.5;
const SAVE_DEBOUNCE: Duration = Duration::from_millis(500);

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

pub fn state_path() -> PathBuf {
    home_dir()
        .join("Library/Application Support/com.starbycove.openbox")
        .join("main_window_state.json")
}

fn load_frame() -> Option<Frame> {
    let raw = std::fs::read_to_string(state_path()).ok()?;
    let frame: Frame = serde_json::from_str(&raw).ok()?;
    [frame.x, frame.y, frame.width, frame.height]
        .iter()
        .all(|v| v.is_finite())
        .then_some(frame)
}

fn save_frame(frame: Frame) {
    let path = state_path();
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(json) = serde_json::to_string_pretty(&frame) {
        let _ = crate::fs_util::atomic_write(&path, json, None);
    }
}

/// A monitor's work area in logical points.
fn work_area(m: &Monitor) -> Frame {
    let scale = m.scale_factor();
    let pos = m.work_area().position.to_logical::<f64>(scale);
    let size = m.work_area().size.to_logical::<f64>(scale);
    Frame { x: pos.x, y: pos.y, width: size.width, height: size.height }
}

fn overlap_area(a: &Frame, b: &Frame) -> f64 {
    let w = (a.x + a.width).min(b.x + b.width) - a.x.max(b.x);
    let h = (a.y + a.height).min(b.y + b.height) - a.y.max(b.y);
    if w > 0.0 && h > 0.0 { w * h } else { 0.0 }
}

/// The first-launch frame for a given work area.
pub fn default_frame(work: &Frame) -> Frame {
    let width = (work.width * DEFAULT_SCALE)
        .clamp(DEFAULT_MIN.0, DEFAULT_MAX.0)
        .min(work.width)
        .round();
    let height = (work.height * DEFAULT_SCALE)
        .clamp(DEFAULT_MIN.1, DEFAULT_MAX.1)
        .min(work.height)
        .round();
    Frame {
        x: (work.x + (work.width - width) / 2.0).round(),
        y: (work.y + (work.height - height) / 2.0).round(),
        width,
        height,
    }
}

/// Whether a saved frame is still usable with the given work areas.
pub fn is_restorable(frame: &Frame, works: &[Frame]) -> bool {
    if frame.width < RESTORE_MIN.0 || frame.height < RESTORE_MIN.1 {
        return false;
    }
    let area = frame.width * frame.height;
    works
        .iter()
        .any(|w| overlap_area(frame, w) >= area * MIN_VISIBLE_SHARE)
}

/// Sizes and places the (still hidden) main window before it is first shown.
pub fn apply_initial_frame(win: &WebviewWindow) {
    let works: Vec<Frame> = win
        .available_monitors()
        .map(|ms| ms.iter().map(work_area).collect())
        .unwrap_or_default();

    let frame = match load_frame() {
        Some(saved) if is_restorable(&saved, &works) => saved,
        _ => {
            let monitor = win
                .current_monitor()
                .ok()
                .flatten()
                .or_else(|| win.primary_monitor().ok().flatten());
            let Some(monitor) = monitor else {
                return;
            };
            default_frame(&work_area(&monitor))
        }
    };

    let _ = win.set_size(LogicalSize::new(frame.width, frame.height));
    let _ = win.set_position(LogicalPosition::new(frame.x, frame.y));
}

fn current_frame(win: &WebviewWindow) -> Option<Frame> {
    if win.is_minimized().unwrap_or(false)
        || win.is_fullscreen().unwrap_or(false)
        || win.is_maximized().unwrap_or(false)
        || !win.is_visible().unwrap_or(false)
    {
        return None;
    }
    let scale = win.scale_factor().ok()?;
    let pos = win.outer_position().ok()?.to_logical::<f64>(scale);
    let size = win.inner_size().ok()?.to_logical::<f64>(scale);
    Some(Frame { x: pos.x, y: pos.y, width: size.width, height: size.height })
}

static SAVE_GENERATION: AtomicU64 = AtomicU64::new(0);

/// Saves the frame shortly after the last move/resize event.
pub fn schedule_save(win: &WebviewWindow) {
    let generation = SAVE_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let win = win.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SAVE_DEBOUNCE).await;
        if SAVE_GENERATION.load(Ordering::SeqCst) == generation {
            save_now(&win);
        }
    });
}

/// Saves the frame right away (window hide/close).
pub fn save_now(win: &WebviewWindow) {
    if let Some(frame) = current_frame(win) {
        save_frame(frame);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: f64, y: f64, width: f64, height: f64) -> Frame {
        Frame { x, y, width, height }
    }

    #[test]
    fn default_frame_follows_the_rule() {
        // 1512×982 laptop work area (menu bar excluded): 75% hits the minimum.
        let f = default_frame(&rect(0.0, 33.0, 1512.0, 949.0));
        assert_eq!((f.width, f.height), (1134.0, 720.0));
        assert_eq!((f.x, f.y), (189.0, 148.0));
        // Big screen: clamped to the maximum.
        let f = default_frame(&rect(0.0, 25.0, 2560.0, 1415.0));
        assert_eq!((f.width, f.height), (1600.0, 1000.0));
        // Tiny screen: never larger than the work area.
        let f = default_frame(&rect(0.0, 0.0, 1024.0, 700.0));
        assert_eq!((f.width, f.height), (1024.0, 700.0));
    }

    #[test]
    fn restore_needs_size_and_visibility() {
        let works = [rect(0.0, 25.0, 1440.0, 875.0)];
        assert!(is_restorable(&rect(100.0, 100.0, 1200.0, 800.0), &works));
        assert!(!is_restorable(&rect(100.0, 100.0, 800.0, 600.0), &works));
        // Left on a monitor that is gone.
        assert!(!is_restorable(&rect(2000.0, 100.0, 1200.0, 800.0), &works));
    }
}
