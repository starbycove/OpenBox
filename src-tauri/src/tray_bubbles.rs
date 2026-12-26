use crate::commands::env::home_dir;
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::HashMap;
use std::f64::consts::PI;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::Emitter;
use uuid::Uuid;

pub const EVENT_TRAY_BUBBLE_SETTINGS_CHANGED: &str = "tray-bubble-settings-changed";
pub const DEFAULT_BUBBLE_STAGGER_MS: u16 = 30;
pub const MIN_BUBBLE_STAGGER_MS: u16 = 10;
pub const MAX_BUBBLE_STAGGER_MS: u16 = 80;
pub const DEFAULT_WHEEL_ICON_SIZE: u16 = 48;
pub const MIN_WHEEL_ICON_SIZE: u16 = 32;
pub const MAX_WHEEL_ICON_SIZE: u16 = 52;

const SAMPLE_RATE: u32 = 44_100;
const PENTATONIC_FREQS: [f64; 9] = [
    523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.51, 1567.98,
];

/// Available sound timbres for the tray bubble ring.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash, Default)]
#[serde(rename_all = "snake_case")]
pub enum BubbleSoundPreset {
    #[default]
    Droplet,
    Marimba,
}

fn deserialize_sound_preset<'de, D>(deserializer: D) -> Result<BubbleSoundPreset, D::Error>
where
    D: Deserializer<'de>,
{
    let opt = Option::<String>::deserialize(deserializer)?;
    Ok(match opt.as_deref() {
        Some("marimba") => BubbleSoundPreset::Marimba,
        _ => BubbleSoundPreset::Droplet,
    })
}

/// How the quick-site wheel opens.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum WheelStyle {
    /// Icons set off from the top one after another and turn into place.
    #[default]
    Counterclockwise,
    /// Whole rings shoot straight out from the center.
    Burst,
}

fn deserialize_wheel_style<'de, D>(deserializer: D) -> Result<WheelStyle, D::Error>
where
    D: Deserializer<'de>,
{
    let opt = Option::<String>::deserialize(deserializer)?;
    Ok(match opt.as_deref() {
        Some("burst") => WheelStyle::Burst,
        _ => WheelStyle::Counterclockwise,
    })
}

/// Persistent preferences for the tray quick-launch bubble ring.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TrayBubbleSettings {
    #[serde(default = "default_bubble_stagger_ms", alias = "bubble_stagger_ms")]
    pub bubble_stagger_ms: u16,
    #[serde(default = "default_bubble_sound_enabled", alias = "bubble_sound_enabled")]
    pub bubble_sound_enabled: bool,
    #[serde(
        default,
        deserialize_with = "deserialize_sound_preset",
        alias = "bubble_sound_preset"
    )]
    pub bubble_sound_preset: BubbleSoundPreset,
    #[serde(default, deserialize_with = "deserialize_wheel_style")]
    pub wheel_style: WheelStyle,
    /// Icon diameter on a 600px tall wheel; the wheel scales with the card.
    #[serde(default = "default_wheel_icon_size")]
    pub wheel_icon_size: u16,
    /// Shared quick-launch site list (accounts page icon bar + tray bubbles).
    /// `None` means "use the built-in defaults".
    #[serde(default, alias = "quick_sites", skip_serializing_if = "Option::is_none")]
    pub quick_sites: Option<Vec<QuickSite>>,
}

/// One user-managed quick-launch site.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QuickSite {
    pub id: String,
    pub label: String,
    pub url: String,
    /// Built-in brand icon key (e.g. "gmail"); `None` falls back to the site's favicon.
    #[serde(default)]
    pub icon: Option<String>,
    /// Whether to append `?authuser=<email>` when opening for a Google account.
    #[serde(default, alias = "supports_auth_user")]
    pub supports_auth_user: bool,
    /// Group id; `None` for lists saved before groups existed (the UI infers one).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
}

pub const MAX_QUICK_SITES: usize = 60;

fn default_bubble_stagger_ms() -> u16 {
    DEFAULT_BUBBLE_STAGGER_MS
}

fn default_wheel_icon_size() -> u16 {
    DEFAULT_WHEEL_ICON_SIZE
}

fn default_bubble_sound_enabled() -> bool {
    true
}

