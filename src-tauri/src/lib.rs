mod commands;
mod fs_util;
#[cfg(target_os = "macos")]
mod main_window_state;
#[cfg(target_os = "macos")]
mod models;
#[cfg(target_os = "macos")]
mod tray_bubbles;
#[cfg(target_os = "macos")]
mod tray_center;
#[cfg(target_os = "macos")]
mod tray_clock;
#[cfg(target_os = "windows")]
mod windows_mdns;
#[cfg(any(target_os = "windows", test))]
mod windows_tray_geom;

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
use commands::{google, mobile_client, proxy};

#[cfg(target_os = "macos")]
mod macos_app {
    use crate::commands::{
        catalog, disk_usage, dock, env, google, installer, lan_server, mobile_client, profile, proxy,
        tweaks,
    };
    use crate::{main_window_state, tray_bubbles, tray_center, tray_clock};
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};
    use tauri::{
        menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
        tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
        Emitter, Manager, PhysicalPosition, WebviewWindow, WindowEvent,
    };

    const TRAY_POPOVER_WIDTH: f64 = 700.0;
    const TRAY_POPOVER_DEFAULT_HEIGHT: f64 = 600.0;
    const TRAY_POPOVER_MIN_HEIGHT: f64 = 416.0;
    const TRAY_POPOVER_MAX_HEIGHT: f64 = 1200.0;
    const TRAY_STAGE_TOP_PADDING: f64 = 16.0;

    /// The tray's right-click menu, also shown from the centred menu bar strip.
    struct TrayMenu(Menu<tauri::Wry>);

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

    fn find_monitor_for_point(
        win: &WebviewWindow,
        point: PhysicalPosition<f64>,
    ) -> Option<tauri::Monitor> {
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

    #[derive(Debug, Clone, Copy, PartialEq)]
    struct LogicalRect {
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    }

    fn compute_tray_popover_position(
        click_pos: (f64, f64),
        tray_rect: LogicalRect,
        win_size: (f64, f64),
        work_area: Option<LogicalRect>,
    ) -> (f64, f64) {
        let win_w = if win_size.0 > 0.0 {
            win_size.0
        } else {
            TRAY_POPOVER_WIDTH
        };
        let win_h = if win_size.1 > 0.0 {
            win_size.1
        } else {
            TRAY_POPOVER_DEFAULT_HEIGHT
        };

        let anchor_center_x = if tray_rect.width > 0.0 {
            tray_rect.x + tray_rect.width / 2.0
        } else {
            click_pos.0
        };
        let anchor_bottom_y = if tray_rect.height > 0.0 {
            tray_rect.y + tray_rect.height
        } else {
            click_pos.1
        };

        let mut x = anchor_center_x - win_w / 2.0;
        let mut y = anchor_bottom_y + 6.0 - TRAY_STAGE_TOP_PADDING;

        if let Some(work) = work_area {
            let min_x = work.x + 8.0;
            let max_x = (work.x + work.width - win_w - 8.0).max(min_x);
            let min_y = work.y;
            let max_y = (work.y + work.height - win_h - 8.0).max(min_y);
            x = x.clamp(min_x, max_x);
            y = y.clamp(min_y, max_y);
        }

        (x, y)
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

        let click_logical = click_pos.to_logical::<f64>(scale);
        let icon_pos = rect.position.to_logical::<f64>(scale);
        let icon_size = rect.size.to_logical::<f64>(scale);
        let win_size = win
            .outer_size()
            .map(|s| s.to_logical::<f64>(scale))
            .unwrap_or_else(|_| {
                tauri::LogicalSize::new(TRAY_POPOVER_WIDTH, TRAY_POPOVER_DEFAULT_HEIGHT)
            });

        let work_area = monitor.map(|m| {
            let work_pos = m.work_area().position.to_logical::<f64>(scale);
            let work_size = m.work_area().size.to_logical::<f64>(scale);
            LogicalRect {
                x: work_pos.x,
                y: work_pos.y,
                width: work_size.width,
                height: work_size.height,
            }
        });

        let (x, y) = compute_tray_popover_position(
            (click_logical.x, click_logical.y),
            LogicalRect {
                x: icon_pos.x,
                y: icon_pos.y,
                width: icon_size.width,
                height: icon_size.height,
            },
            (win_size.width, win_size.height),
            work_area,
        );

        let _ = win.set_position(tauri::LogicalPosition::new(x, y));
    }

    /// Places the popover under the centred menu bar strip.
    fn position_tray_window_under_strip(win: &WebviewWindow, anchor: tray_center::StripAnchor) {
        let to_logical_rect = |r: tray_center::ScreenRect| LogicalRect {
            x: r.x,
            y: r.y,
            width: r.width,
            height: r.height,
        };
        let height = win
            .outer_size()
            .ok()
            .zip(win.scale_factor().ok())
            .map(|(size, scale)| size.to_logical::<f64>(scale).height)
            .unwrap_or(TRAY_POPOVER_DEFAULT_HEIGHT);
        let strip = to_logical_rect(anchor.strip);
        let (x, y) = compute_tray_popover_position(
            (strip.x, strip.y),
            strip,
            (TRAY_POPOVER_WIDTH, height),
            Some(to_logical_rect(anchor.work_area)),
        );
        let _ = win.set_position(tauri::LogicalPosition::new(x, y));
    }

    fn toggle_tray_popover(app: &tauri::AppHandle, place: impl FnOnce(&WebviewWindow)) {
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

        place(&win);
        refresh_macos_tray_window_shadow(&win);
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
            let min_x = work_pos.x + 8.0;
            let max_x = (work_pos.x + work_size.width - TRAY_POPOVER_WIDTH - 8.0).max(min_x);
            let min_y = work_pos.y;
            let max_y = (work_pos.y + work_size.height - clamped - 8.0).max(min_y);
            let clamped_x = pos.x.clamp(min_x, max_x);
            let clamped_y = pos.y.clamp(min_y, max_y);
            if (clamped_x - pos.x).abs() > 0.5 || (clamped_y - pos.y).abs() > 0.5 {
                let _ = win.set_position(tauri::LogicalPosition::new(clamped_x, clamped_y));
            }
        }

        refresh_macos_tray_window_shadow(&win);
    }

    #[tauri::command]
    fn quit_app(app: tauri::AppHandle) {
        tray_clock::shutdown();
        lan_server::shutdown_if_running();
        tweaks::shutdown_keep_awake();
        if let Some(win) = app.get_webview_window("main") {
            main_window_state::save_now(&win);
        }
        app.exit(0);
    }

    #[tauri::command]
    fn get_tray_clock_settings() -> tray_clock::TrayClockSettings {
        tray_clock::current_settings()
    }

    #[tauri::command]
    fn set_tray_clock_settings(
        app: tauri::AppHandle,
        settings: tray_clock::TrayClockSettings,
    ) -> Result<tray_clock::TrayClockSettings, String> {
        tray_clock::apply_settings(&app, settings)
    }

    #[tauri::command]
    fn get_tray_bubble_settings() -> tray_bubbles::TrayBubbleSettings {
        tray_bubbles::current_settings()
    }

    #[tauri::command]
    fn set_tray_bubble_settings(
        app: tauri::AppHandle,
        settings: tray_bubbles::TrayBubbleSettings,
    ) -> Result<tray_bubbles::TrayBubbleSettings, String> {
        tray_bubbles::apply_settings(&app, settings)
    }

    #[tauri::command]
    fn play_tray_bubble_sound(
        app: tauri::AppHandle,
        kind: String,
        preset: Option<tray_bubbles::BubbleSoundPreset>,
        step_index: Option<u32>,
        intensity: Option<f32>,
    ) -> bool {
        tray_bubbles::play_native_sound(
            &app,
            &kind,
            preset,
            step_index.unwrap_or(0),
            intensity.unwrap_or(1.0),
        )
    }

    fn refresh_macos_tray_window_shadow(tray_win: &WebviewWindow) {
        let tray_win_clone = tray_win.clone();
        let _ = tray_win_clone.with_webview(|wv| {
            use objc2_app_kit::NSWindow;
            let ns_window_ptr = wv.ns_window() as *mut NSWindow;
            if let Some(ns_win) = unsafe { ns_window_ptr.as_ref() } {
                ns_win.setHasShadow(false);
                ns_win.invalidateShadow();
            }
        });
    }

    fn configure_macos_transparent_tray_window(tray_win: &WebviewWindow) {
        // Dispatch runtime clear background color so wry sets KVC `drawsBackground = NO`
        // directly on the WKWebView instance and clears `underPageBackgroundColor` (macOS 12+),
        // complementing build-time `WKWebViewConfiguration` settings and `autoplay = true`.
        let _ = tray_win.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));

        let tray_win_clone = tray_win.clone();
        let _ = tray_win_clone.with_webview(|wv| {
            use objc2_app_kit::{NSColor, NSWindow};
            let ns_window_ptr = wv.ns_window() as *mut NSWindow;
            if let Some(ns_win) = unsafe { ns_window_ptr.as_ref() } {
                ns_win.setOpaque(false);
                let clear = NSColor::clearColor();
                ns_win.setBackgroundColor(Some(&clear));
                ns_win.setHasShadow(false);
                ns_win.invalidateShadow();
            }
        });
    }

    pub fn run_macos() {
        let app = tauri::Builder::default()
            .plugin(tauri_plugin_opener::init())
            .plugin(tauri_plugin_dialog::init())
            .setup(|app| {
                if let Some(win) = app.get_webview_window("main") {
                    // Size and place it while still hidden, so it does not jump on screen.
                    main_window_state::apply_initial_frame(&win);
                    let _ = win.show();
                    let _ = win.set_focus();
                }

                // Transparent extended canvas popover window (created hidden, toggled on tray left-click)
                let tray_win = tauri::WebviewWindowBuilder::new(
                    app,
                    "tray",
                    tauri::WebviewUrl::App("index.html".into()),
                )
                .title("OpenBox 快捷面板")
                .inner_size(TRAY_POPOVER_WIDTH, TRAY_POPOVER_DEFAULT_HEIGHT)
                .resizable(false)
                .decorations(false)
                .transparent(true)
                .background_color(tauri::window::Color(0, 0, 0, 0))
                .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
                .initialization_script(
                    "document.documentElement.classList.add('tray-transparent-window');",
                )
                .always_on_top(true)
                .skip_taskbar(true)
                .visible(false)
                .focused(false)
                .shadow(false)
                .visible_on_all_workspaces(true)
                .build()?;

                configure_macos_transparent_tray_window(&tray_win);

                // Right-click context menu on tray icon
                let initial_clock_settings = tray_clock::load_settings();
                let initial_clock_display = tray_clock::build_display_state(
                    &initial_clock_settings,
                    chrono::Utc::now(),
                );

                let open_item = MenuItem::with_id(app, "open", "打开主窗口", true, None::<&str>)?;
                let clock_item = CheckMenuItem::with_id(
                    app,
                    tray_clock::MENU_TOGGLE_BEIJING_CLOCK_ID,
                    tray_clock::MENU_TOGGLE_BEIJING_CLOCK_LABEL,
                    true,
                    initial_clock_settings.show_beijing_clock,
                    None::<&str>,
                )?;
                let sep = PredefinedMenuItem::separator(app)?;
                let quit_item =
                    MenuItem::with_id(app, "quit", "退出 OpenBox", true, None::<&str>)?;
                let menu = Menu::with_items(app, &[&open_item, &clock_item, &sep, &quit_item])?;

                let clock_item_for_menu = clock_item.clone();
                let mut builder = TrayIconBuilder::with_id(tray_clock::TRAY_ICON_ID)
                    .tooltip(&initial_clock_display.tooltip)
                    .menu(&menu)
                    .show_menu_on_left_click(false)
                    .on_menu_event(move |app, event| match event.id.as_ref() {
                        "open" => {
                            if let Some(tray_win) = app.get_webview_window("tray") {
                                let _ = tray_win.hide();
                            }
                            show_main_window(app);
                        }
                        tray_clock::MENU_TOGGLE_BEIJING_CLOCK_ID => {
                            let next_enabled = clock_item_for_menu
                                .is_checked()
                                .unwrap_or_else(|_| !tray_clock::is_enabled());
                            tray_clock::set_enabled(app, next_enabled);
                        }
                        "quit" => {
                            tray_clock::shutdown();
                            lan_server::shutdown_if_running();
                            tweaks::shutdown_keep_awake();
                            if let Some(win) = app.get_webview_window("main") {
                                main_window_state::save_now(&win);
                            }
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
                            toggle_tray_popover(tray.app_handle(), |win| {
                                position_tray_window(win, position, rect)
                            });
                        }
                    });

                if let Some(icon) = app.default_window_icon() {
                    builder = builder.icon(icon.clone());
                }

                let tray = builder.build(app)?;
                app.manage(TrayMenu(menu));
                tray_center::init(
                    app.handle().clone(),
                    tray_center::Handlers {
                        on_click: |app, anchor| {
                            toggle_tray_popover(app, |win| {
                                position_tray_window_under_strip(win, anchor)
                            });
                        },
                        on_right_click: |app| {
                            if let Some(win) = app.get_webview_window("tray") {
                                let _ = win.hide();
                                let _ = win.popup_menu(&app.state::<TrayMenu>().0);
                            }
                        },
                    },
                );
                tray_clock::init_and_start(
                    app.handle().clone(),
                    &tray,
                    initial_clock_settings,
                    Some(clock_item),
                );
                Ok(())
            })
            .on_window_event(|window, event| match window.label() {
                "main" => match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        if let Some(win) = window.app_handle().get_webview_window("main") {
                            main_window_state::save_now(&win);
                        }
                        let _ = window.hide();
                        api.prevent_close();
                    }
                    WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                        if let Some(win) = window.app_handle().get_webview_window("main") {
                            main_window_state::schedule_save(&win);
                        }
                    }
                    _ => {}
                },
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
                get_tray_clock_settings,
                set_tray_clock_settings,
                get_tray_bubble_settings,
                set_tray_bubble_settings,
                play_tray_bubble_sound,
                mobile_client::get_app_runtime_platform,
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
                lan_server::create_pairing_session,
                lan_server::create_account_sync_session,
                lan_server::list_paired_devices,
                lan_server::revoke_paired_device,
                tweaks::get_mac_tweaks,
                tweaks::set_mac_tweak,
                tweaks::get_keep_awake_status,
                tweaks::set_keep_awake,
                tweaks::scan_quarantined_apps,
                tweaks::remove_app_quarantine,
                tweaks::resolve_app_bundle_by_name,
                tweaks::open_system_pane,
                disk_usage::scan_disk_usage,
                disk_usage::load_disk_report,
                disk_usage::set_disk_baseline,
                disk_usage::import_disk_baseline,
                disk_usage::run_disk_cleanup,
                disk_usage::reveal_disk_path,
                disk_usage::open_disk_snapshot_dir,
                disk_usage::list_disk_snapshots,
                disk_usage::delete_disk_snapshot,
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
                google::get_cached_google_calendars,
                google::scan_google_drives,
                google::sync_profile_google_drive,
            ])
            .build(tauri::generate_context!())
            .expect("error while building OpenBox");

        app.run(|app_handle, event| match event {
            tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit => {
                tray_clock::shutdown();
                lan_server::shutdown_if_running();
                tweaks::shutdown_keep_awake();
            }
            tauri::RunEvent::Reopen { .. } => {
                show_main_window(app_handle);
            }
            _ => {
                let _ = &app_handle;
            }
        });
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn centers_popover_under_wider_tray_item() {
            let work = LogicalRect {
                x: 0.0,
                y: 25.0,
                width: 1440.0,
                height: 875.0,
            };
            let tray_rect = LogicalRect {
                x: 900.0,
                y: 0.0,
                width: 71.0,
                height: 24.0,
            };
            let (x, y) = compute_tray_popover_position(
                (920.0, 12.0),
                tray_rect,
                (TRAY_POPOVER_WIDTH, TRAY_POPOVER_DEFAULT_HEIGHT),
                Some(work),
            );
            // center = 935.5, left = 935.5 - 350 = 585.5
            assert_eq!(x, 585.5);
            // 24 + 6 - 16 = 14 clamped to work.y = 25.0
            assert_eq!(y, 25.0);
        }

        #[test]
        fn clamps_popover_within_right_and_left_screen_edges() {
            let work = LogicalRect {
                x: 0.0,
                y: 25.0,
                width: 1440.0,
                height: 875.0,
            };
            // Wide item near right edge would clip outer bubbles without clamping the extended canvas
            let right_tray = LogicalRect {
                x: 1360.0,
                y: 0.0,
                width: 71.0,
                height: 24.0,
            };
            let (rx, ry) = compute_tray_popover_position(
                (1380.0, 12.0),
                right_tray,
                (TRAY_POPOVER_WIDTH, TRAY_POPOVER_DEFAULT_HEIGHT),
                Some(work),
            );
            assert_eq!(rx, 1440.0 - TRAY_POPOVER_WIDTH - 8.0);
            assert_eq!(ry, 25.0);

            // Item near left edge clamps to min_x = work.x + 8.0
            let left_tray = LogicalRect {
                x: 20.0,
                y: 0.0,
                width: 71.0,
                height: 24.0,
            };
            let (lx, _) = compute_tray_popover_position(
                (40.0, 12.0),
                left_tray,
                (TRAY_POPOVER_WIDTH, TRAY_POPOVER_DEFAULT_HEIGHT),
                Some(work),
            );
            assert_eq!(lx, 8.0);
        }

        #[test]
        fn supports_secondary_monitor_work_area_and_zero_rect_fallback() {
            let secondary_work = LogicalRect {
                x: 1440.0,
                y: 25.0,
                width: 1280.0,
                height: 775.0,
            };
            let tray_rect = LogicalRect {
                x: 2640.0,
                y: 0.0,
                width: 71.0,
                height: 24.0,
            };
            let (sx, sy) = compute_tray_popover_position(
                (2650.0, 12.0),
                tray_rect,
                (TRAY_POPOVER_WIDTH, TRAY_POPOVER_DEFAULT_HEIGHT),
                Some(secondary_work),
            );
            // max_x = 1440 + 1280 - 700 - 8 = 2012.0
            assert_eq!(sx, 2012.0);
            assert_eq!(sy, 25.0);

            // Zero-size rect falls back to click position
            let zero_rect = LogicalRect {
                x: 0.0,
                y: 0.0,
                width: 0.0,
                height: 0.0,
            };
            let (fx, fy) = compute_tray_popover_position(
                (2000.0, 18.0),
                zero_rect,
                (TRAY_POPOVER_WIDTH, TRAY_POPOVER_DEFAULT_HEIGHT),
                Some(secondary_work),
            );
            assert_eq!(fx, 2000.0 - TRAY_POPOVER_WIDTH / 2.0);
            assert_eq!(fy, 25.0);
        }

        #[test]
        fn centers_and_clamps_popover_for_extra_wide_clock_status_item() {
            let work = LogicalRect {
                x: 0.0,
                y: 25.0,
                width: 1440.0,
                height: 875.0,
            };
            // Extra-wide status item such as `12/07 周一 13:22:08 [Icon]`
            let wide_tray = LogicalRect {
                x: 820.0,
                y: 0.0,
                width: 168.0,
                height: 24.0,
            };
            let (cx, cy) = compute_tray_popover_position(
                (840.0, 12.0),
                wide_tray,
                (TRAY_POPOVER_WIDTH, TRAY_POPOVER_DEFAULT_HEIGHT),
                Some(work),
            );
            // center = 820 + 84 = 904, left = 904 - 350 = 554.0
            assert_eq!(cx, 554.0);
            assert_eq!(cy, 25.0);

            // Extra-wide item positioned near right edge must stay within screen margin
            let right_wide_tray = LogicalRect {
                x: 1260.0,
                y: 0.0,
                width: 168.0,
                height: 24.0,
            };
            let (rx, ry) = compute_tray_popover_position(
                (1300.0, 12.0),
                right_wide_tray,
                (TRAY_POPOVER_WIDTH, TRAY_POPOVER_DEFAULT_HEIGHT),
                Some(work),
            );
            assert_eq!(rx, 1440.0 - TRAY_POPOVER_WIDTH - 8.0);
            assert_eq!(ry, 25.0);
        }
    }
}

