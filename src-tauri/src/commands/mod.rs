#[cfg(target_os = "macos")]
pub mod catalog;
#[cfg(any(target_os = "macos", test))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub mod disk_usage;
#[cfg(target_os = "macos")]
pub mod dock;
#[cfg(target_os = "macos")]
pub mod env;
pub mod google;
#[cfg(target_os = "macos")]
pub mod installer;
pub mod lan_protocol;
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub mod lan_server;
pub mod mobile_client;
#[cfg(target_os = "macos")]
pub mod profile;
pub mod proxy;
#[cfg(target_os = "macos")]
pub mod tweaks;
#[cfg(target_os = "windows")]
pub mod winget;
#[cfg(any(target_os = "windows", test))]
pub mod winget_parse;
#[cfg(any(target_os = "windows", test))]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub mod windows_prefs;