impl Default for TrayBubbleSettings {
    fn default() -> Self {
        Self {
            bubble_stagger_ms: DEFAULT_BUBBLE_STAGGER_MS,
            bubble_sound_enabled: true,
            bubble_sound_preset: BubbleSoundPreset::Droplet,
            wheel_style: WheelStyle::Counterclockwise,
            wheel_icon_size: DEFAULT_WHEEL_ICON_SIZE,
            quick_sites: None,
        }
    }
}

/// Interaction sound category triggered by the bubble ring.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BubbleSoundKind {
    Pop,
    Hover,
    Collide,
    Click,
}

impl BubbleSoundKind {
    pub fn from_str_lossy(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "hover" => Self::Hover,
            "collide" => Self::Collide,
            "click" => Self::Click,
            _ => Self::Pop,
        }
    }
}

/// Clamps user-supplied settings to supported bounds.
pub fn sanitize_settings(mut settings: TrayBubbleSettings) -> TrayBubbleSettings {
    settings.bubble_stagger_ms = settings
        .bubble_stagger_ms
        .clamp(MIN_BUBBLE_STAGGER_MS, MAX_BUBBLE_STAGGER_MS);
    settings.wheel_icon_size = settings
        .wheel_icon_size
        .clamp(MIN_WHEEL_ICON_SIZE, MAX_WHEEL_ICON_SIZE);
    if let Some(sites) = settings.quick_sites.take() {
        let mut seen = std::collections::HashSet::new();
        let cleaned: Vec<QuickSite> = sites
            .into_iter()
            .filter_map(|mut site| {
                site.id = site.id.trim().to_string();
                site.label = site.label.trim().to_string();
                site.url = site.url.trim().to_string();
                site.icon = site
                    .icon
                    .map(|i| i.trim().to_string())
                    .filter(|i| !i.is_empty());
                if site.id.is_empty() || site.url.is_empty() || !seen.insert(site.id.clone()) {
                    return None;
                }
                if site.label.is_empty() {
                    site.label = site.url.clone();
                }
                Some(site)
            })
            .take(MAX_QUICK_SITES)
            .collect();
        settings.quick_sites = Some(cleaned);
    }
    settings
}

/// Returns the canonical OpenBox tray bubble settings file path.
pub fn tray_bubble_settings_path() -> PathBuf {
    home_dir()
        .join("Library/Application Support/com.starbycove.openbox")
        .join("tray_bubble_settings.json")
}

/// Loads tray bubble settings from `path`, falling back to defaults when absent or malformed.
pub fn load_settings_from_path(path: &Path) -> TrayBubbleSettings {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<TrayBubbleSettings>(&raw).ok())
        .map(sanitize_settings)
        .unwrap_or_default()
}

/// Atomically persists tray bubble settings to `path`.
pub fn save_settings_to_path(path: &Path, settings: &TrayBubbleSettings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建快捷泡泡配置目录失败: {e}"))?;
    }
    let sanitized = sanitize_settings(settings.clone());
    let json = serde_json::to_string_pretty(&sanitized).map_err(|e| e.to_string())?;
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("tray_bubble_settings.json");
    let tmp_name = format!(".{file_name}.{}.tmp", Uuid::new_v4());
    let tmp_path = match path.parent() {
        Some(parent) => parent.join(tmp_name),
        None => PathBuf::from(tmp_name),
    };

    if let Err(e) = std::fs::write(&tmp_path, json) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("写入快捷泡泡配置临时文件失败: {e}"));
    }
    if let Err(e) = std::fs::rename(&tmp_path, path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("保存快捷泡泡配置失败: {e}"));
    }
    Ok(())
}

/// Loads persisted tray bubble settings from disk.
pub fn load_settings() -> TrayBubbleSettings {
    load_settings_from_path(&tray_bubble_settings_path())
}

/// Persists tray bubble settings to disk.
pub fn save_settings(settings: &TrayBubbleSettings) -> Result<(), String> {
    save_settings_to_path(&tray_bubble_settings_path(), settings)
}

struct TrayBubbleController {
    persist_lock: Mutex<()>,
    settings: Mutex<TrayBubbleSettings>,
}

impl TrayBubbleController {
    fn new(settings: TrayBubbleSettings) -> Self {
        Self {
            persist_lock: Mutex::new(()),
            settings: Mutex::new(settings),
        }
    }
}

static TRAY_BUBBLE_CONTROLLER: OnceLock<TrayBubbleController> = OnceLock::new();
static WAV_CACHE: OnceLock<Mutex<HashMap<(BubbleSoundPreset, BubbleSoundKind, u8), Vec<u8>>>> =
    OnceLock::new();

