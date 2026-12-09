use crate::commands::google::storage::{app_support_dir, load_accounts, load_secrets};
use crate::commands::proxy::{build_http_client, describe_active_proxy};
use chrono::{
    DateTime, Datelike, Duration as ChronoDuration, Local, NaiveDate, NaiveDateTime, TimeZone,
    Utc, Weekday,
};
use futures_util::future::join_all;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CalendarEventItem {
    pub account_id: String,
    pub account_email: String,
    pub account_label: String,
    pub account_color: String,
    pub chrome_profile_dir: Option<String>,
    pub uid: String,
    pub title: String,
    pub start_iso: String,
    pub end_iso: Option<String>,
    pub all_day: bool,
    pub location: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CalendarAccountStatus {
    pub account_id: String,
    pub email: String,
    pub label: String,
    pub event_count: usize,
    pub error: Option<String>,
    pub fetched_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CalendarFetchResult {
    pub statuses: Vec<CalendarAccountStatus>,
    pub events: Vec<CalendarEventItem>,
    pub proxy_used: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachedCalendarResult {
    pub cached_at: Option<String>,
    pub statuses: Vec<CalendarAccountStatus>,
    pub events: Vec<CalendarEventItem>,
    pub proxy_used: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CalendarTestResult {
    pub ok: bool,
    pub event_count: usize,
    pub proxy_used: String,
    pub error: Option<String>,
}

fn calendar_cache_path_in(dir: &Path) -> PathBuf {
    dir.join("calendar_cache.json")
}

pub fn save_calendar_cache_to_dir(dir: &Path, result: &CalendarFetchResult) -> Result<(), String> {
    let path = calendar_cache_path_in(dir);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建日历缓存目录失败: {e}"))?;
    }
    let payload = CachedCalendarResult {
        cached_at: Some(Utc::now().to_rfc3339()),
        statuses: result.statuses.clone(),
        events: result.events.clone(),
        proxy_used: result.proxy_used.clone(),
    };
    let json = serde_json::to_string_pretty(&payload)
        .map_err(|e| format!("序列化日历缓存失败: {e}"))?;
    crate::fs_util::atomic_write(&path, json, Some(0o600))
        .map_err(|e| format!("写入日历缓存失败: {e}"))
}

pub fn load_calendar_cache_from_dir(dir: &Path) -> Result<CachedCalendarResult, String> {
    let path = calendar_cache_path_in(dir);
    if !path.exists() {
        return Ok(CachedCalendarResult {
            cached_at: None,
            statuses: Vec::new(),
            events: Vec::new(),
            proxy_used: describe_active_proxy(),
        });
    }
    let raw = std::fs::read_to_string(&path).map_err(|e| format!("读取日历离线缓存失败: {e}"))?;
    serde_json::from_str::<CachedCalendarResult>(&raw)
        .map_err(|e| format!("解析日历离线缓存失败: {e}"))
}

pub fn get_cached_google_calendars_impl() -> Result<CachedCalendarResult, String> {
    load_calendar_cache_from_dir(&app_support_dir())
}

pub fn unfold_ics_lines(raw: &str) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    for raw_line in raw.lines() {
        let line = raw_line.trim_end_matches('\r');
        if (line.starts_with(' ') || line.starts_with('\t')) && !lines.is_empty() {
            if let Some(last) = lines.last_mut() {
                last.push_str(&line[1..]);
            }
        } else if !line.is_empty() {
            lines.push(line.to_string());
        }
    }
    lines
}

fn unescape_ics_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') | Some('N') => out.push(' '),
                Some(',') => out.push(','),
                Some(';') => out.push(';'),
                Some('\\') => out.push('\\'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out.trim().to_string()
}

#[derive(Debug, Clone)]
enum ParsedIcsDateTime {
    AllDay(NaiveDate),
    Utc(DateTime<Utc>),
}

impl ParsedIcsDateTime {
    fn as_utc(&self) -> DateTime<Utc> {
        match self {
            ParsedIcsDateTime::AllDay(d) => Local
                .from_local_datetime(&d.and_hms_opt(0, 0, 0).unwrap())
                .earliest()
                .map(|dt| dt.with_timezone(&Utc))
                .unwrap_or_else(|| Utc.from_utc_datetime(&d.and_hms_opt(0, 0, 0).unwrap())),
            ParsedIcsDateTime::Utc(dt) => *dt,
        }
    }

    fn format_iso(&self) -> String {
        match self {
            ParsedIcsDateTime::AllDay(d) => d.format("%Y-%m-%d").to_string(),
            ParsedIcsDateTime::Utc(dt) => dt.to_rfc3339(),
        }
    }

    fn shift_days(&self, days: i64) -> Self {
        match self {
            ParsedIcsDateTime::AllDay(d) => {
                ParsedIcsDateTime::AllDay(*d + ChronoDuration::days(days))
            }
            ParsedIcsDateTime::Utc(dt) => {
                ParsedIcsDateTime::Utc(*dt + ChronoDuration::days(days))
            }
        }
    }
}

fn parse_ics_datetime(prop_key: &str, value: &str) -> Option<ParsedIcsDateTime> {
    let val = value.trim();
    let is_date_only = prop_key.to_ascii_uppercase().contains("VALUE=DATE")
        && !prop_key.to_ascii_uppercase().contains("VALUE=DATE-TIME");

    if is_date_only || (val.len() == 8 && val.bytes().all(|b| b.is_ascii_digit())) {
        let d = NaiveDate::parse_from_str(val, "%Y%m%d").ok()?;
        return Some(ParsedIcsDateTime::AllDay(d));
    }

    if let Some(stripped) = val.strip_suffix('Z') {
        let ndt = NaiveDateTime::parse_from_str(stripped, "%Y%m%dT%H%M%S").ok()?;
        return Some(ParsedIcsDateTime::Utc(Utc.from_utc_datetime(&ndt)));
    }

    if val.len() >= 15 {
        let ndt = NaiveDateTime::parse_from_str(&val[..15], "%Y%m%dT%H%M%S").ok()?;
        let dt = Local
            .from_local_datetime(&ndt)
            .earliest()
            .map(|x| x.with_timezone(&Utc))
            .unwrap_or_else(|| Utc.from_utc_datetime(&ndt));
        return Some(ParsedIcsDateTime::Utc(dt));
    }
    None
}

fn parse_weekday_token(tok: &str) -> Option<Weekday> {
    let clean: String = tok
        .chars()
        .rev()
        .take(2)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    match clean.to_ascii_uppercase().as_str() {
        "MO" => Some(Weekday::Mon),
        "TU" => Some(Weekday::Tue),
        "WE" => Some(Weekday::Wed),
        "TH" => Some(Weekday::Thu),
        "FR" => Some(Weekday::Fri),
        "SA" => Some(Weekday::Sat),
        "SU" => Some(Weekday::Sun),
        _ => None,
    }
}

#[derive(Default)]
struct RawVEvent {
    uid: String,
    summary: String,
    location: Option<String>,
    dtstart: Option<(String, String)>,
    dtend: Option<(String, String)>,
    rrule: Option<String>,
    cancelled: bool,
}

fn expand_rrule_occurrences(
    start: &ParsedIcsDateTime,
    end: Option<&ParsedIcsDateTime>,
    rrule: &str,
    window_start: DateTime<Utc>,
    window_end: DateTime<Utc>,
) -> Vec<(ParsedIcsDateTime, Option<ParsedIcsDateTime>)> {
    let mut freq = "";
    let mut interval: i64 = 1;
    let mut until: Option<DateTime<Utc>> = None;
    let mut count: Option<usize> = None;
    let mut byday: Vec<Weekday> = Vec::new();

    for part in rrule.split(';') {
        if let Some((k, v)) = part.split_once('=') {
            match k.trim().to_ascii_uppercase().as_str() {
                "FREQ" => freq = v.trim(),
                "INTERVAL" => {
                    interval = v.trim().parse::<i64>().unwrap_or(1).max(1);
                }
                "UNTIL" => {
                    if let Some(p) = parse_ics_datetime("DTSTART", v.trim()) {
                        until = Some(p.as_utc());
                    }
                }
                "COUNT" => {
                    count = v.trim().parse::<usize>().ok();
                }
                "BYDAY" => {
                    byday = v.split(',').filter_map(parse_weekday_token).collect();
                }
                _ => {}
            }
        }
    }

    let duration_secs = end.map(|e| (e.as_utc() - start.as_utc()).num_seconds().max(0));

    let make_pair = |occ_start: ParsedIcsDateTime| -> (ParsedIcsDateTime, Option<ParsedIcsDateTime>) {
        let occ_end = duration_secs.map(|secs| match &occ_start {
            ParsedIcsDateTime::AllDay(d) => {
                let days = (secs / 86400).max(1);
                ParsedIcsDateTime::AllDay(*d + ChronoDuration::days(days))
            }
            ParsedIcsDateTime::Utc(dt) => {
                ParsedIcsDateTime::Utc(*dt + ChronoDuration::seconds(secs))
            }
        });
        (occ_start, occ_end)
    };

    let mut out = Vec::new();
    let max_emitted = count.unwrap_or(500).min(500);
    let mut emitted = 0usize;

    match freq.to_ascii_uppercase().as_str() {
        "DAILY" => {
            let mut step = 0i64;
            while emitted < max_emitted && step < 4000 {
                let occ = start.shift_days(step * interval);
                let occ_utc = occ.as_utc();
                if let Some(u) = until {
                    if occ_utc > u {
                        break;
                    }
                }
                if occ_utc > window_end {
                    break;
                }
                if occ_utc >= window_start {
                    out.push(make_pair(occ));
                }
                emitted += 1;
                step += 1;
            }
        }
        "WEEKLY" => {
            if byday.is_empty() {
                let mut step = 0i64;
                while emitted < max_emitted && step < 1000 {
                    let occ = start.shift_days(step * interval * 7);
                    let occ_utc = occ.as_utc();
                    if let Some(u) = until {
                        if occ_utc > u {
                            break;
                        }
                    }
                    if occ_utc > window_end {
                        break;
                    }
                    if occ_utc >= window_start {
                        out.push(make_pair(occ));
                    }
                    emitted += 1;
                    step += 1;
                }
            } else {
                // Step week by week, checking matching weekdays from start date
                let start_utc = start.as_utc();
                let mut week = 0i64;
                'outer: while emitted < max_emitted && week < 600 {
                    for day_offset in 0..7i64 {
                        let occ = start.shift_days(week * interval * 7 + day_offset);
                        let occ_utc = occ.as_utc();
                        if occ_utc < start_utc {
                            continue;
                        }
                        if !byday.contains(&occ_utc.weekday()) {
                            continue;
                        }
                        if let Some(u) = until {
                            if occ_utc > u {
                                break 'outer;
                            }
                        }
                        if occ_utc > window_end {
                            break 'outer;
                        }
                        if occ_utc >= window_start {
                            out.push(make_pair(occ));
                        }
                        emitted += 1;
                        if emitted >= max_emitted {
                            break 'outer;
                        }
                    }
                    week += 1;
                }
            }
        }
        "MONTHLY" => {
            let mut step = 0i64;
            while emitted < max_emitted && step < 240 {
                let approx_days = step * interval * 30;
                let occ = match start {
                    ParsedIcsDateTime::AllDay(d) => {
                        let total_months = d.year() * 12 + (d.month0() as i32) + (step * interval) as i32;
                        let y = total_months.div_euclid(12);
                        let m = (total_months.rem_euclid(12) + 1) as u32;
                        let target = NaiveDate::from_ymd_opt(y, m, d.day())
                            .unwrap_or_else(|| *d + ChronoDuration::days(approx_days));
                        ParsedIcsDateTime::AllDay(target)
                    }
                    ParsedIcsDateTime::Utc(dt) => {
                        let d = dt.date_naive();
                        let total_months = d.year() * 12 + (d.month0() as i32) + (step * interval) as i32;
                        let y = total_months.div_euclid(12);
                        let m = (total_months.rem_euclid(12) + 1) as u32;
                        if let Some(target_d) = NaiveDate::from_ymd_opt(y, m, d.day()) {
                            let ndt = target_d.and_time(dt.time());
                            ParsedIcsDateTime::Utc(Utc.from_utc_datetime(&ndt))
                        } else {
                            start.shift_days(approx_days)
                        }
                    }
                };
                let occ_utc = occ.as_utc();
                if let Some(u) = until {
                    if occ_utc > u {
                        break;
                    }
                }
                if occ_utc > window_end {
                    break;
                }
                if occ_utc >= window_start {
                    out.push(make_pair(occ));
                }
                emitted += 1;
                step += 1;
            }
        }
        _ => {
            let occ_utc = start.as_utc();
            if occ_utc <= window_end && occ_utc >= window_start {
                out.push((start.clone(), end.cloned()));
            }
        }
    }

    out
}

pub fn parse_ics_events(
    ics_text: &str,
    account_id: &str,
    account_email: &str,
    account_label: &str,
    account_color: &str,
    chrome_profile_dir: Option<&str>,
    window_start: DateTime<Utc>,
    window_end: DateTime<Utc>,
) -> Vec<CalendarEventItem> {
    let lines = unfold_ics_lines(ics_text);
    let mut events = Vec::new();
    let mut current: Option<RawVEvent> = None;

    for line in lines {
        if line.eq_ignore_ascii_case("BEGIN:VEVENT") {
            current = Some(RawVEvent::default());
            continue;
        }
        if line.eq_ignore_ascii_case("END:VEVENT") {
            if let Some(ev) = current.take() {
                if ev.cancelled {
                    continue;
                }
                let Some((ref k_start, ref v_start)) = ev.dtstart else {
                    continue;
                };
                let Some(parsed_start) = parse_ics_datetime(k_start, v_start) else {
                    continue;
                };
                let parsed_end = ev
                    .dtend
                    .as_ref()
                    .and_then(|(k, v)| parse_ics_datetime(k, v));

                let title = if ev.summary.is_empty() {
                    "（无标题日程）".to_string()
                } else {
                    ev.summary
                };

                let occurrences = if let Some(ref rule) = ev.rrule {
                    expand_rrule_occurrences(
                        &parsed_start,
                        parsed_end.as_ref(),
                        rule,
                        window_start,
                        window_end,
                    )
                } else {
                    let start_utc = parsed_start.as_utc();
                    let end_utc = parsed_end.as_ref().map(|e| e.as_utc()).unwrap_or(start_utc);
                    if end_utc >= window_start && start_utc <= window_end {
                        vec![(parsed_start, parsed_end)]
                    } else {
                        Vec::new()
                    }
                };

                for (idx, (occ_start, occ_end)) in occurrences.into_iter().enumerate() {
                    let all_day = matches!(occ_start, ParsedIcsDateTime::AllDay(_));
                    events.push(CalendarEventItem {
                        account_id: account_id.to_string(),
                        account_email: account_email.to_string(),
                        account_label: account_label.to_string(),
                        account_color: account_color.to_string(),
                        chrome_profile_dir: chrome_profile_dir.map(ToString::to_string),
                        uid: if idx == 0 {
                            ev.uid.clone()
                        } else {
                            format!("{}#{}", ev.uid, idx)
                        },
                        title: title.clone(),
                        start_iso: occ_start.format_iso(),
                        end_iso: occ_end.map(|e| e.format_iso()),
                        all_day,
                        location: ev.location.clone(),
                    });
                }
            }
            continue;
        }

        let Some(ref mut ev) = current else {
            continue;
        };
        let Some((raw_key, raw_val)) = line.split_once(':') else {
            continue;
        };
        let prop_name = raw_key.split(';').next().unwrap_or("").to_ascii_uppercase();
        match prop_name.as_str() {
            "UID" => ev.uid = raw_val.trim().to_string(),
            "SUMMARY" => ev.summary = unescape_ics_text(raw_val),
            "LOCATION" => {
                let loc = unescape_ics_text(raw_val);
                if !loc.is_empty() {
                    ev.location = Some(loc);
                }
            }
            "STATUS" => {
                if raw_val.trim().eq_ignore_ascii_case("CANCELLED") {
                    ev.cancelled = true;
                }
            }
            "DTSTART" => ev.dtstart = Some((raw_key.to_string(), raw_val.to_string())),
            "DTEND" => ev.dtend = Some((raw_key.to_string(), raw_val.to_string())),
            "RRULE" => ev.rrule = Some(raw_val.trim().to_string()),
            _ => {}
        }
    }

    events
}

async fn fetch_ics_text(url: &str) -> Result<String, String> {
    let client = build_http_client(Duration::from_secs(15))
        .map_err(|e| format!("创建 HTTP 客户端失败: {e}"))?;
    let resp = client
        .get(url.trim())
        .send()
        .await
        .map_err(|e| format!("拉取日历 .ics 失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("日历服务器返回 HTTP {}", resp.status().as_u16()));
    }
    let body = resp
        .text()
        .await
        .map_err(|e| format!("读取日历内容失败: {e}"))?;
    if !body.contains("BEGIN:VCALENDAR") {
        return Err("返回内容不是有效的 iCalendar (.ics) 格式".to_string());
    }
    Ok(body)
}

pub async fn test_calendar_ics_impl(
    account_id: Option<String>,
    ics_url: Option<String>,
) -> Result<CalendarTestResult, String> {
    let proxy_used = describe_active_proxy();
    let url = if let Some(u) = ics_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        u.to_string()
    } else if let Some(id) = account_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let secrets = load_secrets()?;
        secrets
            .get(id)
            .and_then(|s| s.calendar_ics_url.clone())
            .ok_or_else(|| "该账号尚未配置日历 .ics 订阅链接".to_string())?
    } else {
        return Err("请填写 Google Calendar 私有 .ics 链接".to_string());
    };

    let today_start = Local::now()
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .map(|ndt| Local.from_local_datetime(&ndt).earliest().map(|x| x.with_timezone(&Utc)))
        .flatten()
        .unwrap_or_else(Utc::now);
    let window_end = today_start + ChronoDuration::days(30);

    match fetch_ics_text(&url).await {
        Ok(text) => {
            let evs = parse_ics_events(
                &text,
                "test",
                "",
                "",
                "#2563eb",
                None,
                today_start,
                window_end,
            );
            Ok(CalendarTestResult {
                ok: true,
                event_count: evs.len(),
                proxy_used,
                error: None,
            })
        }
        Err(err) => Ok(CalendarTestResult {
            ok: false,
            event_count: 0,
            proxy_used,
            error: Some(err),
        }),
    }
}

