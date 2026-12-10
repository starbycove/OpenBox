pub mod calendar;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod chrome;
#[cfg(target_os = "macos")]
pub mod drive;
pub mod imap;
pub mod storage;
pub mod totp;
#[cfg(target_os = "windows")]
pub mod wincred;

/// Shared blocking-pool helper used by both desktop and mobile Google commands.
async fn run_blocking<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| format!("后台任务异常退出: {e}"))?
}

mod shared_commands {
    use super::calendar::{
        fetch_google_calendars_impl, get_cached_google_calendars_impl, test_calendar_ics_impl,
        CachedCalendarResult, CalendarFetchResult, CalendarTestResult,
    };
    use super::imap::{fetch_gmail_inbox_impl, test_gmail_imap_impl, GmailFetchResult, ImapTestResult};
    use super::run_blocking;
    use super::storage::{list_google_accounts_impl, GoogleAccountView};
    use super::totp::{get_totp_codes_impl, TotpCodeView};

    #[tauri::command]
    pub async fn list_google_accounts() -> Result<Vec<GoogleAccountView>, String> {
        run_blocking(list_google_accounts_impl).await
    }

    #[tauri::command]
    pub async fn get_totp_codes() -> Result<Vec<TotpCodeView>, String> {
        run_blocking(get_totp_codes_impl).await
    }

    #[tauri::command]
    pub async fn test_gmail_imap(
        account_id: Option<String>,
        email: Option<String>,
        app_password: Option<String>,
    ) -> Result<ImapTestResult, String> {
        test_gmail_imap_impl(account_id, email, app_password).await
    }

    #[tauri::command]
    pub async fn fetch_gmail_inbox(
        limit_per_account: Option<u32>,
    ) -> Result<GmailFetchResult, String> {
        fetch_gmail_inbox_impl(limit_per_account).await
    }

    #[tauri::command]
    pub async fn test_calendar_ics(
        account_id: Option<String>,
        ics_url: Option<String>,
    ) -> Result<CalendarTestResult, String> {
        test_calendar_ics_impl(account_id, ics_url).await
    }

    #[tauri::command]
    pub async fn fetch_google_calendars(
        days_ahead: Option<i64>,
    ) -> Result<CalendarFetchResult, String> {
        fetch_google_calendars_impl(days_ahead).await
    }

    #[tauri::command]
    pub async fn get_cached_google_calendars() -> Result<CachedCalendarResult, String> {
        run_blocking(get_cached_google_calendars_impl).await
    }
}

pub use shared_commands::*;

#[cfg(any(target_os = "macos", target_os = "windows"))]
mod desktop_commands {
    use super::chrome::{
        get_chrome_picker_default_dir_impl, open_in_chrome_profile_impl, scan_chrome_profiles_impl,
        ChromeProfileInfo,
    };
    #[cfg(target_os = "macos")]
    use super::drive::{scan_google_drives_impl, sync_profile_google_drive_impl, LocalGoogleDrive};
    use super::run_blocking;
    use super::storage::{
        delete_google_account_impl, reorder_google_accounts_impl, save_google_account_impl,
        sync_google_accounts_from_chrome_impl, sync_google_accounts_from_chrome_path_impl,
        ChromeSyncResult, GoogleAccountView, SaveGoogleAccountInput,
    };
    #[cfg(target_os = "macos")]
    use crate::models::OpenBoxProfile;

    #[tauri::command]
    pub async fn sync_google_accounts_from_chrome() -> Result<ChromeSyncResult, String> {
        run_blocking(sync_google_accounts_from_chrome_impl).await
    }

    #[tauri::command]
    pub async fn sync_google_accounts_from_chrome_path(
        path: String,
    ) -> Result<ChromeSyncResult, String> {
        run_blocking(move || sync_google_accounts_from_chrome_path_impl(&path)).await
    }

    #[tauri::command]
    pub async fn get_chrome_picker_default_dir() -> Result<String, String> {
        Ok(get_chrome_picker_default_dir_impl())
    }

    #[tauri::command]
    pub async fn save_google_account(
        input: SaveGoogleAccountInput,
    ) -> Result<GoogleAccountView, String> {
        run_blocking(move || save_google_account_impl(input)).await
    }

    #[tauri::command]
    pub async fn delete_google_account(id: String) -> Result<(), String> {
        run_blocking(move || delete_google_account_impl(&id)).await
    }

    #[tauri::command]
    pub async fn reorder_google_accounts(
        ordered_ids: Vec<String>,
    ) -> Result<Vec<GoogleAccountView>, String> {
        run_blocking(move || reorder_google_accounts_impl(ordered_ids)).await
    }

    #[tauri::command]
    pub async fn scan_chrome_profiles() -> Result<Vec<ChromeProfileInfo>, String> {
        run_blocking(scan_chrome_profiles_impl).await
    }

    #[tauri::command]
    pub async fn open_in_chrome_profile(profile_dir: String, url: String) -> Result<(), String> {
        run_blocking(move || open_in_chrome_profile_impl(&profile_dir, &url)).await
    }

    #[cfg(target_os = "macos")]
    #[tauri::command]
    pub async fn scan_google_drives() -> Result<Vec<LocalGoogleDrive>, String> {
        run_blocking(|| Ok(scan_google_drives_impl())).await
    }

    #[cfg(target_os = "macos")]
    #[tauri::command]
    pub async fn sync_profile_google_drive(
        my_drive_path: String,
        direction: String,
        profile: Option<OpenBoxProfile>,
    ) -> Result<OpenBoxProfile, String> {
        sync_profile_google_drive_impl(my_drive_path, direction, profile).await
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub use desktop_commands::*;
