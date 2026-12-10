use crate::commands::google::storage::{
    load_accounts, load_accounts_from_dir, load_secrets, load_secrets_from_dir, MasterKeyStore,
};
use chrono::Utc;
use ring::hmac;
use serde::{Deserialize, Serialize};
use std::path::Path;
use url::Url;

#[derive(Debug, Clone)]
pub struct ParsedTotp {
    pub secret_base32: String,
    pub digits: u32,
    pub period: u64,
    pub algorithm: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TotpCodeView {
    pub account_id: String,
    pub code: String,
    pub remaining_seconds: u64,
    pub period: u64,
}

pub fn decode_base32(input: &str) -> Result<Vec<u8>, String> {
    let cleaned: String = input
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-' && *c != '=')
        .map(|c| c.to_ascii_uppercase())
        .collect();

    if cleaned.is_empty() {
        return Err("2FA 密钥不能为空".to_string());
    }

    let mut out = Vec::with_capacity(cleaned.len() * 5 / 8);
    let mut buffer: u32 = 0;
    let mut bits_left: u8 = 0;

    for ch in cleaned.chars() {
        let val: u32 = match ch {
            'A'..='Z' => (ch as u32) - ('A' as u32),
            '2'..='7' => (ch as u32) - ('2' as u32) + 26,
            _ => return Err(format!("Base32 密钥包含无效字符: '{ch}'")),
        };
        buffer = (buffer << 5) | val;
        bits_left += 5;
        if bits_left >= 8 {
            bits_left -= 8;
            out.push(((buffer >> bits_left) & 0xff) as u8);
        }
    }

    if out.is_empty() {
        return Err("2FA 密钥长度过短".to_string());
    }
    Ok(out)
}

pub fn parse_totp_input(raw: &str) -> Result<ParsedTotp, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("请输入 2FA 密钥或 otpauth:// 链接".to_string());
    }

    if trimmed.to_ascii_lowercase().starts_with("otpauth://") {
        let parsed = Url::parse(trimmed).map_err(|e| format!("otpauth 链接格式无效: {e}"))?;
        if parsed.host_str().map(|h| h.eq_ignore_ascii_case("hotp")).unwrap_or(false) {
            return Err("暂仅支持基于时间的 TOTP（otpauth://totp/...）".to_string());
        }

        let mut secret: Option<String> = None;
        let mut digits: u32 = 6;
        let mut period: u64 = 30;
        let mut algorithm = "SHA1".to_string();

        for (k, v) in parsed.query_pairs() {
            match k.to_ascii_lowercase().as_str() {
                "secret" => {
                    let s: String = v
                        .chars()
                        .filter(|c| !c.is_whitespace() && *c != '-' && *c != '=')
                        .map(|c| c.to_ascii_uppercase())
                        .collect();
                    if !s.is_empty() {
                        secret = Some(s);
                    }
                }
                "digits" => {
                    if let Ok(d) = v.parse::<u32>() {
                        if d == 6 || d == 8 {
                            digits = d;
                        }
                    }
                }
                "period" => {
                    if let Ok(p) = v.parse::<u64>() {
                        if (10..=300).contains(&p) {
                            period = p;
                        }
                    }
                }
                "algorithm" => {
                    let alg = v.to_ascii_uppercase();
                    if matches!(alg.as_str(), "SHA1" | "SHA256" | "SHA512") {
                        algorithm = alg;
                    }
                }
                _ => {}
            }
        }

        let secret_base32 = secret.ok_or_else(|| "otpauth 链接缺少 secret 参数".to_string())?;
        decode_base32(&secret_base32)?;
        return Ok(ParsedTotp {
            secret_base32,
            digits,
            period,
            algorithm,
        });
    }

    let secret_base32: String = trimmed
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-' && *c != '=')
        .map(|c| c.to_ascii_uppercase())
        .collect();
    decode_base32(&secret_base32)?;
    Ok(ParsedTotp {
        secret_base32,
        digits: 6,
        period: 30,
        algorithm: "SHA1".to_string(),
    })
}

pub fn compute_totp(
    secret_b32: &str,
    digits: u32,
    period: u64,
    algorithm: &str,
    unix_secs: u64,
) -> Result<String, String> {
    let key_bytes = decode_base32(secret_b32)?;
    let period = period.max(1);
    let digits = if digits == 8 { 8 } else { 6 };
    let counter = unix_secs / period;
    let counter_bytes = counter.to_be_bytes();

    let alg = match algorithm.to_ascii_uppercase().as_str() {
        "SHA256" => hmac::HMAC_SHA256,
        "SHA512" => hmac::HMAC_SHA512,
        _ => hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY,
    };
    let signing_key = hmac::Key::new(alg, &key_bytes);
    let tag = hmac::sign(&signing_key, &counter_bytes);
    let digest = tag.as_ref();

    let offset = (digest[digest.len() - 1] & 0x0f) as usize;
    let bin_code: u32 = (((digest[offset] as u32) & 0x7f) << 24)
        | ((digest[offset + 1] as u32) << 16)
        | ((digest[offset + 2] as u32) << 8)
        | (digest[offset + 3] as u32);

    let modulo = 10u32.pow(digits);
    let otp = bin_code % modulo;
    Ok(format!("{otp:0width$}", width = digits as usize))
}

