//! Advertise `_openbox._tcp.local.` through the Windows DNS Service API.
//!
//! The service type, instance name, and TXT keys (`fp`, `host`, `port`, `v`)
//! stay the same as the macOS `dns-sd` advertisement, so the Android companion
//! can discover a Windows OpenBox without a protocol change.

use std::ffi::c_void;
use std::net::Ipv4Addr;
use std::sync::{Condvar, Mutex};
use std::time::Duration;

use windows_sys::Win32::NetworkManagement::Dns::{
    DnsServiceConstructInstance, DnsServiceDeRegister, DnsServiceFreeInstance, DnsServiceRegister,
    DNS_SERVICE_INSTANCE, DNS_SERVICE_REGISTER_REQUEST,
};

const DNS_REQUEST_PENDING: u32 = 9506;

struct WaitFlag {
    status: Mutex<Option<u32>>,
    cv: Condvar,
}

impl WaitFlag {
    fn new() -> Self {
        Self {
            status: Mutex::new(None),
            cv: Condvar::new(),
        }
    }

    fn signal(&self, status: u32) {
        if let Ok(mut guard) = self.status.lock() {
            *guard = Some(status);
            self.cv.notify_one();
        }
    }

    fn wait_timeout(&self, timeout: Duration) -> Option<u32> {
        let Ok(guard) = self.status.lock() else {
            return None;
        };
        if guard.is_some() {
            return *guard;
        }
        let Ok((guard, _)) = self.cv.wait_timeout(guard, timeout) else {
            return None;
        };
        *guard
    }
}

unsafe extern "system" fn on_dns_complete(
    status: u32,
    ctx: *const c_void,
    _instance: *const DNS_SERVICE_INSTANCE,
) {
    if ctx.is_null() {
        return;
    }
    let flag = unsafe { &*(ctx as *const WaitFlag) };
    flag.signal(status);
}

pub struct Registration {
    instance: *mut DNS_SERVICE_INSTANCE,
}

unsafe impl Send for Registration {}
unsafe impl Sync for Registration {}

impl Registration {
    pub fn start(
        instance_name: &str,
        device_name: &str,
        port: u16,
        txt: &[(String, String)],
    ) -> Result<Self, String> {
        let service = format!("{instance_name}._openbox._tcp.local");
        let host = format!("{}.local", mdns_host_label(device_name));
        let service_w = wide(&service);
        let host_w = wide(&host);
        let key_bufs: Vec<Vec<u16>> = txt.iter().map(|(key, _)| wide(key)).collect();
        let value_bufs: Vec<Vec<u16>> = txt.iter().map(|(_, value)| wide(value)).collect();
        let key_ptrs: Vec<*const u16> = key_bufs.iter().map(|buf| buf.as_ptr()).collect();
        let value_ptrs: Vec<*const u16> = value_bufs.iter().map(|buf| buf.as_ptr()).collect();
        let mut addresses = local_ipv4_dwords();
        let address_ptr = if addresses.is_empty() {
            std::ptr::null()
        } else {
            addresses.as_ptr()
        };

        let instance = unsafe {
            DnsServiceConstructInstance(
                service_w.as_ptr(),
                host_w.as_ptr(),
                address_ptr,
                std::ptr::null(),
                port,
                0,
                0,
                txt.len() as u32,
                if key_ptrs.is_empty() {
                    std::ptr::null()
                } else {
                    key_ptrs.as_ptr()
                },
                if value_ptrs.is_empty() {
                    std::ptr::null()
                } else {
                    value_ptrs.as_ptr()
                },
            )
        };
        if instance.is_null() {
            return Err("Windows 无法构造局域网服务广播".to_string());
        }

        let flag = Box::new(WaitFlag::new());
        let mut request = DNS_SERVICE_REGISTER_REQUEST {
            Version: 1,
            InterfaceIndex: 0,
            pServiceInstance: instance,
            pRegisterCompletionCallback: Some(on_dns_complete),
            pQueryContext: &*flag as *const WaitFlag as *mut c_void,
            hCredentials: std::ptr::null_mut(),
            unicastEnabled: 0,
        };
        let rc = unsafe { DnsServiceRegister(&request, std::ptr::null_mut()) };
        let _ = &mut request;
        if rc != 0 && rc != DNS_REQUEST_PENDING {
            unsafe { DnsServiceFreeInstance(instance) };
            return Err(format!("注册局域网服务广播失败（{rc}）"));
        }
        match flag.wait_timeout(Duration::from_secs(3)) {
            Some(0) => {}
            Some(code) => {
                unsafe { DnsServiceFreeInstance(instance) };
                return Err(format!("局域网服务广播失败（{code}）"));
            }
            None => {
                // The callback may still be in flight. Keep the flag allocated.
                std::mem::forget(flag);
            }
        }
        Ok(Self { instance })
    }

    pub fn stop(&mut self) {
        let instance = std::mem::replace(&mut self.instance, std::ptr::null_mut());
        if instance.is_null() {
            return;
        }
        let flag = Box::new(WaitFlag::new());
        let request = DNS_SERVICE_REGISTER_REQUEST {
            Version: 1,
            InterfaceIndex: 0,
            pServiceInstance: instance,
            pRegisterCompletionCallback: Some(on_dns_complete),
            pQueryContext: &*flag as *const WaitFlag as *mut c_void,
            hCredentials: std::ptr::null_mut(),
            unicastEnabled: 0,
        };
        let rc = unsafe { DnsServiceDeRegister(&request, std::ptr::null_mut()) };
        if rc == 0 || rc == DNS_REQUEST_PENDING {
            if flag.wait_timeout(Duration::from_secs(2)).is_some() {
                unsafe { DnsServiceFreeInstance(instance) };
            } else {
                std::mem::forget(flag);
            }
        } else {
            unsafe { DnsServiceFreeInstance(instance) };
        }
    }
}

impl Drop for Registration {
    fn drop(&mut self) {
        self.stop();
    }
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

pub fn mdns_host_label(name: &str) -> String {
    let mut label = String::new();
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' {
            label.push(ch);
        }
    }
    let label = label.trim_matches('-');
    if label.is_empty() {
        "OpenBox".to_string()
    } else {
        label.chars().take(40).collect()
    }
}

fn local_ipv4_dwords() -> Vec<u32> {
    let output = match std::process::Command::new("ipconfig").output() {
        Ok(output) if output.status.success() => output,
        _ => return Vec::new(),
    };
    let text = String::from_utf8_lossy(&output.stdout);
    let mut addresses: Vec<u32> = crate::commands::proxy::parse_ipconfig_ipv4(&text)
        .into_iter()
        .take(8)
        .map(|ip: Ipv4Addr| u32::from(ip).to_be())
        .filter(|value| *value != 0)
        .collect();
    if !addresses.is_empty() {
        addresses.push(0);
    }
    addresses
}
