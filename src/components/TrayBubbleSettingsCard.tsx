import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  AlertCircle,
  Check,
  Expand,
  Play,
  RotateCcw,
  Sparkles,
  Volume2,
  VolumeX,
} from "lucide-react";
import { api } from "@/api";
import { QuickWheel, type WheelOwner } from "@/components/QuickWheel";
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
import { computeWheelLayout } from "@/lib/wheelLayout";
import { wheelLaunchDurationMs } from "@/lib/wheelMotion";
import { resolveQuickSites } from "@/lib/quickSites";
import { playBubbleSound, primeBubbleAudio } from "@/lib/trayBubbleAudio";
import {
  DEFAULT_TRAY_BUBBLE_SETTINGS,
  DEFAULT_WHEEL_ICON_SIZE,
  MAX_BUBBLE_STAGGER_MS,
  MAX_WHEEL_ICON_SIZE,
  MIN_BUBBLE_STAGGER_MS,
  MIN_WHEEL_ICON_SIZE,
  TRAY_BUBBLE_SETTINGS_CHANGED_EVENT,
  TRAY_BUBBLE_SOUND_PRESETS,
  TRAY_BUBBLE_SPEED_PRESETS,
  TRAY_BUBBLE_STORAGE_KEY,
  WHEEL_STYLES,
  getSpeedPresetLabel,
  sanitizeTrayBubbleSettings,
} from "@/lib/trayBubbleConfig";
import { cn } from "@/lib/utils";
import type {
  BubbleSoundPreset,
  TrayBubbleSettings,
  WheelStyle,
} from "@/types";

const SLIDER_DEBOUNCE_MS = 180;
const PREVIEW_SCALE = 0.62;
const PREVIEW_MARGIN = 10;