pub fn compute_totp_codes_for_records(
    accounts: &[crate::commands::google::storage::GoogleAccountRecord],
    secrets: &std::collections::HashMap<String, crate::commands::google::storage::AccountSecret>,
    now_secs: u64,
) -> Vec<TotpCodeView> {
    let mut out = Vec::new();
    for acc in accounts {
        let Some(sec) = secrets.get(&acc.id) else {
            continue;
        };
        let Some(ref secret_b32) = sec.totp_secret else {
            continue;
        };
        let digits = sec.totp_digits.unwrap_or(6);
        let period = sec.totp_period.unwrap_or(30).max(1);
        let algorithm = sec.totp_algorithm.as_deref().unwrap_or("SHA1");

        if let Ok(code) = compute_totp(secret_b32, digits, period, algorithm, now_secs) {
            let elapsed = now_secs % period;
            let remaining = period.saturating_sub(elapsed);
            out.push(TotpCodeView {
                account_id: acc.id.clone(),
                code,
                remaining_seconds: if remaining == 0 { period } else { remaining },
                period,
            });
        }
    }
    out
}

#[allow(dead_code)]
pub fn get_totp_codes_from_dir(
    dir: &Path,
    store: &dyn MasterKeyStore,
    now_secs: u64,
) -> Result<Vec<TotpCodeView>, String> {
    let accounts = load_accounts_from_dir(dir)?;
    if accounts.is_empty() {
        return Ok(Vec::new());
    }
    let secrets = load_secrets_from_dir(dir, store)?;
    Ok(compute_totp_codes_for_records(&accounts, &secrets, now_secs))
}

pub fn get_totp_codes_impl() -> Result<Vec<TotpCodeView>, String> {
    let accounts = load_accounts()?;
    if accounts.is_empty() {
        return Ok(Vec::new());
    }
    let secrets = load_secrets()?;
    let now_secs = Utc::now().timestamp().max(0) as u64;
    Ok(compute_totp_codes_for_records(&accounts, &secrets, now_secs))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_rfc6238_sha1_vector() {
        // RFC 6238 Appendix B test seed: "12345678901234567890" -> Base32: GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ
        let secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
        let code = compute_totp(secret, 8, 30, "SHA1", 59).expect("totp compute");
        assert_eq!(code, "94287082");

        let code2 = compute_totp(secret, 8, 30, "SHA1", 1_111_111_109).expect("totp compute");
        assert_eq!(code2, "07081804");
    }

    #[test]
    fn test_parse_totp_otpauth_and_raw() {
        let parsed = parse_totp_input(
            "otpauth://totp/Google:test%40gmail.com?secret=jbsw-y3dp ehpk3pxp&issuer=Google&digits=6&period=30&algorithm=SHA1",
        )
        .expect("parse otpauth");
        assert_eq!(parsed.secret_base32, "JBSWY3DPEHPK3PXP");
        assert_eq!(parsed.digits, 6);
        assert_eq!(parsed.period, 30);
        assert_eq!(parsed.algorithm, "SHA1");

        let raw = parse_totp_input("jbsw y3dp ehpk 3pxp").expect("parse raw");
        assert_eq!(raw.secret_base32, "JBSWY3DPEHPK3PXP");
        assert_eq!(raw.digits, 6);

        assert!(parse_totp_input("invalid!@#").is_err());
    }

    #[test]
    fn test_offline_totp_from_encrypted_vault_dir() {
        use crate::commands::google::storage::{
            replace_vault_snapshot_in_dir, AccountSecret, GoogleAccountRecord, InMemoryKeyStore,
        };
        use std::collections::HashMap;

        let tmp =
            std::env::temp_dir().join(format!("openbox-totp-offline-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let store = InMemoryKeyStore::new();

        let accounts = vec![GoogleAccountRecord {
            id: "acc-rfc".to_string(),
            email: "rfc@gmail.com".to_string(),
            label: "RFC Test".to_string(),
            tags: Vec::new(),
            color: "#4f5bf0".to_string(),
            chrome_profile_dir: None,
            chrome_profile_name: None,
            avatar_data_url: None,
            recovery_email: None,
            subscription_note: None,
            notes: None,
            custom_links: Vec::new(),
            created_at: "2026-12-09T00:00:00Z".to_string(),
            updated_at: "2026-12-09T00:00:00Z".to_string(),
        }];
        let mut secrets = HashMap::new();
        secrets.insert(
            "acc-rfc".to_string(),
            AccountSecret {
                totp_secret: Some("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ".to_string()),
                totp_digits: Some(8),
                totp_period: Some(30),
                totp_algorithm: Some("SHA1".to_string()),
                imap_app_password: None,
                calendar_ics_url: None,
            },
        );
        replace_vault_snapshot_in_dir(&tmp, &store, &accounts, &secrets).unwrap();

        let codes = get_totp_codes_from_dir(&tmp, &store, 59).unwrap();
        assert_eq!(codes.len(), 1);
        assert_eq!(codes[0].account_id, "acc-rfc");
        assert_eq!(codes[0].code, "94287082");
        assert_eq!(codes[0].remaining_seconds, 1);
        assert_eq!(codes[0].period, 30);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
