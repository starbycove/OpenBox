use crate::commands::google::storage::{load_accounts, load_secrets};
use crate::commands::proxy::{active_proxy_url, describe_active_proxy};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use chrono::{DateTime, Utc};
use futures_util::future::join_all;
use rustls::ClientConfig;
use rustls_pki_types::ServerName;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use url::Url;

const GMAIL_IMAP_HOST: &str = "imap.gmail.com";
const GMAIL_IMAP_PORT: u16 = 993;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MailSummary {
    pub account_id: String,
    pub account_email: String,
    pub account_label: String,
    pub account_color: String,
    pub chrome_profile_dir: Option<String>,
    pub uid: u64,
    pub from: String,
    pub subject: String,
    pub date_iso: String,
    pub unread: bool,
    pub snippet: String,
    pub extracted_code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountInboxStatus {
    pub account_id: String,
    pub email: String,
    pub label: String,
    pub unread_count: u32,
    pub total_messages: u32,
    pub error: Option<String>,
    pub fetched_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GmailFetchResult {
    pub statuses: Vec<AccountInboxStatus>,
    pub messages: Vec<MailSummary>,
    pub verification_codes: Vec<MailSummary>,
    pub proxy_used: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImapTestResult {
    pub ok: bool,
    pub unread_count: u32,
    pub total_messages: u32,
    pub proxy_used: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ImapPart {
    Text(String),
    Literal(Vec<u8>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImapRecord {
    pub parts: Vec<ImapPart>,
}

impl ImapRecord {
    fn full_text(&self) -> String {
        let mut s = String::new();
        for p in &self.parts {
            if let ImapPart::Text(t) = p {
                s.push_str(t);
            }
        }
        s
    }
}

async fn read_http_headers_exact(stream: &mut TcpStream) -> Result<String, String> {
    let mut buf = Vec::with_capacity(512);
    let mut byte = [0u8; 1];
    loop {
        let n = stream
            .read(&mut byte)
            .await
            .map_err(|e| format!("读取代理响应失败: {e}"))?;
        if n == 0 {
            return Err("代理服务器提前关闭连接".to_string());
        }
        buf.push(byte[0]);
        if buf.len() >= 4 && &buf[buf.len() - 4..] == b"\r\n\r\n" {
            break;
        }
        if buf.len() > 16 * 1024 {
            return Err("代理响应头过长".to_string());
        }
    }
    Ok(String::from_utf8_lossy(&buf).to_string())
}

async fn connect_via_http_proxy(
    proxy_url: &Url,
    target_host: &str,
    target_port: u16,
) -> Result<TcpStream, String> {
    let host = proxy_url
        .host_str()
        .ok_or_else(|| "HTTP 代理地址缺少主机名".to_string())?;
    let port = proxy_url.port_or_known_default().unwrap_or(8080);

    let mut stream = TcpStream::connect((host, port))
        .await
        .map_err(|e| format!("连接代理服务器 {host}:{port} 失败: {e}"))?;

    let mut req = format!(
        "CONNECT {target_host}:{target_port} HTTP/1.1\r\nHost: {target_host}:{target_port}\r\nProxy-Connection: keep-alive\r\n"
    );
    if !proxy_url.username().is_empty() {
        let creds = format!(
            "{}:{}",
            proxy_url.username(),
            proxy_url.password().unwrap_or("")
        );
        req.push_str(&format!(
            "Proxy-Authorization: Basic {}\r\n",
            BASE64.encode(creds.as_bytes())
        ));
    }
    req.push_str("\r\n");

    stream
        .write_all(req.as_bytes())
        .await
        .map_err(|e| format!("发送代理 CONNECT 请求失败: {e}"))?;

    let resp = read_http_headers_exact(&mut stream).await?;
    let status_line = resp.lines().next().unwrap_or("");
    let ok = status_line.split_whitespace().nth(1) == Some("200");
    if !ok {
        return Err(format!("HTTP 代理拒绝连接: {status_line}"));
    }
    Ok(stream)
}

async fn connect_via_socks5_proxy(
    proxy_url: &Url,
    target_host: &str,
    target_port: u16,
) -> Result<TcpStream, String> {
    let host = proxy_url
        .host_str()
        .ok_or_else(|| "SOCKS5 代理地址缺少主机名".to_string())?;
    let port = proxy_url.port_or_known_default().unwrap_or(1080);

    let mut stream = TcpStream::connect((host, port))
        .await
        .map_err(|e| format!("连接 SOCKS5 代理 {host}:{port} 失败: {e}"))?;

    let has_auth = !proxy_url.username().is_empty();
    if has_auth {
        stream
            .write_all(&[0x05, 0x02, 0x00, 0x02])
            .await
            .map_err(|e| format!("SOCKS5 握手发送失败: {e}"))?;
    } else {
        stream
            .write_all(&[0x05, 0x01, 0x00])
            .await
            .map_err(|e| format!("SOCKS5 握手发送失败: {e}"))?;
    }

    let mut method_resp = [0u8; 2];
    stream
        .read_exact(&mut method_resp)
        .await
        .map_err(|e| format!("SOCKS5 握手读取失败: {e}"))?;
    if method_resp[0] != 0x05 {
        return Err("代理服务器返回的不是有效的 SOCKS5 协议".to_string());
    }
    match method_resp[1] {
        0x00 => {}
        0x02 if has_auth => {
            let user = proxy_url.username().as_bytes();
            let pass = proxy_url.password().unwrap_or("").as_bytes();
            if user.len() > 255 || pass.len() > 255 {
                return Err("SOCKS5 用户名或密码过长".to_string());
            }
            let mut auth_buf = Vec::with_capacity(3 + user.len() + pass.len());
            auth_buf.push(0x01);
            auth_buf.push(user.len() as u8);
            auth_buf.extend_from_slice(user);
            auth_buf.push(pass.len() as u8);
            auth_buf.extend_from_slice(pass);
            stream
                .write_all(&auth_buf)
                .await
                .map_err(|e| format!("SOCKS5 认证发送失败: {e}"))?;
            let mut auth_resp = [0u8; 2];
            stream
                .read_exact(&mut auth_resp)
                .await
                .map_err(|e| format!("SOCKS5 认证响应失败: {e}"))?;
            if auth_resp[1] != 0x00 {
                return Err("SOCKS5 代理用户名或密码错误".to_string());
            }
        }
        0xff => return Err("SOCKS5 代理不支持当前认证方式".to_string()),
        other => return Err(format!("SOCKS5 代理拒绝认证方法: 0x{other:02x}")),
    }

    let host_bytes = target_host.as_bytes();
    if host_bytes.len() > 255 {
        return Err("目标主机名过长".to_string());
    }
    let mut req = Vec::with_capacity(7 + host_bytes.len());
    req.extend_from_slice(&[0x05, 0x01, 0x00, 0x03, host_bytes.len() as u8]);
    req.extend_from_slice(host_bytes);
    req.extend_from_slice(&target_port.to_be_bytes());
    stream
        .write_all(&req)
        .await
        .map_err(|e| format!("SOCKS5 CONNECT 请求失败: {e}"))?;

    let mut reply_head = [0u8; 4];
    stream
        .read_exact(&mut reply_head)
        .await
        .map_err(|e| format!("SOCKS5 CONNECT 响应失败: {e}"))?;
    if reply_head[1] != 0x00 {
        return Err(format!("SOCKS5 连接失败，错误码 0x{:02x}", reply_head[1]));
    }
    match reply_head[3] {
        0x01 => {
            let mut skip = [0u8; 6];
            stream
                .read_exact(&mut skip)
                .await
                .map_err(|e| format!("读取 SOCKS5 IPv4 地址失败: {e}"))?;
        }
        0x03 => {
            let mut len = [0u8; 1];
            stream
                .read_exact(&mut len)
                .await
                .map_err(|e| format!("读取 SOCKS5 域名长度失败: {e}"))?;
            let mut skip = vec![0u8; len[0] as usize + 2];
            stream
                .read_exact(&mut skip)
                .await
                .map_err(|e| format!("读取 SOCKS5 域名地址失败: {e}"))?;
        }
        0x04 => {
            let mut skip = [0u8; 18];
            stream
                .read_exact(&mut skip)
                .await
                .map_err(|e| format!("读取 SOCKS5 IPv6 地址失败: {e}"))?;
        }
        _ => return Err("SOCKS5 返回未知地址类型".to_string()),
    }
    Ok(stream)
}

async fn connect_imap_tls(
) -> Result<tokio_rustls::client::TlsStream<TcpStream>, String> {
    let tcp = if let Some(raw_proxy) = active_proxy_url() {
        let parsed = Url::parse(&raw_proxy)
            .map_err(|e| format!("Star Box 代理地址无效 ({raw_proxy}): {e}"))?;
        match parsed.scheme().to_ascii_lowercase().as_str() {
            "socks5" | "socks5h" | "socks" => {
                connect_via_socks5_proxy(&parsed, GMAIL_IMAP_HOST, GMAIL_IMAP_PORT).await?
            }
            "http" | "https" => {
                connect_via_http_proxy(&parsed, GMAIL_IMAP_HOST, GMAIL_IMAP_PORT).await?
            }
            other => {
                return Err(format!("暂不支持的代理协议: {other}"));
            }
        }
    } else {
        TcpStream::connect((GMAIL_IMAP_HOST, GMAIL_IMAP_PORT))
            .await
            .map_err(|e| format!("直连 Gmail IMAP 失败（如在国内网络，请先开启「下载加速」代理）: {e}"))?
    };

    let mut root_store = rustls::RootCertStore::empty();
    root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());

    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| format!("初始化 TLS 协议失败: {e}"))?
        .with_root_certificates(root_store)
        .with_no_client_auth();

    let connector = TlsConnector::from(Arc::new(config));
    let server_name = ServerName::try_from(GMAIL_IMAP_HOST.to_string())
        .map_err(|_| "IMAP 主机名无效".to_string())?;
    connector
        .connect(server_name, tcp)
        .await
        .map_err(|e| format!("Gmail IMAP TLS 握手失败: {e}"))
}

fn parse_trailing_literal_len(line: &str) -> Option<usize> {
    let trimmed = line.trim_end_matches(&['\r', '\n'][..]);
    if !trimmed.ends_with('}') {
        return None;
    }
    let open = trimmed.rfind('{')?;
    let inside = &trimmed[open + 1..trimmed.len() - 1];
    let digits = inside.strip_suffix('+').unwrap_or(inside);
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse::<usize>().ok()
}

pub async fn read_imap_record<R: AsyncBufRead + Unpin>(
    reader: &mut R,
) -> Result<Option<ImapRecord>, String> {
    let mut parts = Vec::new();
    loop {
        let mut line_buf = Vec::new();
        let n = reader
            .read_until(b'\n', &mut line_buf)
            .await
            .map_err(|e| format!("读取 IMAP 响应失败: {e}"))?;
        if n == 0 {
            if parts.is_empty() {
                return Ok(None);
            }
            break;
        }
        let line_str = String::from_utf8_lossy(&line_buf)
            .trim_end_matches(&['\r', '\n'][..])
            .to_string();
        let literal_len = parse_trailing_literal_len(&line_str);
        parts.push(ImapPart::Text(line_str));

        if let Some(lit_n) = literal_len {
            if lit_n > 2 * 1024 * 1024 {
                return Err("IMAP 数据块过大".to_string());
            }
            let mut lit_buf = vec![0u8; lit_n];
            reader
                .read_exact(&mut lit_buf)
                .await
                .map_err(|e| format!("读取 IMAP 字面量数据失败: {e}"))?;
            parts.push(ImapPart::Literal(lit_buf));
        } else {
            break;
        }
    }
    Ok(Some(ImapRecord { parts }))
}

fn quote_imap_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        if ch == '\\' || ch == '"' {
            out.push('\\');
        }
        out.push(ch);
    }
    out.push('"');
    out
}

async fn send_imap_command<R, W>(
    reader: &mut R,
    writer: &mut W,
    tag: &str,
    cmd: &str,
) -> Result<Vec<ImapRecord>, String>
where
    R: AsyncBufRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let full = format!("{tag} {cmd}\r\n");
    writer
        .write_all(full.as_bytes())
        .await
        .map_err(|e| format!("发送 IMAP 命令失败: {e}"))?;
    writer
        .flush()
        .await
        .map_err(|e| format!("刷新 IMAP 发送缓冲失败: {e}"))?;

    let mut untagged = Vec::new();
    let tag_prefix = format!("{tag} ");
    loop {
        let Some(rec) = read_imap_record(reader).await? else {
            return Err("IMAP 服务器意外断开连接".to_string());
        };
        let text = rec.full_text();
        if text.starts_with(&tag_prefix) {
            let rest = text[tag_prefix.len()..].trim();
            if rest.to_ascii_uppercase().starts_with("OK") {
                return Ok(untagged);
            }
            return Err(format!("IMAP 命令失败: {rest}"));
        }
        untagged.push(rec);
    }
}

fn parse_status_counts(records: &[ImapRecord]) -> (u32, u32) {
    let mut unseen = 0u32;
    let mut messages = 0u32;
    for rec in records {
        let text = rec.full_text();
        if text.to_ascii_uppercase().contains("STATUS") {
            let tokens: Vec<&str> = text
                .split(|c: char| c.is_whitespace() || c == '(' || c == ')')
                .filter(|t| !t.is_empty())
                .collect();
            for pair in tokens.windows(2) {
                if pair[0].eq_ignore_ascii_case("UNSEEN") {
                    if let Ok(v) = pair[1].parse::<u32>() {
                        unseen = v;
                    }
                } else if pair[0].eq_ignore_ascii_case("MESSAGES") {
                    if let Ok(v) = pair[1].parse::<u32>() {
                        messages = v;
                    }
                }
            }
        }
    }
    (unseen, messages)
}

fn parse_exists_count(records: &[ImapRecord]) -> Option<u32> {
    for rec in records {
        let text = rec.full_text();
        let parts: Vec<&str> = text.split_whitespace().collect();
        if parts.len() >= 3 && parts[0] == "*" && parts[2].eq_ignore_ascii_case("EXISTS") {
            if let Ok(n) = parts[1].parse::<u32>() {
                return Some(n);
            }
        }
    }
    None
}

fn decode_qp_bytes(input: &[u8], underscore_as_space: bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(input.len());
    let mut i = 0;
    while i < input.len() {
        let b = input[i];
        if underscore_as_space && b == b'_' {
            out.push(b' ');
            i += 1;
        } else if b == b'=' {
            if i + 1 < input.len() && input[i + 1] == b'\n' {
                i += 2;
                continue;
            }
            if i + 2 < input.len() && input[i + 1] == b'\r' && input[i + 2] == b'\n' {
                i += 3;
                continue;
            }
            if i + 2 < input.len() {
                let h1 = (input[i + 1] as char).to_digit(16);
                let h2 = (input[i + 2] as char).to_digit(16);
                if let (Some(a), Some(b)) = (h1, h2) {
                    out.push(((a << 4) | b) as u8);
                    i += 3;
                    continue;
                }
            }
            out.push(b'=');
            i += 1;
        } else {
            out.push(b);
            i += 1;
        }
    }
    out
}

fn decode_bytes_with_charset(bytes: &[u8], charset: &str) -> String {
    let cs = charset.to_ascii_lowercase();
    if cs.contains("iso-8859-1") || cs.contains("latin1") {
        bytes.iter().map(|&b| b as char).collect()
    } else {
        String::from_utf8_lossy(bytes).to_string()
    }
}

pub fn decode_rfc2047(input: &str) -> String {
    let mut out = String::new();
    let mut rest = input;
    let mut last_was_encoded = false;

    while let Some(start) = rest.find("=?") {
        let prefix = &rest[..start];
        if !(last_was_encoded && prefix.chars().all(|c| c.is_whitespace())) {
            out.push_str(prefix);
        }

        let after_start = &rest[start + 2..];
        let Some(q1) = after_start.find('?') else {
            out.push_str(&rest[start..]);
            return out;
        };
        let charset = &after_start[..q1];
        let after_q1 = &after_start[q1 + 1..];
        let Some(q2) = after_q1.find('?') else {
            out.push_str(&rest[start..]);
            return out;
        };
        let encoding = &after_q1[..q2];
        let after_q2 = &after_q1[q2 + 1..];
        let Some(end) = after_q2.find("?=") else {
            out.push_str(&rest[start..]);
            return out;
        };
        let encoded_payload = &after_q2[..end];

        let decoded_piece = match encoding.to_ascii_uppercase().as_str() {
            "B" => {
                let cleaned: String = encoded_payload
                    .chars()
                    .filter(|c| !c.is_whitespace())
                    .collect();
                BASE64
                    .decode(cleaned.as_bytes())
                    .map(|b| decode_bytes_with_charset(&b, charset))
                    .unwrap_or_else(|_| encoded_payload.to_string())
            }
            "Q" => {
                let b = decode_qp_bytes(encoded_payload.as_bytes(), true);
                decode_bytes_with_charset(&b, charset)
            }
            _ => encoded_payload.to_string(),
        };

        out.push_str(&decoded_piece);
        rest = &after_q2[end + 2..];
        last_was_encoded = true;
    }

    out.push_str(rest);
    out
}

fn parse_headers(raw_headers: &[u8]) -> (String, String, String) {
    let raw = String::from_utf8_lossy(raw_headers);
    let mut unfolded = Vec::<String>::new();
    for line in raw.lines() {
        let clean_line = line.trim_end_matches('\r');
        if (clean_line.starts_with(' ') || clean_line.starts_with('\t')) && !unfolded.is_empty() {
            if let Some(last) = unfolded.last_mut() {
                last.push(' ');
                last.push_str(clean_line.trim());
            }
        } else if !clean_line.is_empty() {
            unfolded.push(clean_line.to_string());
        }
    }

    let mut from = String::new();
    let mut subject = String::new();
    let mut date = String::new();

    for line in unfolded {
        if let Some((name, val)) = line.split_once(':') {
            let key = name.trim().to_ascii_lowercase();
            let decoded = decode_rfc2047(val.trim());
            match key.as_str() {
                "from" => from = decoded,
                "subject" => subject = decoded,
                "date" => date = decoded,
                _ => {}
            }
        }
    }
    if subject.is_empty() {
        subject = "（无主题）".to_string();
    }
    (from, subject, date)
}

fn strip_html_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    let mut skip_block = false;
    let lower = input.to_ascii_lowercase();
    let chars: Vec<char> = input.chars().collect();
    let lower_chars: Vec<char> = lower.chars().collect();
    let mut i = 0;

    while i < chars.len() {
        if !in_tag && chars[i] == '<' {
            let tail: String = lower_chars[i..chars.len().min(i + 8)].iter().collect();
            if tail.starts_with("<style") || tail.starts_with("<script") {
                skip_block = true;
            }
            in_tag = true;
            i += 1;
            continue;
        }
        if in_tag {
            if chars[i] == '>' {
                in_tag = false;
                if skip_block {
                    let prev_slice: String = lower_chars[i.saturating_sub(8)..=i].iter().collect();
                    if prev_slice.ends_with("</style>") || prev_slice.ends_with("</script>") {
                        skip_block = false;
                    }
                }
                out.push(' ');
            }
            i += 1;
            continue;
        }
        if !skip_block {
            out.push(chars[i]);
        }
        i += 1;
    }

    out.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
}