fn controller() -> &'static TrayBubbleController {
    TRAY_BUBBLE_CONTROLLER.get_or_init(|| TrayBubbleController::new(load_settings()))
}

/// Returns the active tray bubble settings in memory (loading from disk on first access).
pub fn current_settings() -> TrayBubbleSettings {
    let ctrl = controller();
    let guard = match ctrl.settings.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    guard.clone()
}

/// Persists and broadcasts updated tray bubble settings across all windows.
pub fn apply_settings(
    app: &tauri::AppHandle,
    settings: TrayBubbleSettings,
) -> Result<TrayBubbleSettings, String> {
    let ctrl = controller();
    let _persist_guard = match ctrl.persist_lock.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };

    let sanitized = sanitize_settings(settings);
    save_settings(&sanitized)?;

    {
        let mut guard = match ctrl.settings.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        *guard = sanitized.clone();
    }

    let _ = app.emit(EVENT_TRAY_BUBBLE_SETTINGS_CHANGED, &sanitized);
    Ok(sanitized)
}

fn attack_envelope(t: f64, attack_sec: f64) -> f64 {
    if attack_sec <= 0.0 || t >= attack_sec {
        1.0
    } else {
        (t / attack_sec).clamp(0.0, 1.0)
    }
}

fn encode_mono_pcm_wav(samples: &[f64]) -> Vec<u8> {
    let data_bytes = (samples.len() * 2) as u32;
    let riff_size = 36 + data_bytes;
    let byte_rate = SAMPLE_RATE * 2;
    let mut wav = Vec::with_capacity(44 + data_bytes as usize);

    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&riff_size.to_le_bytes());
    wav.extend_from_slice(b"WAVE");

    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes()); // PCM fmt chunk length
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM format
    wav.extend_from_slice(&1u16.to_le_bytes()); // Mono
    wav.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
    wav.extend_from_slice(&byte_rate.to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes()); // Block align
    wav.extend_from_slice(&16u16.to_le_bytes()); // Bits per sample

    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_bytes.to_le_bytes());

    for &sample in samples {
        let clamped = if sample.is_finite() {
            sample.clamp(-0.95, 0.95)
        } else {
            0.0
        };
        let pcm = (clamped * i16::MAX as f64).round() as i16;
        wav.extend_from_slice(&pcm.to_le_bytes());
    }

    wav
}

