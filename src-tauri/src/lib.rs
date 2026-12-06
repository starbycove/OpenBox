mod commands;
mod models;

use commands::{catalog, dock, env, google, installer, lan_server, profile, proxy, tweaks};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, PhysicalPosition, WebviewWindow, WindowEvent,
};

const TRAY_POPOVER_WIDTH: f64 = 340.0;
const TRAY_POPOVER_DEFAULT_HEIGHT: f64 = 470.0;
const TRAY_POPOVER_MIN_HEIGHT: f64 = 260.0;
const TRAY_POPOVER_MAX_HEIGHT: f64 = 640.0;

static LAST_TRAY_BLUR_AT: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();

fn tray_blur_slot() -> &'static Mutex<Option<Instant>> {
    LAST_TRAY_BLUR_AT.get_or_init(|| Mutex::new(None))
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn find_monitor_for_point(win: &WebviewWindow, point: PhysicalPosition<f64>) -> Option<tauri::Monitor> {
    if let Ok(monitors) = win.available_monitors() {
        for monitor in monitors {
            let pos = monitor.position();
            let size = monitor.size();
            let left = pos.x as f64;
            let top = pos.y as f64;
            let right = left + size.width as f64;
            let bottom = top + size.height as f64;
            if point.x >= left && point.x <= right && point.y >= top && point.y <= bottom {
                return Some(monitor);
            }
        }
    }
    win.current_monitor()
        .ok()
        .flatten()
        .or_else(|| win.primary_monitor().ok().flatten())
}

fn position_tray_window(
    win: &WebviewWindow,
    click_pos: PhysicalPosition<f64>,
    rect: tauri::Rect,
) {
    let monitor = find_monitor_for_point(win, click_pos);
    let scale = monitor
        .as_ref()
        .map(|m| m.scale_factor())
        .filter(|s| *s > 0.0)
        .unwrap_or(1.0);

    let icon_pos = rect.position.to_logical::<f64>(scale);
    let icon_size = rect.size.to_logical::<f64>(scale);
    let win_size = win
        .outer_size()
        .map(|s| s.to_logical::<f64>(scale))
        .unwrap_or_else(|_| tauri::LogicalSize::new(TRAY_POPOVER_WIDTH, TRAY_POPOVER_DEFAULT_HEIGHT));

    let win_w = if win_size.width > 0.0 {
        win_size.width
    } else {
        TRAY_POPOVER_WIDTH
    };
    let win_h = if win_size.height > 0.0 {
        win_size.height
    } else {
        TRAY_POPOVER_DEFAULT_HEIGHT
    };

    let mut x = icon_pos.x + icon_size.width / 2.0 - win_w / 2.0;
    let mut y = icon_pos.y + icon_size.height + 6.0;

    if let Some(m) = monitor {
        let work_pos = m.work_area().position.to_logical::<f64>(scale);
        let work_size = m.work_area().size.to_logical::<f64>(scale);
        let min_x = work_pos.x + 8.0;
        let max_x = (work_pos.x + work_size.width - win_w - 8.0).max(min_x);
        let min_y = work_pos.y + 4.0;
        let max_y = (work_pos.y + work_size.height - win_h - 8.0).max(min_y);
        x = x.clamp(min_x, max_x);
        y = y.clamp(min_y, max_y);
    }

    let _ = win.set_position(tauri::LogicalPosition::new(x, y));
}

fn toggle_tray_popover(
    app: &tauri::AppHandle,
    click_pos: PhysicalPosition<f64>,
    rect: tauri::Rect,
) {
    let Some(win) = app.get_webview_window("tray") else {
        show_main_window(app);
        return;
    };

    if win.is_visible().unwrap_or(false) {
        let _ = win.hide();
        return;
    }

    if let Ok(mut guard) = tray_blur_slot().lock() {
        if let Some(blur_at) = *guard {
            if blur_at.elapsed() < Duration::from_millis(280) {
                *guard = None;
                return;
            }
        }
        *guard = None;
    }

    position_tray_window(&win, click_pos, rect);
    let _ = win.show();
    let _ = win.set_focus();
    let _ = app.emit_to("tray", "tray-popover-opened", ());
}

#[tauri::command]
fn open_main_window(app: tauri::AppHandle) {
    show_main_window(&app);
}

#[tauri::command]
fn open_main_window_tab(app: tauri::AppHandle, tab: Option<String>) {
    if let Some(tray_win) = app.get_webview_window("tray") {
        let _ = tray_win.hide();
    }
    show_main_window(&app);
    if let Some(target_tab) = tab {
        let _ = app.emit_to("main", "navigate-to-tab", target_tab);
    }
}

#[tauri::command]
fn hide_tray_popover(app: tauri::AppHandle) {
    if let Some(tray_win) = app.get_webview_window("tray") {
        let _ = tray_win.hide();
    }
}