#[cfg(target_os = "windows")]
mod windows_app {
    use crate::commands::{google, lan_server, mobile_client, proxy, windows_prefs, winget};
    use crate::windows_tray_geom::{compute_windows_tray_popover_position, TrayRect};
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};
    use tauri::{
        menu::{Menu, MenuItem, PredefinedMenuItem},
        tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
        Emitter, Manager, PhysicalPosition, WebviewWindow, WindowEvent,
    };

    const TRAY_POPOVER_WIDTH: f64 = 380.0;
    const TRAY_POPOVER_HEIGHT: f64 = 560.0;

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

    fn position_tray_window(win: &WebviewWindow, click_pos: PhysicalPosition<f64>, rect: tauri::Rect) {
        let monitor = win
            .current_monitor()
            .ok()
            .flatten()
            .or_else(|| win.primary_monitor().ok().flatten());
        let scale = monitor
            .as_ref()
            .map(|item| item.scale_factor())
            .filter(|scale| *scale > 0.0)
            .unwrap_or(1.0);
        let click_logical = click_pos.to_logical::<f64>(scale);
        let icon_pos = rect.position.to_logical::<f64>(scale);
        let icon_size = rect.size.to_logical::<f64>(scale);
        let work_area = monitor.map(|item| {
            let work_pos = item.work_area().position.to_logical::<f64>(scale);
            let work_size = item.work_area().size.to_logical::<f64>(scale);
            TrayRect {
                x: work_pos.x,
                y: work_pos.y,
                width: work_size.width,
                height: work_size.height,
            }
        });
        let (x, y) = compute_windows_tray_popover_position(
            (click_logical.x, click_logical.y),
            TrayRect {
                x: icon_pos.x,
                y: icon_pos.y,
                width: icon_size.width,
                height: icon_size.height,
            },
            (TRAY_POPOVER_WIDTH, TRAY_POPOVER_HEIGHT),
            work_area,
        );
        let _ = win.set_position(tauri::LogicalPosition::new(x, y));
    }

    fn toggle_tray_popover(app: &tauri::AppHandle, click_pos: PhysicalPosition<f64>, rect: tauri::Rect) {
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
    fn quit_app(app: tauri::AppHandle) {
        lan_server::shutdown_if_running();
        app.exit(0);
    }

    /// Same OpenBox desktop shell. W3 adds in-app LAN acceleration, the LAN file
    /// service, the tray quick panel, and the Windows settings those panels use.
    /// Dock, Finder, Gatekeeper, and scroll direction stay on macOS.
    pub fn run_windows() {
        tauri::Builder::default()
            .plugin(tauri_plugin_opener::init())
            .plugin(tauri_plugin_dialog::init())
            .setup(|app| {
                if let Ok(data_dir) = app.path().app_data_dir() {
                    let _ = std::fs::create_dir_all(&data_dir);
                    google::storage::set_storage_dir(data_dir.clone());
                    proxy::set_proxy_data_dir(data_dir.clone());
                    lan_server::set_lan_data_dir(data_dir.clone());
                    windows_prefs::set_prefs_dir(data_dir);
                }
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.show();
                    let _ = win.set_focus();
                }

                let tray_win = tauri::WebviewWindowBuilder::new(
                    app,
                    "tray",
                    tauri::WebviewUrl::App("index.html".into()),
                )
                .title("OpenBox 快捷面板")
                .inner_size(TRAY_POPOVER_WIDTH, TRAY_POPOVER_HEIGHT)
                .resizable(false)
                .decorations(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .visible(false)
                .focused(false)
                .build()?;

                let _ = tray_win;

                let open_item = MenuItem::with_id(app, "open", "打开主窗口", true, None::<&str>)?;
                let sep = PredefinedMenuItem::separator(app)?;
                let quit_item = MenuItem::with_id(app, "quit", "退出 OpenBox", true, None::<&str>)?;
                let menu = Menu::with_items(app, &[&open_item, &sep, &quit_item])?;
                let mut builder = TrayIconBuilder::with_id("openbox-tray")
                    .tooltip("OpenBox")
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
                builder.build(app)?;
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
                quit_app,
                mobile_client::get_app_runtime_platform,
                windows_prefs::get_autostart_enabled,
                windows_prefs::set_autostart_enabled,
                windows_prefs::get_install_concurrency,
                windows_prefs::set_install_concurrency,
                winget::get_winget_status,
                winget::open_app_installer,
                winget::search_winget_catalog,
                winget::list_installed_winget,
                winget::install_app,
                winget::upgrade_app,
                winget::uninstall_app,
                winget::cancel_install_task,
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
                lan_server::create_pairing_session,
                lan_server::create_account_sync_session,
                lan_server::list_paired_devices,
                lan_server::revoke_paired_device,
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
                google::get_cached_google_calendars,
            ])
            .build(tauri::generate_context!())
            .expect("error while building OpenBox on Windows")
            .run(|_app, event| {
                if let tauri::RunEvent::Exit = event {
                    lan_server::shutdown_if_running();
                }
            });
    }
}