/// Synthesizes a short 16-bit mono PCM WAV buffer matching the frontend WebAudio palette.
pub fn synthesize_bubble_wav(
    preset: BubbleSoundPreset,
    kind: BubbleSoundKind,
    step_index: u8,
) -> Vec<u8> {
    let base_freq = PENTATONIC_FREQS[(step_index as usize) % PENTATONIC_FREQS.len()];

    let samples: Vec<f64> = match (preset, kind) {
        (BubbleSoundPreset::Droplet, BubbleSoundKind::Pop) => {
            let total_samples = ((SAMPLE_RATE as f64) * 0.088) as usize;
            let sweep_sec = 0.052;
            let f0 = base_freq * 0.78;
            let f1 = base_freq * 1.24;
            let mut phase = 0.0;
            let mut out = Vec::with_capacity(total_samples);
            for i in 0..total_samples {
                let t = i as f64 / SAMPLE_RATE as f64;
                let progress = (t / sweep_sec).min(1.0);
                let freq = f0 + (f1 - f0) * (1.0 - (1.0 - progress).powi(2));
                phase += 2.0 * PI * freq / SAMPLE_RATE as f64;
                let env = attack_envelope(t, 0.004) * (-t / 0.028).exp();
                out.push(phase.sin() * env * 0.56);
            }
            out
        }
        (BubbleSoundPreset::Droplet, BubbleSoundKind::Hover) => {
            let total_samples = ((SAMPLE_RATE as f64) * 0.036) as usize;
            let f0 = 980.0;
            let f1 = 1220.0;
            let mut phase = 0.0;
            let mut out = Vec::with_capacity(total_samples);
            for i in 0..total_samples {
                let t = i as f64 / SAMPLE_RATE as f64;
                let progress = (t / 0.028).min(1.0);
                let freq = f0 + (f1 - f0) * progress;
                phase += 2.0 * PI * freq / SAMPLE_RATE as f64;
                let env = attack_envelope(t, 0.0025) * (-t / 0.012).exp();
                out.push(phase.sin() * env * 0.34);
            }
            out
        }
        (BubbleSoundPreset::Droplet, BubbleSoundKind::Collide) => {
            let total_samples = ((SAMPLE_RATE as f64) * 0.040) as usize;
            let f0 = 740.0;
            let f1 = 920.0;
            let mut phase = 0.0;
            let mut out = Vec::with_capacity(total_samples);
            for i in 0..total_samples {
                let t = i as f64 / SAMPLE_RATE as f64;
                let progress = (t / 0.030).min(1.0);
                let freq = f0 + (f1 - f0) * progress;
                phase += 2.0 * PI * freq / SAMPLE_RATE as f64;
                let env = attack_envelope(t, 0.002) * (-t / 0.013).exp();
                out.push(phase.sin() * env * 0.30);
            }
            out
        }
        (BubbleSoundPreset::Droplet, BubbleSoundKind::Click) => {
            let total_samples = ((SAMPLE_RATE as f64) * 0.110) as usize;
            let mut phase1 = 0.0;
            let mut phase2 = 0.0;
            let mut out = Vec::with_capacity(total_samples);
            for i in 0..total_samples {
                let t = i as f64 / SAMPLE_RATE as f64;
                let p1 = (t / 0.046).min(1.0);
                let freq1 = 784.0 + (1046.5 - 784.0) * p1;
                phase1 += 2.0 * PI * freq1 / SAMPLE_RATE as f64;
                let env1 = attack_envelope(t, 0.003) * (-t / 0.024).exp();
                let mut v = phase1.sin() * env1 * 0.48;

                if t >= 0.028 {
                    let t2 = t - 0.028;
                    phase2 += 2.0 * PI * 1174.66 / SAMPLE_RATE as f64;
                    let env2 = attack_envelope(t2, 0.003) * (-t2 / 0.028).exp();
                    v += phase2.sin() * env2 * 0.42;
                }
                out.push(v);
            }
            out
        }
        (BubbleSoundPreset::Marimba, BubbleSoundKind::Pop) => {
            let total_samples = ((SAMPLE_RATE as f64) * 0.130) as usize;
            let mut out = Vec::with_capacity(total_samples);
            for i in 0..total_samples {
                let t = i as f64 / SAMPLE_RATE as f64;
                let atk = attack_envelope(t, 0.0025);
                let fundamental = (2.0 * PI * base_freq * t).sin() * (-t / 0.052).exp() * 0.50;
                let overtone =
                    (2.0 * PI * (base_freq * 3.98) * t).sin() * (-t / 0.016).exp() * 0.16;
                out.push((fundamental + overtone) * atk);
            }
            out
        }
        (BubbleSoundPreset::Marimba, BubbleSoundKind::Hover) => {
            let total_samples = ((SAMPLE_RATE as f64) * 0.044) as usize;
            let mut out = Vec::with_capacity(total_samples);
            for i in 0..total_samples {
                let t = i as f64 / SAMPLE_RATE as f64;
                let atk = attack_envelope(t, 0.002);
                let fundamental = (2.0 * PI * 660.0 * t).sin() * (-t / 0.015).exp() * 0.30;
                let overtone = (2.0 * PI * (660.0 * 3.98) * t).sin() * (-t / 0.008).exp() * 0.09;
                out.push((fundamental + overtone) * atk);
            }
            out
        }
        (BubbleSoundPreset::Marimba, BubbleSoundKind::Collide) => {
            let total_samples = ((SAMPLE_RATE as f64) * 0.044) as usize;
            let mut out = Vec::with_capacity(total_samples);
            for i in 0..total_samples {
                let t = i as f64 / SAMPLE_RATE as f64;
                let atk = attack_envelope(t, 0.002);
                let fundamental = (2.0 * PI * 520.0 * t).sin() * (-t / 0.015).exp() * 0.28;
                let overtone = (2.0 * PI * (520.0 * 3.98) * t).sin() * (-t / 0.008).exp() * 0.08;
                out.push((fundamental + overtone) * atk);
            }
            out
        }
        (BubbleSoundPreset::Marimba, BubbleSoundKind::Click) => {
            let total_samples = ((SAMPLE_RATE as f64) * 0.140) as usize;
            let mut out = Vec::with_capacity(total_samples);
            for i in 0..total_samples {
                let t = i as f64 / SAMPLE_RATE as f64;
                let atk1 = attack_envelope(t, 0.0025);
                let note1 = (2.0 * PI * 659.25 * t).sin() * (-t / 0.048).exp() * 0.42 * atk1;
                let mut v = note1;
                if t >= 0.026 {
                    let t2 = t - 0.026;
                    let atk2 = attack_envelope(t2, 0.0025);
                    let note2 = (2.0 * PI * 987.77 * t2).sin() * (-t2 / 0.052).exp() * 0.38 * atk2;
                    v += note2;
                }
                out.push(v);
            }
            out
        }
    };

    encode_mono_pcm_wav(&samples)
}