export function TrayBubbleSettingsCard() {
  const [settings, setSettings] = useState<TrayBubbleSettings>(
    DEFAULT_TRAY_BUBBLE_SETTINGS
  );
  const [loaded, setLoaded] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [previewRunId, setPreviewRunId] = useState(0);

  const sliderDebounceRef = useRef<number | null>(null);
  const savedBadgeTimerRef = useRef<number | null>(null);
  const saveSeqRef = useRef(0);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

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
          setErrorText(`保存快捷圆盘配置失败: ${String(e)}`);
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
      if (sliderDebounceRef.current !== null) {
        window.clearTimeout(sliderDebounceRef.current);
      }
      if (savedBadgeTimerRef.current !== null) {
        window.clearTimeout(savedBadgeTimerRef.current);
      }
    };
  }, []);

  const replayPreview = () => {
    primeBubbleAudio({ fromUserGesture: true });
    setPreviewRunId((id) => id + 1);
  };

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
    replayPreview();
  };

  const handleSliderChange = (
    patch: Partial<Pick<TrayBubbleSettings, "bubbleStaggerMs" | "wheelIconSize">>
  ) => {
    const next = sanitizeTrayBubbleSettings({ ...settings, ...patch });
    setSettings(next);
    if (sliderDebounceRef.current !== null) {
      window.clearTimeout(sliderDebounceRef.current);
    }
    sliderDebounceRef.current = window.setTimeout(() => {
      sliderDebounceRef.current = null;
      void persistSettings(next);
    }, SLIDER_DEBOUNCE_MS);
  };

  const commitSlider = () => {
    if (sliderDebounceRef.current === null) return;
    window.clearTimeout(sliderDebounceRef.current);
    sliderDebounceRef.current = null;
    void persistSettings(settingsRef.current);
  };

  const handleSpeedCommit = () => {
    commitSlider();
    replayPreview();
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

  const handleSelectStyle = (wheelStyle: WheelStyle) => {
    const next = sanitizeTrayBubbleSettings({ ...settings, wheelStyle });
    setSettings(next);
    void persistSettings(next);
    replayPreview();
  };

  const handleSelectSoundPreset = (preset: BubbleSoundPreset) => {
    primeBubbleAudio({ fromUserGesture: true });
    const next = sanitizeTrayBubbleSettings({
      ...settings,
      bubbleSoundPreset: preset,
    });
    setSettings(next);
    void persistSettings(next);
    replayPreview();
  };

  const sites = useMemo(() => resolveQuickSites(settings), [settings]);
  const layout = useMemo(() => computeWheelLayout(sites, 600, settings.wheelIconSize), [settings.wheelIconSize, sites]);
  const previewOwner = useMemo<WheelOwner>(
    () => ({
      id: `preview-${previewRunId}`,
      name: "A",
      target: "预览",
      avatarUrl: null,
      color: null,
    }),
    [previewRunId]
  );
  // Stay silent until the user plays the preview.
  const previewSettings = useMemo(
    () => (previewRunId === 0 ? { ...settings, bubbleSoundEnabled: false } : settings),
    [previewRunId, settings]
  );
  const launchSummary = `${sites.length} 个约 ${(
    wheelLaunchDurationMs(layout.slots, settings.bubbleStaggerMs, settings.wheelStyle) / 1000
  ).toFixed(2)}s 展开`;
  const presetLabel = getSpeedPresetLabel(settings.bubbleStaggerMs);

  return (
    <Card data-testid="tray-bubble-settings-card">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            <CardTitle>菜单栏快捷圆盘</CardTitle>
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
          调节在菜单栏面板悬停 Google 账号头像时，快捷网站圆盘的展开方式、图标大小、速度与音效
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {errorText && (
          <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{errorText}</span>
          </div>
        )}

        {/* Opening style */}
        <div className="space-y-3 rounded-lg border border-border bg-muted/35 p-3.5">
          <div className="text-sm font-medium text-foreground">展开方式</div>
          <div className="grid grid-cols-2 gap-2">
            {WHEEL_STYLES.map((style) => {
              const active = settings.wheelStyle === style.id;
              return (
                <button
                  key={style.id}
                  type="button"
                  data-testid={`wheel-style-${style.id}`}
                  aria-pressed={active}
                  onClick={() => handleSelectStyle(style.id)}
                  className={cn(
                    "flex items-center gap-2.5 rounded-lg border p-2.5 text-left transition-all cursor-pointer",
                    active
                      ? "border-primary bg-primary/8 ring-1 ring-primary/25 shadow-soft"
                      : "border-border bg-card hover:border-primary/40 hover:bg-accent/40"
                  )}
                >
                  {style.id === "burst" ? (
                    <Expand className="h-4 w-4 shrink-0 text-primary" />
                  ) : (
                    <RotateCcw className="h-4 w-4 shrink-0 text-primary" />
                  )}
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold text-foreground">
                      {style.label}
                    </span>
                    <span className="block text-[10.5px] text-muted-foreground">
                      {style.description}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Icon size */}
        <div className="space-y-2.5 rounded-lg border border-border bg-muted/35 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-sm font-medium text-foreground">图标大小</div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                下方预览会跟着变；网站太多放不下时会自动缩小
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {settings.wheelIconSize !== DEFAULT_WHEEL_ICON_SIZE && (
                <button
                  type="button"
                  data-testid="wheel-icon-size-reset"
                  onClick={() => {
                    handleSliderChange({ wheelIconSize: DEFAULT_WHEEL_ICON_SIZE });
                  }}
                  className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground"
                >
                  恢复默认
                </button>
              )}
              <span
                data-testid="wheel-icon-size-readout"
                className="font-mono text-xs font-semibold text-primary tabular-nums"
              >
                {settings.wheelIconSize}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="shrink-0 text-[11px] text-muted-foreground">小</span>
            <input
              type="range"
              data-testid="wheel-icon-size-slider"
              aria-label="圆盘图标大小"
              min={MIN_WHEEL_ICON_SIZE}
              max={MAX_WHEEL_ICON_SIZE}
              step={1}
              value={settings.wheelIconSize}
              onChange={(e) => handleSliderChange({ wheelIconSize: Number(e.target.value) })}
              onMouseUp={commitSlider}
              onTouchEnd={commitSlider}
              onKeyUp={commitSlider}
              className="h-1.5 w-full cursor-pointer accent-primary"
            />
            <span className="shrink-0 text-[11px] text-muted-foreground">大</span>
          </div>
        </div>

        {/* Live preview */}
        <div className="space-y-2.5 rounded-lg border border-border bg-muted/30 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-foreground">
                展开效果预览
              </div>
              <div className="text-[11px] text-muted-foreground">
                按当前设置播放，也可以把鼠标移上去试试放大效果
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              data-testid="bubble-preview-play-button"
              onClick={replayPreview}
              className="h-7 px-2.5 text-xs"
            >
              <Play className="h-3 w-3" />
              预览试播
            </Button>
          </div>

          <div
            data-testid="bubble-mini-preview-stage"
            className="relative mx-auto max-w-full overflow-hidden"
            style={{
              width: (layout.plateRadius + PREVIEW_MARGIN) * 2 * PREVIEW_SCALE,
              height: ((layout.plateRadius + PREVIEW_MARGIN) * 2 + 18) * PREVIEW_SCALE,
            }}
          >
            <div
              className="absolute origin-top-left"
              style={{
                left: (layout.plateRadius + PREVIEW_MARGIN - layout.hub.x) * PREVIEW_SCALE,
                top: (layout.plateRadius + PREVIEW_MARGIN - layout.hub.y) * PREVIEW_SCALE,
                width: layout.stageWidth,
                height: layout.stageHeight,
                transform: `scale(${PREVIEW_SCALE})`,
              }}
            >
              <QuickWheel
                owner={previewOwner}
                sites={sites}
                layout={layout}
                origin={layout.hub}
                settings={previewSettings}
                onHubClick={replayPreview}
              />
            </div>
          </div>
        </div>

        {/* Speed Presets + Fine Range Slider */}
        <div className="space-y-3 rounded-lg border border-border bg-muted/35 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                <span>圆盘展开速度</span>
                <Badge variant="outline" className="text-[10.5px]">
                  {presetLabel} · {settings.bubbleStaggerMs}ms
                </Badge>
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                数值越小展开越快（10ms ~ 80ms）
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
                aria-label="圆盘展开速度"
                min={MIN_BUBBLE_STAGGER_MS}
                max={MAX_BUBBLE_STAGGER_MS}
                step={1}
                value={settings.bubbleStaggerMs}
                onChange={(e) => handleSliderChange({ bubbleStaggerMs: Number(e.target.value) })}
                onMouseUp={handleSpeedCommit}
                onTouchEnd={handleSpeedCommit}
                onKeyUp={handleSpeedCommit}
                className="h-1.5 w-full cursor-pointer accent-primary"
              />
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                {MAX_BUBBLE_STAGGER_MS}ms 慢
              </span>
            </div>
          </div>
        </div>

        {/* Sound Toggle & Timbre Selection */}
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
                  展开与悬停音效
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
                aria-label="开启或静音快捷圆盘音效"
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
      </CardContent>
    </Card>
  );
}