#[cfg(target_os = "android")]
struct AndroidKeystoreMasterKeyStore {
    app: tauri::AppHandle,
}

#[cfg(target_os = "android")]
impl commands::google::storage::MasterKeyStore for AndroidKeystoreMasterKeyStore {
    fn get_or_create_master_key(&self) -> Result<[u8; 32], String> {
        use tauri_plugin_openbox_keystore::OpenboxKeystoreExt;
        self.app.openbox_keystore().get_or_create_master_key()
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn run_mobile() {
    use tauri::Manager;

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init());

    #[cfg(any(target_os = "android", target_os = "ios"))]
    let builder = builder.plugin(tauri_plugin_barcode_scanner::init());

    #[cfg(target_os = "android")]
    let builder = builder
        .plugin(tauri_plugin_openbox_keystore::init())
        .plugin(tauri_plugin_openbox_android::init());

    builder
        .setup(|app| {
            if let Ok(data_dir) = app.path().app_data_dir() {
                commands::google::storage::set_storage_dir(data_dir.clone());
                commands::proxy::set_proxy_data_dir(data_dir);
            }
            #[cfg(target_os = "android")]
            {
                commands::google::storage::register_master_key_store(std::sync::Arc::new(
                    AndroidKeystoreMasterKeyStore {
                        app: app.handle().clone(),
                    },
                ));
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            mobile_client::get_app_runtime_platform,
            mobile_client::mobile_get_paired_mac,
            mobile_client::mobile_pair_with_mac,
            mobile_client::mobile_unpair_mac,
            mobile_client::mobile_check_mac_status,
            mobile_client::mobile_discover_and_reconnect,
            mobile_client::mobile_get_settings,
            mobile_client::mobile_update_settings,
            mobile_client::mobile_get_pending_share,
            mobile_client::mobile_clear_pending_share,
            mobile_client::mobile_get_biometric_capability,
            mobile_client::mobile_authenticate_biometric,
            mobile_client::mobile_set_privacy_screen,
            mobile_client::mobile_set_keep_screen_on,
            mobile_client::mobile_scan_qr,
            mobile_client::mobile_sync_accounts_by_qr,
            mobile_client::mobile_sync_accounts_by_code,
            mobile_client::mobile_get_sync_state,
            mobile_client::mobile_list_files,
            mobile_client::mobile_fetch_file_preview,
            mobile_client::mobile_download_file,
            mobile_client::mobile_upload_file,
            mobile_client::mobile_get_notes,
            mobile_client::mobile_send_note,
            google::list_google_accounts,
            google::get_totp_codes,
            google::fetch_gmail_inbox,
            google::fetch_google_calendars,
            google::get_cached_google_calendars,
            proxy::get_proxy_config,
            proxy::set_proxy_config,
            proxy::test_proxy,
        ])
        .run(tauri::generate_context!())
        .expect("error while running OpenBox companion");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "macos")]
    macos_app::run_macos();

    #[cfg(target_os = "windows")]
    windows_app::run_windows();

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    run_mobile();
}