fn extract_best_text_from_body(raw_body: &[u8]) -> String {
    let text = String::from_utf8_lossy(raw_body).to_string();
    let lower = text.to_ascii_lowercase();

    // Check if MIME multipart snippet: try extracting text/plain segment first
    let body_segment = if let Some(idx) = lower.find("content-type: text/plain") {
        let after = &text[idx..];
        if let Some(blank) = after.find("\r\n\r\n").or_else(|| after.find("\n\n")) {
            let sep_len = if after[blank..].starts_with("\r\n\r\n") { 4 } else { 2 };
            let chunk = &after[blank + sep_len..];
            let end = chunk.find("\r\n--").or_else(|| chunk.find("\n--")).unwrap_or(chunk.len());
            let header_part = &after[..blank].to_ascii_lowercase();
            let raw_part = &chunk[..end];
            if header_part.contains("base64") {
                let compact: String = raw_part.chars().filter(|c| !c.is_whitespace()).collect();
                BASE64
                    .decode(compact.as_bytes())
                    .map(|b| String::from_utf8_lossy(&b).to_string())
                    .unwrap_or_else(|_| raw_part.to_string())
            } else if header_part.contains("quoted-printable") {
                let b = decode_qp_bytes(raw_part.as_bytes(), false);
                String::from_utf8_lossy(&b).to_string()
            } else {
                raw_part.to_string()
            }
        } else {
            text.clone()
        }
    } else if text.contains('=') && (lower.contains("=e") || lower.contains("=\r\n") || lower.contains("=\n")) {
        let b = decode_qp_bytes(text.as_bytes(), false);
        String::from_utf8_lossy(&b).to_string()
    } else {
        text
    };

    let stripped = if body_segment.contains('<') && body_segment.contains('>') {
        strip_html_tags(&body_segment)
    } else {
        body_segment
    };

    let collapsed: String = stripped.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut truncated = String::new();
    for (idx, ch) in collapsed.chars().enumerate() {
        if idx >= 200 {
            truncated.push_str("...");
            break;
        }
        truncated.push(ch);
    }
    truncated
}