pub async fn fetch_google_calendars_impl(
    days_ahead: Option<i64>,
) -> Result<CalendarFetchResult, String> {
    let proxy_used = describe_active_proxy();
    let accounts = load_accounts()?;
    if accounts.is_empty() {
        return Ok(CalendarFetchResult {
            statuses: Vec::new(),
            events: Vec::new(),
            proxy_used,
        });
    }
    let secrets = load_secrets()?;
    let days = days_ahead.unwrap_or(14).clamp(1, 60);

    let today_start = Local::now()
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .and_then(|ndt| Local.from_local_datetime(&ndt).earliest().map(|x| x.with_timezone(&Utc)))
        .unwrap_or_else(Utc::now);
    let window_end = today_start + ChronoDuration::days(days);

    let mut futures = Vec::new();
    for acc in accounts {
        let Some(url) = secrets
            .get(&acc.id)
            .and_then(|s| s.calendar_ics_url.clone())
        else {
            continue;
        };
        futures.push(async move {
            let fetched_at = Utc::now().to_rfc3339();
            match fetch_ics_text(&url).await {
                Ok(text) => {
                    let evs = parse_ics_events(
                        &text,
                        &acc.id,
                        &acc.email,
                        &acc.label,
                        &acc.color,
                        acc.chrome_profile_dir.as_deref(),
                        today_start,
                        window_end,
                    );
                    let count = evs.len();
                    (
                        CalendarAccountStatus {
                            account_id: acc.id,
                            email: acc.email,
                            label: acc.label,
                            event_count: count,
                            error: None,
                            fetched_at,
                        },
                        evs,
                    )
                }
                Err(err) => (
                    CalendarAccountStatus {
                        account_id: acc.id,
                        email: acc.email,
                        label: acc.label,
                        event_count: 0,
                        error: Some(err),
                        fetched_at,
                    },
                    Vec::new(),
                ),
            }
        });
    }

    let results = join_all(futures).await;
    let mut statuses = Vec::new();
    let mut events = Vec::new();
    for (st, evs) in results {
        statuses.push(st);
        events.extend(evs);
    }

    events.sort_by(|a, b| a.start_iso.cmp(&b.start_iso));

    let result = CalendarFetchResult {
        statuses,
        events,
        proxy_used,
    };

    // Persist latest calendar snapshot for offline viewing (especially Android companion)
    let _ = save_calendar_cache_to_dir(&app_support_dir(), &result);

    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_ics_unfolding_all_day_and_rrule() {
        let sample = "\
BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
BEGIN:VEVENT\r\n\
UID:evt-1\r\n\
SUMMARY:Team Sync\\, \r\n\x20Weekly\r\n\
LOCATION:Meet Room\r\n\
DTSTART:20261201T090000Z\r\n\
DTEND:20261201T100000Z\r\n\
RRULE:FREQ=WEEKLY;COUNT=3\r\n\
END:VEVENT\r\n\
BEGIN:VEVENT\r\n\
UID:evt-2\r\n\
SUMMARY:Holiday\r\n\
DTSTART;VALUE=DATE:20261203\r\n\
DTEND;VALUE=DATE:20261204\r\n\
END:VEVENT\r\n\
BEGIN:VEVENT\r\n\
UID:evt-3\r\n\
SUMMARY:Cancelled Meeting\r\n\
STATUS:CANCELLED\r\n\
DTSTART:20261202T120000Z\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n";

        let win_start = Utc.with_ymd_and_hms(2026, 12, 1, 0, 0, 0).unwrap();
        let win_end = Utc.with_ymd_and_hms(2026, 12, 16, 0, 0, 0).unwrap();

        let events = parse_ics_events(
            sample,
            "acc-1",
            "user@gmail.com",
            "工作",
            "#10b981",
            Some("Profile 1"),
            win_start,
            win_end,
        );

        // evt-1 has 3 weekly occurrences (Dec 1, Dec 8, Dec 15), evt-2 has 1 all-day event, evt-3 is cancelled
        assert_eq!(events.len(), 4);
        assert_eq!(events[0].title, "Team Sync, Weekly");
        assert_eq!(events[0].location.as_deref(), Some("Meet Room"));
        assert_eq!(events[3].title, "Holiday");
        assert!(events[3].all_day);
        assert_eq!(events[3].start_iso, "2026-12-03");
    }

    #[test]
    fn test_calendar_offline_cache_roundtrip() {
        let tmp =
            std::env::temp_dir().join(format!("openbox-cal-cache-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();

        // Empty cache before first fetch
        let initial = load_calendar_cache_from_dir(&tmp).unwrap();
        assert!(initial.cached_at.is_none());
        assert!(initial.events.is_empty());

        let fetch_result = CalendarFetchResult {
            statuses: vec![CalendarAccountStatus {
                account_id: "acc-1".to_string(),
                email: "alice@gmail.com".to_string(),
                label: "工作".to_string(),
                event_count: 1,
                error: None,
                fetched_at: "2026-12-09T10:00:00Z".to_string(),
            }],
            events: vec![CalendarEventItem {
                account_id: "acc-1".to_string(),
                account_email: "alice@gmail.com".to_string(),
                account_label: "工作".to_string(),
                account_color: "#10b981".to_string(),
                chrome_profile_dir: None,
                uid: "evt-offline-1".to_string(),
                title: "飞行模式可读日程".to_string(),
                start_iso: "2026-12-09T09:00:00Z".to_string(),
                end_iso: Some("2026-12-09T10:00:00Z".to_string()),
                all_day: false,
                location: Some("Room 404".to_string()),
            }],
            proxy_used: "直连".to_string(),
        };

        save_calendar_cache_to_dir(&tmp, &fetch_result).unwrap();

        let loaded = load_calendar_cache_from_dir(&tmp).unwrap();
        assert!(loaded.cached_at.is_some());
        assert_eq!(loaded.events.len(), 1);
        assert_eq!(loaded.events[0].title, "飞行模式可读日程");
        assert_eq!(loaded.statuses.len(), 1);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
