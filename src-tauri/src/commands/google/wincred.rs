//! Windows Credential Manager store for the Google vault master key.
//!
//! This is the Windows counterpart of the macOS keychain item
//! `com.starbycove.openbox.google` / `vault-master-key`. The 32-byte key is the
//! credential blob. Callers must not log that blob, and this module never
//! formats it into an error string.

use super::storage::{master_key_from_credential_blob, MasterKeyStore};
use ring::rand::{SecureRandom, SystemRandom};
use std::os::windows::ffi::OsStrExt;
use windows_sys::Win32::Foundation::{GetLastError, ERROR_NOT_FOUND};
use windows_sys::Win32::Security::Credentials::{
    CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
};

const TARGET_NAME: &str = "com.starbycove.openbox.google:vault-master-key";
const USER_NAME: &str = "vault-master-key";

fn wide_null(value: &str) -> Vec<u16> {
    std::ffi::OsStr::new(value)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

fn read_master_key() -> Result<Option<[u8; 32]>, String> {
    let target = wide_null(TARGET_NAME);
    let mut credential: *mut CREDENTIALW = std::ptr::null_mut();
    let ok = unsafe {
        CredReadW(
            target.as_ptr(),
            CRED_TYPE_GENERIC,
            0,
            &mut credential,
        )
    };
    if ok == 0 {
        let code = unsafe { GetLastError() };
        if code == ERROR_NOT_FOUND {
            return Ok(None);
        }
        return Err(format!(
            "读取 Windows 凭据管理器主密钥失败（错误码 {code}），已阻止重新生成密钥以保护现有凭据"
        ));
    }
    if credential.is_null() {
        return Err("Windows 凭据管理器没有返回主密钥，已阻止重新生成密钥".to_string());
    }
    let result = unsafe {
        let blob_len = (*credential).CredentialBlobSize as usize;
        let blob_ptr = (*credential).CredentialBlob;
        let copied = if blob_ptr.is_null() {
            Err(format!(
                "Windows 凭据管理器里的主密钥长度异常 ({blob_len})，已阻止重新生成密钥"
            ))
        } else {
            let bytes = std::slice::from_raw_parts(blob_ptr, blob_len);
            master_key_from_credential_blob(bytes).map_err(|err| {
                format!("{err}，已阻止重新生成密钥以保护现有凭据")
            })
        };
        CredFree(credential.cast());
        copied
    };
    result.map(Some)
}

fn write_master_key(key: &[u8; 32]) -> Result<(), String> {
    let mut target = wide_null(TARGET_NAME);
    let mut user = wide_null(USER_NAME);
    let mut blob = *key;
    let mut credential = CREDENTIALW::default();
    credential.Type = CRED_TYPE_GENERIC;
    credential.TargetName = target.as_mut_ptr();
    credential.UserName = user.as_mut_ptr();
    credential.CredentialBlobSize = blob.len() as u32;
    credential.CredentialBlob = blob.as_mut_ptr();
    credential.Persist = CRED_PERSIST_LOCAL_MACHINE;
    let ok = unsafe { CredWriteW(&credential, 0) };
    if ok == 0 {
        let code = unsafe { GetLastError() };
        return Err(format!("写入 Windows 凭据管理器主密钥失败（错误码 {code}）"));
    }
    Ok(())
}

#[derive(Debug, Default)]
pub struct WindowsCredentialStore;

impl MasterKeyStore for WindowsCredentialStore {
    fn get_or_create_master_key(&self) -> Result<[u8; 32], String> {
        if let Some(existing) = read_master_key()? {
            return Ok(existing);
        }
        let rng = SystemRandom::new();
        let mut generated = [0u8; 32];
        rng.fill(&mut generated)
            .map_err(|_| "生成主密钥随机数失败".to_string())?;
        write_master_key(&generated)?;
        match read_master_key()? {
            Some(stored) if stored == generated => Ok(stored),
            Some(_) => Err(
                "写入 Windows 凭据管理器后读回的主密钥不一致，已停止以免覆盖现有凭据".to_string(),
            ),
            None => Err("写入 Windows 凭据管理器后无法读回主密钥".to_string()),
        }
    }
}