pub fn extract_verification_code(subject: &str, snippet: &str) -> Option<String> {
    let combined = format!("{subject} {snippet}");
    let lower = combined.to_ascii_lowercase();

    let has_keyword = [
        "验证码",
        "校验码",
        "动态码",
        "安全码",
        "登录码",
        "确认码",
        "verification code",
        "security code",
        "one-time",
        "passcode",
        "otp",
        "2fa",
        "confirm your",
        "code is",
        "code:",
        "g-",
    ]
    .iter()
    .any(|kw| lower.contains(kw));

    if !has_keyword {
        return None;
    }

    // 1. Google's explicit G-XXXXXX format
    for token in combined.split(|c: char| c.is_whitespace() || matches!(c, ',' | '.' | ';' | '(' | ')' | '[' | ']' | '<' | '>')) {
        let t = token.trim_matches(|c: char| matches!(c, ':' | '：' | '"' | '\''));
        if let Some(digits) = t.strip_prefix("G-").or_else(|| t.strip_prefix("g-")) {
            if digits.len() == 6 && digits.bytes().all(|b| b.is_ascii_digit()) {
                return Some(format!("G-{digits}"));
            }
        }
    }

    // 2. Standalone 4-8 digit verification codes
    let mut candidates = Vec::new();
    for raw_tok in combined.split(|c: char| {
        c.is_whitespace()
            || matches!(
                c,
                ',' | '.' | ';' | '!' | '?' | '(' | ')' | '[' | ']' | '<' | '>' | '【' | '】' | '，' | '。' | '：' | ':'
            )
    }) {
        let tok = raw_tok.trim_matches(|c: char| !c.is_ascii_alphanumeric());
        if (4..=8).contains(&tok.len()) && tok.bytes().all(|b| b.is_ascii_digit()) {
            if let Ok(num) = tok.parse::<u32>() {
                // Avoid common calendar years unless 6+ digits
                if tok.len() == 4 && (2018..=2035).contains(&num) {
                    continue;
                }
            }
            candidates.push(tok.to_string());
        }
    }

    // Prefer 6-digit codes first, then any 4-8 digit code
    if let Some(six) = candidates.iter().find(|c| c.len() == 6) {
        return Some(six.clone());
    }
    candidates.into_iter().next()
}

