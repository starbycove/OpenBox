import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  AlertCircle,
  Check,
  Play,
  Sparkles,
  Volume2,
  VolumeX,
} from "lucide-react";
import { api } from "@/api";
import { GoogleServiceIcon } from "@/components/GoogleServiceIcons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { GOOGLE_BUILTIN_SERVICES } from "@/lib/googleServices";
import { playBubbleSound, primeBubbleAudio } from "@/lib/trayBubbleAudio";
import {
  DEFAULT_TRAY_BUBBLE_SETTINGS,
  MAX_BUBBLE_STAGGER_MS,
  MIN_BUBBLE_STAGGER_MS,
  TRAY_BUBBLE_SETTINGS_CHANGED_EVENT,
  TRAY_BUBBLE_SOUND_PRESETS,
  TRAY_BUBBLE_SPEED_PRESETS,
  TRAY_BUBBLE_STORAGE_KEY,
  formatBubbleLaunchSummary,
  getSpeedPresetLabel,
  sanitizeTrayBubbleSettings,
} from "@/lib/trayBubbleConfig";
import { computeTrayBubbleLayout } from "@/lib/trayBubbleLayout";
import { cn } from "@/lib/utils";
import type {
  BubbleSoundPreset,
  ThemeMode,
  TrayBubbleSettings,
} from "@/types";

interface TrayBubbleSettingsCardProps {
  theme?: ThemeMode;
}

const SLIDER_DEBOUNCE_MS = 180;
const MINI_CARD_WIDTH = 172;
const MINI_CARD_HEIGHT = 114;
const MINI_STAGE_WIDTH = 312;
const MINI_STAGE_HEIGHT = 204;