#[tauri::command]
fn resize_tray_popover(app: tauri::AppHandle, height: f64) {
    if !height.is_finite() {
        return;
    }
    let clamped = height.clamp(TRAY_POPOVER_MIN_HEIGHT, TRAY_POPOVER_MAX_HEIGHT);
    let Some(win) = app.get_webview_window("tray") else {
        return;
    };
    let _ = win.set_size(tauri::LogicalSize::new(TRAY_POPOVER_WIDTH, clamped));

    if let (Ok(outer_pos), Ok(Some(monitor))) = (win.outer_position(), win.current_monitor()) {
        let scale = if monitor.scale_factor() > 0.0 {
            monitor.scale_factor()
        } else {
            1.0
        };
        let pos = outer_pos.to_logical::<f64>(scale);
        let work_pos = monitor.work_area().position.to_logical::<f64>(scale);
        let work_size = monitor.work_area().size.to_logical::<f64>(scale);
        let min_y = work_pos.y + 4.0;
        let max_y = (work_pos.y + work_size.height - clamped - 8.0).max(min_y);
        if pos.y > max_y {
            let _ = win.set_position(tauri::LogicalPosition::new(pos.x, max_y));
        }
    }
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    lan_server::shutdown_if_running();
    tweaks::shutdown_keep_awake();
    app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
                let _ = win.set_focus();
            }

            // Lightweight native menu bar popover window (created hidden, toggled on tray left-click)
            let _tray_win = tauri::WebviewWindowBuilder::new(
                app,
                "tray",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title("OpenBox 快捷面板")
            .inner_size(TRAY_POPOVER_WIDTH, TRAY_POPOVER_DEFAULT_HEIGHT)
            .resizable(false)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .visible(false)
            .focused(false)
            .shadow(true)
            .visible_on_all_workspaces(true)
            .build()?;

            // Right-click context menu on tray icon
            let open_item = MenuItem::with_id(app, "open", "打开主窗口", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出 OpenBox", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open_item, &sep, &quit_item])?;

            let mut builder = TrayIconBuilder::with_id("openbox-tray")
                .tooltip("OpenBox — 左键快捷面板 · 右键菜单")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => {
                        if let Some(tray_win) = app.get_webview_window("tray") {
                            let _ = tray_win.hide();
                        }
                        show_main_window(app);
                    }
                    "quit" => {
                        lan_server::shutdown_if_running();
                        tweaks::shutdown_keep_awake();
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        position,
                        rect,
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle_tray_popover(tray.app_handle(), position, rect);
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                builder = builder.icon(icon.clone());
            }

            let _ = builder.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| match window.label() {
            "main" => {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    let _ = window.hide();
                    api.prevent_close();
                }
            }
            "tray" => match event {
                WindowEvent::Focused(false) => {
                    let _ = window.hide();
                    if let Ok(mut guard) = tray_blur_slot().lock() {
                        *guard = Some(Instant::now());
                    }
                }
                WindowEvent::CloseRequested { api, .. } => {
                    let _ = window.hide();
                    api.prevent_close();
                }
                _ => {}
            },
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            open_main_window,
            open_main_window_tab,
            hide_tray_popover,
            resize_tray_popover,
            quit_app,
            env::get_env_status,
            env::set_brew_mirror,
            env::install_homebrew,
            env::cancel_homebrew_install,
            env::get_autostart_enabled,
            env::set_autostart_enabled,
            env::check_app_update,
            env::install_app_update,
            env::init_workspace_folders,
            catalog::search_brew_catalog,
            catalog::inspect_github_repo,
            catalog::fetch_featured_catalog,
            installer::scan_installed_apps,
            installer::install_app,
            installer::upgrade_app,
            installer::uninstall_app,
            installer::cancel_install_task,
            installer::open_installed_app,
            installer::discover_local_apps,
            dock::list_dock_backups,
            dock::apply_dock_layout,
            dock::restore_dock_backup,
            profile::load_profile,
            profile::save_profile,
            profile::reset_default_profile,
            profile::export_profile_to_path,
            profile::import_profile_from_path,
            profile::sync_profile_icloud,
            proxy::get_proxy_config,
            proxy::set_proxy_config,
            proxy::test_proxy,
            proxy::discover_lan_proxies,
            lan_server::get_lan_server_status,
            lan_server::start_lan_server,
            lan_server::stop_lan_server,
            lan_server::update_lan_server_config,
            lan_server::clear_lan_server_logs,
            lan_server::add_lan_note,
            lan_server::clear_lan_notes,
            lan_server::open_folder_in_finder,
            tweaks::get_mac_tweaks,
            tweaks::set_mac_tweak,
            tweaks::get_keep_awake_status,
            tweaks::set_keep_awake,
            tweaks::set_screenshot_config,
            tweaks::scan_quarantined_apps,
            tweaks::remove_app_quarantine,
            tweaks::resolve_app_bundle_by_name,
            tweaks::run_maintenance_action,
            tweaks::open_system_pane,
            google::list_google_accounts,
            google::sync_google_accounts_from_chrome,
            google::sync_google_accounts_from_chrome_path,
            google::get_chrome_picker_default_dir,
            google::reorder_google_accounts,
            google::save_google_account,
            google::delete_google_account,
            google::scan_chrome_profiles,
            google::open_in_chrome_profile,
            google::get_totp_codes,
            google::test_gmail_imap,
            google::fetch_gmail_inbox,
            google::test_calendar_ics,
            google::fetch_google_calendars,
            google::scan_google_drives,
            google::sync_profile_google_drive,
        ])
        .build(tauri::generate_context!())
        .expect("error while building OpenBox");

    app.run(|app_handle, event| {
        match event {
            tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit => {
                lan_server::shutdown_if_running();
                tweaks::shutdown_keep_awake();
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => {
                show_main_window(app_handle);
            }
            _ => {
                let _ = &app_handle;
            }
        }
    });
}