fn parse_mail_date_iso(date_header: &str, internal_date: Option<&str>) -> String {
    if !date_header.trim().is_empty() {
        if let Ok(dt) = DateTime::parse_from_rfc2822(date_header.trim()) {
            return dt.with_timezone(&Utc).to_rfc3339();
        }
    }
    if let Some(id) = internal_date {
        if let Ok(dt) = DateTime::parse_from_str(id.trim(), "%d-%b-%Y %H:%M:%S %z") {
            return dt.with_timezone(&Utc).to_rfc3339();
        }
    }
    Utc::now().to_rfc3339()
}

fn extract_quoted_field(text: &str, key: &str) -> Option<String> {
    let pos = text.find(key)?;
    let after = text[pos + key.len()..].trim_start();
    if let Some(rest) = after.strip_prefix('"') {
        let end = rest.find('"')?;
        return Some(rest[..end].to_string());
    }
    None
}

pub fn parse_fetch_record(
    rec: &ImapRecord,
    account_id: &str,
    account_email: &str,
    account_label: &str,
    account_color: &str,
    chrome_profile_dir: Option<&str>,
) -> Option<MailSummary> {
    let full_text = rec.full_text();
    if !full_text.to_ascii_uppercase().contains("FETCH") {
        return None;
    }

    // UID
    let mut uid = 0u64;
    let upper = full_text.to_ascii_uppercase();
    if let Some(idx) = upper.find("UID ") {
        let num_str: String = full_text[idx + 4..]
            .chars()
            .take_while(|c| c.is_ascii_digit())
            .collect();
        uid = num_str.parse::<u64>().unwrap_or(0);
    }

    // FLAGS (\Seen)
    let unread = if let Some(f_idx) = upper.find("FLAGS (") {
        let after = &upper[f_idx + 7..];
        let close = after.find(')').unwrap_or(after.len());
        !after[..close].contains("\\SEEN")
    } else {
        true
    };

    let internal_date = extract_quoted_field(&full_text, "INTERNALDATE");

    let mut header_bytes: &[u8] = &[];
    let mut body_bytes: &[u8] = &[];

    for pair in rec.parts.windows(2) {
        if let (ImapPart::Text(label), ImapPart::Literal(bytes)) = (&pair[0], &pair[1]) {
            let l_upper = label.to_ascii_uppercase();
            if l_upper.contains("HEADER.FIELDS") {
                header_bytes = bytes;
            } else if l_upper.contains("BODY[TEXT]") {
                body_bytes = bytes;
            }
        }
    }

    let (from, subject, date_header) = parse_headers(header_bytes);
    let date_iso = parse_mail_date_iso(&date_header, internal_date.as_deref());
    let snippet = extract_best_text_from_body(body_bytes);
    let extracted_code = extract_verification_code(&subject, &snippet);

    Some(MailSummary {
        account_id: account_id.to_string(),
        account_email: account_email.to_string(),
        account_label: account_label.to_string(),
        account_color: account_color.to_string(),
        chrome_profile_dir: chrome_profile_dir.map(ToString::to_string),
        uid,
        from,
        subject,
        date_iso,
        unread,
        snippet,
        extracted_code,
    })
}