export function TrayBubbleSettingsCard({
  theme = "light",
}: TrayBubbleSettingsCardProps) {
  const [settings, setSettings] = useState<TrayBubbleSettings>(
    DEFAULT_TRAY_BUBBLE_SETTINGS
  );
  const [loaded, setLoaded] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [previewRunId, setPreviewRunId] = useState(0);
  const [previewExpanded, setPreviewExpanded] = useState(true);
  const [revealedCount, setRevealedCount] = useState(12);

  const sliderDebounceRef = useRef<number | null>(null);
  const savedBadgeTimerRef = useRef<number | null>(null);
  const previewTimersRef = useRef<number[]>([]);
  const saveSeqRef = useRef(0);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const clearPreviewTimers = useCallback(() => {
    for (const tid of previewTimersRef.current) {
      window.clearTimeout(tid);
    }
    previewTimersRef.current = [];
  }, []);

  const markSaved = useCallback(() => {
    setSaveState("saved");
    if (savedBadgeTimerRef.current !== null) {
      window.clearTimeout(savedBadgeTimerRef.current);
    }
    savedBadgeTimerRef.current = window.setTimeout(() => {
      setSaveState("idle");
      savedBadgeTimerRef.current = null;
    }, 2000);
  }, []);

  const persistSettings = useCallback(
    async (next: TrayBubbleSettings) => {
      const sanitized = sanitizeTrayBubbleSettings(next);
      const seq = ++saveSeqRef.current;
      setSaveState("saving");
      setErrorText(null);
      try {
        const saved = sanitizeTrayBubbleSettings(
          await api.setTrayBubbleSettings(sanitized)
        );
        if (seq === saveSeqRef.current) {
          setSettings(saved);
          markSaved();
        }
      } catch (e) {
        if (seq === saveSeqRef.current) {
          setSaveState("idle");
          setErrorText(`保存快捷泡泡配置失败: ${String(e)}`);
        }
      }
    },
    [markSaved]
  );

  // Initial load + cross-window & cross-tab bidirectional sync
  useEffect(() => {
    let mounted = true;
    api
      .getTrayBubbleSettings()
      .then((res) => {
        if (!mounted) return;
        setSettings(sanitizeTrayBubbleSettings(res));
        setLoaded(true);
      })
      .catch(() => {
        if (mounted) setLoaded(true);
      });

    const unlistenPromise = listen<TrayBubbleSettings>(
      TRAY_BUBBLE_SETTINGS_CHANGED_EVENT,
      (event) => {
        setSettings(sanitizeTrayBubbleSettings(event.payload));
      }
    );

    const onStorage = (e: StorageEvent) => {
      if (e.key === TRAY_BUBBLE_STORAGE_KEY && e.newValue) {
        try {
          setSettings(
            sanitizeTrayBubbleSettings(
              JSON.parse(e.newValue) as Partial<TrayBubbleSettings>
            )
          );
        } catch {
          // ignore
        }
      }
    };
    window.addEventListener("storage", onStorage);

    return () => {
      mounted = false;
      void unlistenPromise.then((fn) => fn()).catch(() => {});
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  useEffect(() => {
    return () => {
      clearPreviewTimers();
      if (sliderDebounceRef.current !== null) {
        window.clearTimeout(sliderDebounceRef.current);
      }
      if (savedBadgeTimerRef.current !== null) {
        window.clearTimeout(savedBadgeTimerRef.current);
      }
    };
  }, [clearPreviewTimers]);

  const triggerPreviewDemo = useCallback(
    (overrideSettings?: TrayBubbleSettings, withAudio: boolean = true) => {
      const activeSettings = sanitizeTrayBubbleSettings(
        overrideSettings ?? settingsRef.current
      );
      clearPreviewTimers();
      setPreviewExpanded(false);
      setRevealedCount(0);
      setPreviewRunId((id) => id + 1);

      if (withAudio) {
        primeBubbleAudio({ fromUserGesture: true });
      }

      const startTimer = window.setTimeout(() => {
        setPreviewExpanded(true);
        GOOGLE_BUILTIN_SERVICES.forEach((_, idx) => {
          const delay = idx * activeSettings.bubbleStaggerMs;
          const tid = window.setTimeout(() => {
            setRevealedCount((prev) => Math.max(prev, idx + 1));
            if (withAudio) {
              playBubbleSound({
                kind: "pop",
                settings: activeSettings,
                stepIndex: idx,
                fromUserGesture: true,
              });
            }
          }, delay);
          previewTimersRef.current.push(tid);
        });
      }, 36);
      previewTimersRef.current.push(startTimer);
    },
    [clearPreviewTimers]
  );

  const handleSelectSpeedPreset = (staggerMs: number) => {
    if (sliderDebounceRef.current !== null) {
      window.clearTimeout(sliderDebounceRef.current);
      sliderDebounceRef.current = null;
    }
    const next = sanitizeTrayBubbleSettings({
      ...settings,
      bubbleStaggerMs: staggerMs,
    });
    setSettings(next);
    void persistSettings(next);
    triggerPreviewDemo(next, true);
  };

  const handleSliderChange = (rawVal: number) => {
    const next = sanitizeTrayBubbleSettings({
      ...settings,
      bubbleStaggerMs: rawVal,
    });
    setSettings(next);
    if (sliderDebounceRef.current !== null) {
      window.clearTimeout(sliderDebounceRef.current);
    }
    sliderDebounceRef.current = window.setTimeout(() => {
      sliderDebounceRef.current = null;
      void persistSettings(next);
    }, SLIDER_DEBOUNCE_MS);
  };

  const handleSliderCommit = () => {
    if (sliderDebounceRef.current !== null) {
      window.clearTimeout(sliderDebounceRef.current);
      sliderDebounceRef.current = null;
      void persistSettings(settingsRef.current);
    }
    triggerPreviewDemo(settingsRef.current, true);
  };

  const handleToggleSound = () => {
    primeBubbleAudio({ fromUserGesture: true });
    const next = sanitizeTrayBubbleSettings({
      ...settings,
      bubbleSoundEnabled: !settings.bubbleSoundEnabled,
    });
    setSettings(next);
    void persistSettings(next);
    if (next.bubbleSoundEnabled) {
      playBubbleSound({
        kind: "click",
        settings: next,
        fromUserGesture: true,
      });
    }
  };

  const handleSelectSoundPreset = (preset: BubbleSoundPreset) => {
    primeBubbleAudio({ fromUserGesture: true });
    const next = sanitizeTrayBubbleSettings({
      ...settings,
      bubbleSoundPreset: preset,
    });
    setSettings(next);
    void persistSettings(next);
    triggerPreviewDemo(next, true);
  };

  // Scale the exact 12-site U-ring layout into the mini interactive stage
  const miniAnchors = useMemo(() => {
    const full = computeTrayBubbleLayout(12, 420);
    const scaleX = MINI_CARD_WIDTH / full.cardRect.width;
    const scaleY = MINI_CARD_HEIGHT / full.cardRect.height;
    const miniCardX = (MINI_STAGE_WIDTH - MINI_CARD_WIDTH) / 2;
    const miniCardY = 14;
    return full.anchors.map((a) => ({
      x: miniCardX + (a.x - full.cardRect.x) * scaleX,
      y: miniCardY + (a.y - full.cardRect.y) * scaleY,
    }));
  }, []);

  const miniStageBgClass =
    theme === "dark"
      ? "border-[#2b2b36] bg-gradient-to-b from-[#17171e] to-[#121217]"
      : theme === "warm"
      ? "border-[#e3ddd0] bg-gradient-to-b from-[#f4efe4] to-[#ece6d9]"
      : "border-slate-200/90 bg-gradient-to-b from-slate-100/90 to-slate-200/75";

  const miniBubbleClass =
    theme === "dark"
      ? "border-white/20 bg-[#272732]/90 shadow-md"
      : theme === "warm"
      ? "border-[#fffdf8] bg-[#fffdf7]/95 shadow-md ring-1 ring-[#6c553b]/10"
      : "border-white bg-white/92 shadow-md ring-1 ring-black/5";

  const launchSummary = formatBubbleLaunchSummary(settings.bubbleStaggerMs, 12);
  const presetLabel = getSpeedPresetLabel(settings.bubbleStaggerMs);

  return (
    <Card data-testid="tray-bubble-settings-card">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            <CardTitle>菜单栏快捷泡泡</CardTitle>
            <Badge
              variant="secondary"
              data-testid="bubble-speed-summary-badge"
              className="font-mono text-[10.5px] tabular-nums"
            >
              {launchSummary}
            </Badge>
          </div>
          <div className="flex items-center gap-2">
            {saveState === "saving" && (
              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                <Spinner className="h-3 w-3" />
                保存中...
              </span>
            )}
            {saveState === "saved" && (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                <Check className="h-3 w-3" />
                已保存
              </span>
            )}
          </div>
        </div>
        <CardDescription>
          调节菜单栏快捷面板悬停 Google 账号头像时外圈 U 形泡泡的弹出节奏与物理音效，并与托盘面板实时同步
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {errorText && (
          <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{errorText}</span>
          </div>
        )}

        {/* 1. Speed Presets + Fine Range Slider */}
        <div className="space-y-3 rounded-lg border border-border bg-muted/35 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                <span>泡泡弹出速度</span>
                <Badge variant="outline" className="text-[10.5px]">
                  {presetLabel} · {settings.bubbleStaggerMs}ms
                </Badge>
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                控制相邻泡泡依次弹射的间隔（10ms ~ 80ms），数值越小越紧凑利落
              </div>
            </div>
            <span
              data-testid="bubble-speed-readout"
              className="font-mono text-xs font-semibold text-primary tabular-nums"
            >
              {launchSummary}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {TRAY_BUBBLE_SPEED_PRESETS.map((preset) => {
              const active = settings.bubbleStaggerMs === preset.staggerMs;
              return (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`bubble-speed-preset-${preset.id}`}
                  aria-pressed={active}
                  onClick={() => handleSelectSpeedPreset(preset.staggerMs)}
                  className={cn(
                    "flex flex-col items-start gap-0.5 rounded-lg border p-2.5 text-left transition-all cursor-pointer",
                    active
                      ? "border-primary bg-primary/8 ring-1 ring-primary/25 shadow-soft"
                      : "border-border bg-card hover:border-primary/40 hover:bg-accent/40"
                  )}
                >
                  <div className="flex w-full items-center justify-between gap-1">
                    <span className="text-xs font-semibold text-foreground">
                      {preset.label}
                    </span>
                    <span className="font-mono text-[11px] font-medium text-primary tabular-nums">
                      {preset.staggerMs}ms
                    </span>
                  </div>
                  <div className="text-[10.5px] text-muted-foreground">
                    {preset.description}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="space-y-1.5 pt-1">
            <div className="flex items-center gap-3">
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                {MIN_BUBBLE_STAGGER_MS}ms 快
              </span>
              <input
                type="range"
                data-testid="bubble-speed-slider"
                aria-label="泡泡弹出间隔毫秒数"
                min={MIN_BUBBLE_STAGGER_MS}
                max={MAX_BUBBLE_STAGGER_MS}
                step={1}
                value={settings.bubbleStaggerMs}
                onChange={(e) => handleSliderChange(Number(e.target.value))}
                onMouseUp={handleSliderCommit}
                onTouchEnd={handleSliderCommit}
                onKeyUp={handleSliderCommit}
                className="h-1.5 w-full cursor-pointer accent-primary"
              />
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                {MAX_BUBBLE_STAGGER_MS}ms 慢
              </span>
            </div>
          </div>
        </div>

        {/* 2. Sound Toggle & Timbre Selection */}
        <div className="space-y-3 rounded-lg border border-border bg-muted/35 p-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              {settings.bubbleSoundEnabled ? (
                <Volume2 className="mt-0.5 h-4 w-4 text-primary" />
              ) : (
                <VolumeX className="mt-0.5 h-4 w-4 text-muted-foreground" />
              )}
              <div>
                <div className="text-sm font-medium text-foreground">
                  弹出与交互泡泡音效
                </div>
                <div className="text-xs text-muted-foreground">
                  弹出五声音阶连音、悬停微触与点击确认声；也可在快捷面板标题栏随时静音
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2.5">
              <span className="text-xs font-medium text-muted-foreground">
                {settings.bubbleSoundEnabled ? "已开启" : "已静音"}
              </span>
              <button
                type="button"
                role="switch"
                data-testid="settings-bubble-sound-switch"
                aria-checked={settings.bubbleSoundEnabled}
                aria-label="开启或静音快捷泡泡音效"
                disabled={!loaded}
                onClick={handleToggleSound}
                className={cn(
                  "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors cursor-pointer disabled:opacity-50",
                  settings.bubbleSoundEnabled
                    ? "border-primary bg-primary"
                    : "border-border bg-foreground/15"
                )}
              >
                <span
                  className={cn(
                    "pointer-events-none inline-block h-4.5 w-4.5 rounded-full bg-white shadow-sm transition-transform",
                    settings.bubbleSoundEnabled
                      ? "translate-x-[22px]"
                      : "translate-x-[3px]"
                  )}
                />
              </button>
            </div>
          </div>

          <div
            className={cn(
              "grid grid-cols-1 gap-2 sm:grid-cols-2 transition-opacity",
              !settings.bubbleSoundEnabled && "opacity-55"
            )}
          >
            {TRAY_BUBBLE_SOUND_PRESETS.map((option) => {
              const active = settings.bubbleSoundPreset === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  data-testid={`bubble-sound-preset-${option.id}`}
                  aria-pressed={active}
                  onClick={() => handleSelectSoundPreset(option.id)}
                  className={cn(
                    "flex flex-col items-start gap-0.5 rounded-lg border p-2.5 text-left transition-all cursor-pointer",
                    active
                      ? "border-primary bg-primary/8 ring-1 ring-primary/25 shadow-soft"
                      : "border-border bg-card hover:border-primary/40 hover:bg-accent/40"
                  )}
                >
                  <div className="flex w-full items-center justify-between gap-1">
                    <span className="text-xs font-semibold text-foreground">
                      {option.label}
                    </span>
                    {active && <Check className="h-3.5 w-3.5 text-primary" />}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {option.description}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 3. Built-In Mini Interactive Preview & Sound Audition */}
        <div className="space-y-2.5 rounded-lg border border-border bg-muted/30 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-foreground">
                外圈 U 形弹出预览试播
              </div>
              <div className="text-[11px] text-muted-foreground">
                点击「预览试播」或迷你头像，按当前速度和音色实时试看 12 个泡泡依次弹出效果
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              data-testid="bubble-preview-play-button"
              onClick={() => triggerPreviewDemo(settings, true)}
              className="h-7 px-2.5 text-xs"
            >
              <Play className="h-3 w-3" />
              预览试播
            </Button>
          </div>

          <div
            data-testid="bubble-mini-preview-stage"
            data-run-id={previewRunId}
            className={cn(
              "relative mx-auto overflow-hidden rounded-xl border transition-colors",
              miniStageBgClass
            )}
            style={{
              width: `${MINI_STAGE_WIDTH}px`,
              height: `${MINI_STAGE_HEIGHT}px`,
            }}
          >
            {/* Mini stylized popover card */}
            <div
              className="absolute rounded-xl border border-border bg-popover/95 p-2 shadow-soft"
              style={{
                left: `${(MINI_STAGE_WIDTH - MINI_CARD_WIDTH) / 2}px`,
                top: "14px",
                width: `${MINI_CARD_WIDTH}px`,
                height: `${MINI_CARD_HEIGHT}px`,
              }}
            >
              <div className="flex items-center justify-between border-b border-border/70 pb-1.5">
                <span className="text-[10px] font-semibold text-foreground">
                  OpenBox 快捷面板
                </span>
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              </div>
              <div className="mt-2 grid grid-cols-2 gap-1">
                <div className="h-4 rounded-sm bg-muted/70" />
                <div className="h-4 rounded-sm bg-muted/70" />
              </div>
              <button
                type="button"
                onClick={() => triggerPreviewDemo(settings, true)}
                aria-label="点击迷你头像重播泡泡动画"
                className="mt-2 flex w-full items-center gap-1.5 rounded-md border border-primary/40 bg-primary/8 px-1.5 py-1 text-left transition-colors hover:bg-primary/14 cursor-pointer"
              >
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-[9px] font-bold text-primary-foreground ring-2 ring-primary/35">
                  A
                </span>
                <span className="min-w-0 flex-1 truncate text-[10px] font-medium text-foreground">
                  主力开发 · Work
                </span>
              </button>
            </div>

            {/* 12 Mini U-Orbit Micro Bubbles */}
            {GOOGLE_BUILTIN_SERVICES.map((svc, idx) => {
              const target = miniAnchors[idx];
              const originX = (MINI_STAGE_WIDTH - MINI_CARD_WIDTH) / 2 + 24;
              const originY = 92;
              const isVisible = previewExpanded && idx < revealedCount;
              const cx = isVisible ? target.x : originX;
              const cy = isVisible ? target.y : originY;
              const size = 24;
              const half = size / 2;

              return (
                <div
                  key={svc.key}
                  data-testid={`mini-preview-bubble-${svc.key}`}
                  data-revealed={isVisible ? "true" : "false"}
                  style={{
                    width: `${size}px`,
                    height: `${size}px`,
                    left: 0,
                    top: 0,
                    transform: `translate3d(${(cx - half).toFixed(1)}px, ${(cy - half).toFixed(1)}px, 0) scale(${isVisible ? 1 : 0.35})`,
                    opacity: isVisible ? 1 : 0,
                    transition:
                      "transform 320ms cubic-bezier(0.22, 1.32, 0.36, 1), opacity 140ms ease-out",
                  }}
                  className={cn(
                    "pointer-events-none absolute flex items-center justify-center rounded-full border",
                    miniBubbleClass
                  )}
                >
                  <GoogleServiceIcon service={svc.key} className="h-3 w-3" />
                </div>
              );
            })}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
