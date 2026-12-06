pub mod calendar;
pub mod chrome;
pub mod drive;
pub mod imap;
pub mod storage;
pub mod totp;

use crate::models::OpenBoxProfile;
use calendar::{
    fetch_google_calendars_impl, test_calendar_ics_impl, CalendarFetchResult, CalendarTestResult,
};
use chrome::{
    get_chrome_picker_default_dir_impl, open_in_chrome_profile_impl, scan_chrome_profiles_impl,
    ChromeProfileInfo,
};
use drive::{scan_google_drives_impl, sync_profile_google_drive_impl, LocalGoogleDrive};
use imap::{fetch_gmail_inbox_impl, test_gmail_imap_impl, GmailFetchResult, ImapTestResult};
use storage::{
    delete_google_account_impl, list_google_accounts_impl, reorder_google_accounts_impl,
    save_google_account_impl, sync_google_accounts_from_chrome_impl,
    sync_google_accounts_from_chrome_path_impl, ChromeSyncResult, GoogleAccountView,
    SaveGoogleAccountInput,
};
use totp::{get_totp_codes_impl, TotpCodeView};

#[tauri::command]
pub async fn list_google_accounts() -> Result<Vec<GoogleAccountView>, String> {
    list_google_accounts_impl()
}

#[tauri::command]
pub async fn sync_google_accounts_from_chrome() -> Result<ChromeSyncResult, String> {
    sync_google_accounts_from_chrome_impl()
}

#[tauri::command]
pub async fn sync_google_accounts_from_chrome_path(path: String) -> Result<ChromeSyncResult, String> {
    sync_google_accounts_from_chrome_path_impl(&path)
}

#[tauri::command]
pub async fn get_chrome_picker_default_dir() -> Result<String, String> {
    Ok(get_chrome_picker_default_dir_impl())
}

#[tauri::command]
pub async fn save_google_account(
    input: SaveGoogleAccountInput,
) -> Result<GoogleAccountView, String> {
    save_google_account_impl(input)
}

#[tauri::command]
pub async fn delete_google_account(id: String) -> Result<(), String> {
    delete_google_account_impl(&id)
}

#[tauri::command]
pub async fn reorder_google_accounts(
    ordered_ids: Vec<String>,
) -> Result<Vec<GoogleAccountView>, String> {
    reorder_google_accounts_impl(ordered_ids)
}

#[tauri::command]
pub async fn scan_chrome_profiles() -> Result<Vec<ChromeProfileInfo>, String> {
    scan_chrome_profiles_impl()
}

#[tauri::command]
pub async fn open_in_chrome_profile(profile_dir: String, url: String) -> Result<(), String> {
    open_in_chrome_profile_impl(&profile_dir, &url)
}

#[tauri::command]
pub async fn get_totp_codes() -> Result<Vec<TotpCodeView>, String> {
    get_totp_codes_impl()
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
pub async fn fetch_gmail_inbox(limit_per_account: Option<u32>) -> Result<GmailFetchResult, String> {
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
pub async fn fetch_google_calendars(days_ahead: Option<i64>) -> Result<CalendarFetchResult, String> {
    fetch_google_calendars_impl(days_ahead).await
}

#[tauri::command]
pub async fn scan_google_drives() -> Result<Vec<LocalGoogleDrive>, String> {
    Ok(scan_google_drives_impl())
}

#[tauri::command]
pub async fn sync_profile_google_drive(
    my_drive_path: String,
    direction: String,
    profile: Option<OpenBoxProfile>,
) -> Result<OpenBoxProfile, String> {
    sync_profile_google_drive_impl(my_drive_path, direction, profile).await
}