async fn run_imap_test(email: &str, app_password: &str) -> Result<(u32, u32), String> {
    let cleaned_pw: String = app_password.chars().filter(|c| !c.is_whitespace()).collect();
    if email.trim().is_empty() || cleaned_pw.is_empty() {
        return Err("邮箱或应用专用密码不能为空".to_string());
    }

    let tls = tokio::time::timeout(Duration::from_secs(15), connect_imap_tls())
        .await
        .map_err(|_| "连接 Gmail IMAP 超时（15s）".to_string())??;

    let (read_half, mut write_half) = tokio::io::split(tls);
    let mut reader = BufReader::new(read_half);

    let greeting = tokio::time::timeout(Duration::from_secs(10), read_imap_record(&mut reader))
        .await
        .map_err(|_| "等待 Gmail IMAP 欢迎响应超时".to_string())??
        .ok_or_else(|| "Gmail IMAP 服务器关闭了连接".to_string())?;
    if !greeting.full_text().starts_with("* OK") {
        return Err(format!("IMAP 初始握手异常: {}", greeting.full_text()));
    }

    let login_cmd = format!(
        "LOGIN {} {}",
        quote_imap_string(email.trim()),
        quote_imap_string(&cleaned_pw)
    );
    tokio::time::timeout(
        Duration::from_secs(15),
        send_imap_command(&mut reader, &mut write_half, "A1", &login_cmd),
    )
    .await
    .map_err(|_| "Gmail IMAP 登录超时".to_string())?
    .map_err(|e| format!("Gmail 登录失败（请检查邮箱、两步验证及 16 位应用专用密码）: {e}"))?;

    let status_recs = tokio::time::timeout(
        Duration::from_secs(10),
        send_imap_command(
            &mut reader,
            &mut write_half,
            "A2",
            "STATUS INBOX (UNSEEN MESSAGES)",
        ),
    )
    .await
    .map_err(|_| "获取 INBOX 状态超时".to_string())??;
    let (unseen, messages) = parse_status_counts(&status_recs);

    let _ = tokio::time::timeout(
        Duration::from_secs(3),
        send_imap_command(&mut reader, &mut write_half, "A3", "LOGOUT"),
    )
    .await;

    Ok((unseen, messages))
}