fn cached_wav_bytes(
    preset: BubbleSoundPreset,
    kind: BubbleSoundKind,
    step_index: u32,
) -> Vec<u8> {
    let step_mod = (step_index % PENTATONIC_FREQS.len() as u32) as u8;
    let key = (preset, kind, step_mod);
    let cache = WAV_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = match cache.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    guard
        .entry(key)
        .or_insert_with(|| synthesize_bubble_wav(preset, kind, step_mod))
        .clone()
}

/// Plays a short native macOS `NSSound` synthesized PCM WAV when WebAudio is unavailable/suspended.
pub fn play_native_sound(
    app: &tauri::AppHandle,
    kind: &str,
    preset_override: Option<BubbleSoundPreset>,
    step_index: u32,
    intensity: f32,
) -> bool {
    let settings = current_settings();
    if !settings.bubble_sound_enabled {
        return false;
    }

    let preset = preset_override.unwrap_or(settings.bubble_sound_preset);
    let sound_kind = BubbleSoundKind::from_str_lossy(kind);
    let wav = cached_wav_bytes(preset, sound_kind, step_index);
    let base_vol = match sound_kind {
        BubbleSoundKind::Pop => 0.58,
        BubbleSoundKind::Hover => 0.36,
        BubbleSoundKind::Collide => 0.32,
        BubbleSoundKind::Click => 0.65,
    };
    let volume = (base_vol * intensity.clamp(0.2, 1.3)).clamp(0.12, 1.0);

    #[cfg(target_os = "macos")]
    {
        let _ = app.run_on_main_thread(move || {
            use objc2::rc::Retained;
            use objc2::AnyThread;
            use objc2_app_kit::NSSound;
            use objc2_foundation::NSData;
            use std::cell::RefCell;

            thread_local! {
                static ACTIVE_SOUNDS: RefCell<Vec<Retained<NSSound>>> = const { RefCell::new(Vec::new()) };
            }

            let data = NSData::with_bytes(&wav);
            let Some(sound) = NSSound::initWithData(NSSound::alloc(), &data) else {
                return;
            };
            sound.setVolume(volume);
            if sound.play() {
                ACTIVE_SOUNDS.with(|pool| {
                    let mut list = pool.borrow_mut();
                    list.retain(|item| item.isPlaying());
                    if list.len() >= 24 {
                        list.remove(0);
                    }
                    list.push(sound);
                });
            }
        });
        return true;
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, wav, volume);
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_file(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock valid")
            .as_nanos();
        std::env::temp_dir().join(format!("openbox_tray_bubble_{name}_{nanos}.json"))
    }

    #[test]
    fn sanitizes_stagger_bounds_and_unknown_presets() {
        let low = sanitize_settings(TrayBubbleSettings {
            bubble_stagger_ms: 2,
            bubble_sound_enabled: false,
            bubble_sound_preset: BubbleSoundPreset::Marimba,
            wheel_style: WheelStyle::Burst,
            wheel_icon_size: 5,
            quick_sites: None,
        });
        assert_eq!(low.bubble_stagger_ms, MIN_BUBBLE_STAGGER_MS);
        assert!(!low.bubble_sound_enabled);
        assert_eq!(low.bubble_sound_preset, BubbleSoundPreset::Marimba);

        let high = sanitize_settings(TrayBubbleSettings {
            bubble_stagger_ms: 240,
            bubble_sound_enabled: true,
            bubble_sound_preset: BubbleSoundPreset::Droplet,
            wheel_style: WheelStyle::Counterclockwise,
            wheel_icon_size: 500,
            quick_sites: None,
        });
        assert_eq!(high.bubble_stagger_ms, MAX_BUBBLE_STAGGER_MS);
        assert_eq!(low.wheel_icon_size, MIN_WHEEL_ICON_SIZE);
        assert_eq!(high.wheel_icon_size, MAX_WHEEL_ICON_SIZE);

        let parsed: TrayBubbleSettings = serde_json::from_str(
            r#"{"bubbleStaggerMs":42,"bubbleSoundEnabled":false,"bubbleSoundPreset":"unknown","wheelStyle":"clockwise"}"#,
        )
        .expect("parse tolerant json");
        assert_eq!(parsed.bubble_stagger_ms, 42);
        assert!(!parsed.bubble_sound_enabled);
        assert_eq!(parsed.bubble_sound_preset, BubbleSoundPreset::Droplet);
        // v0.0.24 saved "clockwise"; it maps to the style that replaced it.
        assert_eq!(parsed.wheel_style, WheelStyle::Counterclockwise);
        assert_eq!(parsed.wheel_icon_size, DEFAULT_WHEEL_ICON_SIZE);
    }

    #[test]
    fn sanitizes_quick_sites() {
        let site = |id: &str, label: &str, url: &str| QuickSite {
            id: id.into(),
            label: label.into(),
            url: url.into(),
            icon: Some("  ".into()),
            supports_auth_user: false,
            group: None,
        };
        let out = sanitize_settings(TrayBubbleSettings {
            quick_sites: Some(vec![
                site(" a ", " A ", " https://a.com "),
                site("a", "dup", "https://dup.com"),
                site("b", "", "https://b.com"),
                site("c", "no url", "  "),
            ]),
            ..TrayBubbleSettings::default()
        });
        let sites = out.quick_sites.expect("kept");
        assert_eq!(sites.len(), 2);
        assert_eq!(sites[0].id, "a");
        assert_eq!(sites[0].label, "A");
        assert_eq!(sites[0].url, "https://a.com");
        assert_eq!(sites[0].icon, None);
        assert_eq!(sites[1].label, "https://b.com");

        let legacy: TrayBubbleSettings =
            serde_json::from_str(r#"{"bubbleStaggerMs":30}"#).expect("parse legacy");
        assert_eq!(legacy.quick_sites, None);
    }

    #[test]
    fn persists_and_reloads_bubble_settings_atomically() {
        let path = temp_file("persist");
        let missing = load_settings_from_path(&path);
        assert_eq!(missing, TrayBubbleSettings::default());

        let expected = TrayBubbleSettings {
            bubble_stagger_ms: 50,
            bubble_sound_enabled: false,
            bubble_sound_preset: BubbleSoundPreset::Marimba,
            wheel_style: WheelStyle::Burst,
            wheel_icon_size: 40,
            quick_sites: Some(vec![QuickSite {
                id: "gmail".into(),
                label: "Gmail".into(),
                url: "https://mail.google.com".into(),
                icon: Some("gmail".into()),
                supports_auth_user: true,
                group: Some("google".into()),
            }]),
        };
        save_settings_to_path(&path, &expected).expect("save succeeds");
        let loaded = load_settings_from_path(&path);
        assert_eq!(loaded, expected);

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn synthesizes_valid_non_silent_wav_for_all_presets_and_kinds() {
        let presets = [BubbleSoundPreset::Droplet, BubbleSoundPreset::Marimba];
        let kinds = [
            BubbleSoundKind::Pop,
            BubbleSoundKind::Hover,
            BubbleSoundKind::Collide,
            BubbleSoundKind::Click,
        ];

        for preset in presets {
            for kind in kinds {
                for step in [0u8, 4, 8] {
                    let wav = synthesize_bubble_wav(preset, kind, step);
                    assert!(wav.len() > 44, "wav must contain header and PCM samples");
                    assert_eq!(&wav[0..4], b"RIFF");
                    assert_eq!(&wav[8..12], b"WAVE");
                    assert_eq!(&wav[12..16], b"fmt ");
                    assert_eq!(&wav[36..40], b"data");

                    let riff_len = u32::from_le_bytes(wav[4..8].try_into().unwrap()) as usize;
                    let data_len = u32::from_le_bytes(wav[40..44].try_into().unwrap()) as usize;
                    assert_eq!(riff_len + 8, wav.len());
                    assert_eq!(data_len + 44, wav.len());
                    assert_eq!(data_len % 2, 0);

                    let peak = wav[44..]
                        .chunks_exact(2)
                        .map(|chunk| i16::from_le_bytes([chunk[0], chunk[1]]).unsigned_abs())
                        .max()
                        .unwrap_or(0);
                    assert!(
                        peak > 500,
                        "expected audible waveform for {preset:?}/{kind:?}, got peak {peak}"
                    );
                }
            }
        }
    }
}