async fn fetch_single_account_inbox(
    account_id: String,
    email: String,
    label: String,
    color: String,
    chrome_profile_dir: Option<String>,
    app_password: String,
    limit: u32,
) -> (AccountInboxStatus, Vec<MailSummary>) {
    let fetched_at = Utc::now().to_rfc3339();
    let res: Result<(u32, u32, Vec<MailSummary>), String> = tokio::time::timeout(
        Duration::from_secs(28),
        async {
            let tls = connect_imap_tls().await?;
            let (read_half, mut write_half) = tokio::io::split(tls);
            let mut reader = BufReader::new(read_half);

            let greeting = read_imap_record(&mut reader)
                .await?
                .ok_or_else(|| "Gmail IMAP 服务器未返回欢迎信息".to_string())?;
            if !greeting.full_text().starts_with("* OK") {
                return Err(format!("IMAP 握手失败: {}", greeting.full_text()));
            }

            let login_cmd = format!(
                "LOGIN {} {}",
                quote_imap_string(email.trim()),
                quote_imap_string(&app_password)
            );
            send_imap_command(&mut reader, &mut write_half, "A1", &login_cmd)
                .await
                .map_err(|e| format!("登录失败: {e}"))?;

            let status_recs = send_imap_command(
                &mut reader,
                &mut write_half,
                "A2",
                "STATUS INBOX (UNSEEN MESSAGES)",
            )
            .await?;
            let (unseen, mut total) = parse_status_counts(&status_recs);

            let examine_recs =
                send_imap_command(&mut reader, &mut write_half, "A3", "EXAMINE INBOX").await?;
            if let Some(exists) = parse_exists_count(&examine_recs) {
                total = exists;
            }

            let mut mails = Vec::new();
            if total > 0 {
                let count = limit.clamp(1, 30);
                let start = total.saturating_sub(count - 1).max(1);
                let fetch_cmd = format!(
                    "FETCH {start}:{total} (UID FLAGS INTERNALDATE BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)] BODY.PEEK[TEXT]<0.4096>)"
                );
                let fetch_recs =
                    send_imap_command(&mut reader, &mut write_half, "A4", &fetch_cmd).await?;

                for rec in &fetch_recs {
                    if let Some(m) = parse_fetch_record(
                        rec,
                        &account_id,
                        &email,
                        &label,
                        &color,
                        chrome_profile_dir.as_deref(),
                    ) {
                        mails.push(m);
                    }
                }
            }

            let _ = tokio::time::timeout(
                Duration::from_secs(2),
                send_imap_command(&mut reader, &mut write_half, "A5", "LOGOUT"),
            )
            .await;

            Ok((unseen, total, mails))
        },
    )
    .await
    .map_err(|_| "拉取 Gmail 邮件超时（28s）".to_string())
    .and_then(|inner| inner);

    match res {
        Ok((unread_count, total_messages, mails)) => (
            AccountInboxStatus {
                account_id,
                email,
                label,
                unread_count,
                total_messages,
                error: None,
                fetched_at,
            },
            mails,
        ),
        Err(err) => (
            AccountInboxStatus {
                account_id,
                email,
                label,
                unread_count: 0,
                total_messages: 0,
                error: Some(err),
                fetched_at,
            },
            Vec::new(),
        ),
    }
}

pub async fn test_gmail_imap_impl(
    account_id: Option<String>,
    email: Option<String>,
    app_password: Option<String>,
) -> Result<ImapTestResult, String> {
    let proxy_used = describe_active_proxy();
    let (resolved_email, resolved_pw) = if let (Some(e), Some(p)) = (
        email.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        app_password.as_deref().map(str::trim).filter(|s| !s.is_empty()),
    ) {
        (e.to_string(), p.to_string())
    } else if let Some(id) = account_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let accounts = load_accounts()?;
        let secrets = load_secrets()?;
        let acc = accounts
            .into_iter()
            .find(|a| a.id == id)
            .ok_or_else(|| "未找到指定账号".to_string())?;
        let pw = secrets
            .get(id)
            .and_then(|s| s.imap_app_password.clone())
            .ok_or_else(|| "该账号尚未配置 Gmail 应用专用密码".to_string())?;
        (acc.email, pw)
    } else {
        return Err("请填写邮箱和应用专用密码".to_string());
    };

    match run_imap_test(&resolved_email, &resolved_pw).await {
        Ok((unread_count, total_messages)) => Ok(ImapTestResult {
            ok: true,
            unread_count,
            total_messages,
            proxy_used,
            error: None,
        }),
        Err(err) => Ok(ImapTestResult {
            ok: false,
            unread_count: 0,
            total_messages: 0,
            proxy_used,
            error: Some(err),
        }),
    }
}

pub async fn fetch_gmail_inbox_impl(limit_per_account: Option<u32>) -> Result<GmailFetchResult, String> {
    let proxy_used = describe_active_proxy();
    let accounts = load_accounts()?;
    if accounts.is_empty() {
        return Ok(GmailFetchResult {
            statuses: Vec::new(),
            messages: Vec::new(),
            verification_codes: Vec::new(),
            proxy_used,
        });
    }
    let secrets = load_secrets()?;
    let limit = limit_per_account.unwrap_or(12).clamp(1, 25);

    let mut futures = Vec::new();
    for acc in accounts {
        let Some(pw) = secrets
            .get(&acc.id)
            .and_then(|s| s.imap_app_password.clone())
        else {
            continue;
        };
        futures.push(fetch_single_account_inbox(
            acc.id,
            acc.email,
            acc.label,
            acc.color,
            acc.chrome_profile_dir,
            pw,
            limit,
        ));
    }

    let results = join_all(futures).await;
    let mut statuses = Vec::new();
    let mut messages = Vec::new();

    for (status, msgs) in results {
        statuses.push(status);
        messages.extend(msgs);
    }

    messages.sort_by(|a, b| b.date_iso.cmp(&a.date_iso));
    let verification_codes: Vec<MailSummary> = messages
        .iter()
        .filter(|m| m.extracted_code.is_some())
        .take(10)
        .cloned()
        .collect();

    Ok(GmailFetchResult {
        statuses,
        messages,
        verification_codes,
        proxy_used,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn test_decode_rfc2047_b_and_q() {
        let b_encoded = "=?UTF-8?B?5oKo55qE6aqM6K+B56CB?= =?UTF-8?B?OiAxMjM0NTY=?=";
        assert_eq!(decode_rfc2047(b_encoded), "您的验证码: 123456");

        let q_encoded = "=?utf-8?Q?Hello_World=21?=";
        assert_eq!(decode_rfc2047(q_encoded), "Hello World!");
    }

    #[tokio::test]
    async fn test_imap_literal_parsing_and_fetch_record() {
        let header = b"From: Google <no-reply@accounts.google.com>\r\nSubject: =?UTF-8?B?R29vZ2xlIOmqjOivgeeggQ==?=\r\nDate: Mon, 01 Dec 2026 08:00:00 +0000\r\n\r\n";
        let body = b"Your Google verification code is G-654321. Do not share it.";

        let mut raw = Vec::new();
        raw.extend_from_slice(
            format!(
                "* 10 FETCH (UID 987 FLAGS () INTERNALDATE \"01-Dec-2026 08:00:00 +0000\" BODY[HEADER.FIELDS (FROM SUBJECT DATE)] {{{}}}\r\n",
                header.len()
            )
            .as_bytes(),
        );
        raw.extend_from_slice(header);
        raw.extend_from_slice(format!(" BODY[TEXT]<0> {{{}}}\r\n", body.len()).as_bytes());
        raw.extend_from_slice(body);
        raw.extend_from_slice(b")\r\n");

        let mut reader = BufReader::new(Cursor::new(raw));
        let rec = read_imap_record(&mut reader)
            .await
            .expect("read record")
            .expect("some record");

        let mail = parse_fetch_record(
            &rec,
            "acc-1",
            "test@gmail.com",
            "主号",
            "#2563eb",
            Some("Default"),
        )
        .expect("parse fetch");

        assert_eq!(mail.uid, 987);
        assert!(mail.unread);
        assert_eq!(mail.subject, "Google 验证码");
        assert_eq!(mail.extracted_code.as_deref(), Some("G-654321"));
    }

    #[test]
    fn test_extract_verification_code_cases() {
        assert_eq!(
            extract_verification_code("【OpenAI】您的验证码", "您的登录验证码是 482910，10分钟内有效。"),
            Some("482910".to_string())
        );
        assert_eq!(
            extract_verification_code("GitHub OTP", "Please enter verification code: 739104 to continue."),
            Some("739104".to_string())
        );
        assert_eq!(
            extract_verification_code("Google Security", "Your code is G-192837."),
            Some("G-192837".to_string())
        );
        // Negative cases: year or price without OTP keyword
        assert_eq!(
            extract_verification_code("2026 年度账单", "您本月消费 1999 元，感谢使用。"),
            None
        );
        // Year 2026 should not be chosen over real 6-digit OTP when keyword is present
        assert_eq!(
            extract_verification_code("2026 账单安全码", "安全码为 839201，请妥善保管。"),
            Some("839201".to_string())
        );
    }
}
