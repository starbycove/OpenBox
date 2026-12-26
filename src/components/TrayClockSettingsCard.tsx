import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  AlertCircle,
  BatteryCharging,
  Check,
  Clock,
  RotateCcw,
  Wifi,
} from "lucide-react";
import { api } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import {
  DEFAULT_CUSTOM_CLOCK_FORMAT,
  DEFAULT_TRAY_CLOCK_SETTINGS,
  MAX_CUSTOM_FORMAT_CHARS,
  TRAY_CLOCK_PRESETS,
  TRAY_CLOCK_SETTINGS_CHANGED_EVENT,
  TRAY_CLOCK_TOKEN_CHIPS,
  formatBeijingClock,
  formatBeijingTemplate,
  formatBeijingTooltip,
  getEffectiveClockTemplate,
  needsSecondTicks,
  sanitizeCustomFormat,
  sanitizeTrayClockSettings,
  validateCustomTemplate,
} from "@/lib/trayClockFormat";
import { cn } from "@/lib/utils";
import type {
  ThemeMode,
  TrayClockFormatPreset,
  TrayClockSettings,
} from "@/types";

interface TrayClockSettingsCardProps {
  theme?: ThemeMode;
}

const CUSTOM_DEBOUNCE_MS = 450;

export function TrayClockSettingsCard({
  theme = "light",
}: TrayClockSettingsCardProps) {
  const [settings, setSettings] = useState<TrayClockSettings>(
    DEFAULT_TRAY_CLOCK_SETTINGS
  );
  const [customDraft, setCustomDraft] = useState<string>(
    DEFAULT_TRAY_CLOCK_SETTINGS.custom_format
  );
  const [loaded, setLoaded] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [now, setNow] = useState<Date>(() => new Date());

  const inputRef = useRef<HTMLInputElement | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const savedBadgeTimerRef = useRef<number | null>(null);
  const pendingCustomSaveRef = useRef(false);
  const latestSettingsRef = useRef<TrayClockSettings>(DEFAULT_TRAY_CLOCK_SETTINGS);
  const latestCustomDraftRef = useRef<string>(
    DEFAULT_TRAY_CLOCK_SETTINGS.custom_format
  );
  const saveSeqRef = useRef(0);

  latestSettingsRef.current = settings;
  latestCustomDraftRef.current = customDraft;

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
    async (next: TrayClockSettings, syncDraftFromResponse: boolean) => {
      const sanitized = sanitizeTrayClockSettings(next);
      const seq = ++saveSeqRef.current;
      setSaveState("saving");
      setErrorText(null);
      try {
        const saved = sanitizeTrayClockSettings(
          await api.setTrayClockSettings(sanitized)
        );
        if (seq === saveSeqRef.current) {
          setSettings(saved);
          if (syncDraftFromResponse && !pendingCustomSaveRef.current) {
            setCustomDraft(saved.custom_format);
          }
          markSaved();
        }
      } catch (e) {
        if (seq === saveSeqRef.current) {
          setSaveState("idle");
          setErrorText(`保存菜单栏时钟配置失败: ${String(e)}`);
        }
      }
    },
    [markSaved]
  );

  // Initial load + real-time bidirectional sync from tray right-click menu
  useEffect(() => {
    let mounted = true;
    api
      .getTrayClockSettings()
      .then((res) => {
        if (!mounted) return;
        const normalized = sanitizeTrayClockSettings(res);
        setSettings(normalized);
        setCustomDraft(normalized.custom_format);
        setLoaded(true);
      })
      .catch(() => {
        if (mounted) setLoaded(true);
      });

    const unlistenPromise = listen<TrayClockSettings>(
      TRAY_CLOCK_SETTINGS_CHANGED_EVENT,
      (event) => {
        const normalized = sanitizeTrayClockSettings(event.payload);
        setSettings((prev) =>
          pendingCustomSaveRef.current
            ? {
                ...normalized,
                custom_format: prev.custom_format,
              }
            : normalized
        );
        if (!pendingCustomSaveRef.current) {
          setCustomDraft(normalized.custom_format);
        }
      }
    );

    return () => {
      mounted = false;
      void unlistenPromise.then((fn) => fn()).catch(() => {});
    };
  }, []);

  // Second-aligned tick for live macOS menu bar preview & preset thumbnails
  useEffect(() => {
    let timerId: number | null = null;
    let disposed = false;

    const scheduleTick = () => {
      const currentMs = Date.now();
      const delay = 1000 - (currentMs % 1000) + 20;
      timerId = window.setTimeout(() => {
        if (disposed) return;
        setNow(new Date());
        scheduleTick();
      }, delay);
    };

    scheduleTick();
    return () => {
      disposed = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, []);

  // Flush unsaved custom template debounce on unmount
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (savedBadgeTimerRef.current !== null) {
        window.clearTimeout(savedBadgeTimerRef.current);
        savedBadgeTimerRef.current = null;
      }
      if (pendingCustomSaveRef.current) {
        pendingCustomSaveRef.current = false;
        const payload = sanitizeTrayClockSettings({
          ...latestSettingsRef.current,
          custom_format: latestCustomDraftRef.current,
        });
        void api.setTrayClockSettings(payload).catch(() => {});
      }
    };
  }, []);

  const flushCustomSave = useCallback(
    (overrideDraft?: string) => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      const nextDraft = sanitizeCustomFormat(
        overrideDraft ?? latestCustomDraftRef.current
      );
      if (
        !pendingCustomSaveRef.current &&
        nextDraft === latestSettingsRef.current.custom_format
      ) {
        return;
      }
      pendingCustomSaveRef.current = false;
      const nextSettings: TrayClockSettings = {
        ...latestSettingsRef.current,
        custom_format: nextDraft,
      };
      setSettings(nextSettings);
      void persistSettings(nextSettings, false);
    },
    [persistSettings]
  );

  const scheduleCustomSave = useCallback(
    (nextDraft: string) => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
      pendingCustomSaveRef.current = true;
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        flushCustomSave(nextDraft);
      }, CUSTOM_DEBOUNCE_MS);
    },
    [flushCustomSave]
  );

  const handleToggleEnabled = () => {
    const next: TrayClockSettings = {
      ...settings,
      show_beijing_clock: !settings.show_beijing_clock,
      custom_format: customDraft,
    };
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    pendingCustomSaveRef.current = false;
    setSettings(next);
    void persistSettings(next, true);
  };

  const handleToggleCentered = () => {
    const next: TrayClockSettings = {
      ...settings,
      center_in_menu_bar: !settings.center_in_menu_bar,
      custom_format: customDraft,
    };
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    pendingCustomSaveRef.current = false;
    setSettings(next);
    void persistSettings(next, true);
  };

  const handleSelectPreset = (preset: TrayClockFormatPreset) => {
    if (!settings.show_beijing_clock) return;
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    pendingCustomSaveRef.current = false;
    const next: TrayClockSettings = {
      ...settings,
      format_preset: preset,
      custom_format: customDraft,
    };
    setSettings(next);
    void persistSettings(next, true);
  };

  const handleCustomInputChange = (raw: string) => {
    const sanitized = sanitizeCustomFormat(raw);
    setCustomDraft(sanitized);
    setSettings((prev) => ({
      ...prev,
      custom_format: sanitized,
    }));
    scheduleCustomSave(sanitized);
  };

  const handleInsertToken = (token: string) => {
    if (!settings.show_beijing_clock) return;
    const input = inputRef.current;
    const start = input?.selectionStart ?? customDraft.length;
    const end = input?.selectionEnd ?? customDraft.length;
    const merged = customDraft.slice(0, start) + token + customDraft.slice(end);
    const sanitized = sanitizeCustomFormat(merged);
    setCustomDraft(sanitized);
    setSettings((prev) => ({
      ...prev,
      custom_format: sanitized,
    }));
    scheduleCustomSave(sanitized);

    window.requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      const nextCaret = Math.min(start + token.length, sanitized.length);
      el.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const handleResetCustomFormat = () => {
    if (!settings.show_beijing_clock) return;
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    pendingCustomSaveRef.current = false;
    setCustomDraft(DEFAULT_CUSTOM_CLOCK_FORMAT);
    const next: TrayClockSettings = {
      ...settings,
      format_preset: "custom",
      custom_format: DEFAULT_CUSTOM_CLOCK_FORMAT,
    };
    setSettings(next);
    void persistSettings(next, true);
  };

  const previewSettings = useMemo<TrayClockSettings>(
    () => ({
      ...settings,
      custom_format: customDraft,
    }),
    [customDraft, settings]
  );

  const liveClockTitle = useMemo(
    () => formatBeijingClock(previewSettings, now),
    [now, previewSettings]
  );
  const liveTooltip = useMemo(
    () => formatBeijingTooltip(previewSettings, now),
    [now, previewSettings]
  );
  const effectiveTemplate = useMemo(
    () => getEffectiveClockTemplate(previewSettings),
    [previewSettings]
  );
  const secondTicking = useMemo(
    () => needsSecondTicks(previewSettings),
    [previewSettings]
  );
  const customValidation = useMemo(
    () => validateCustomTemplate(customDraft, now),
    [customDraft, now]
  );

  const menubarShellClass =
    theme === "dark"
      ? "border-[#2e2e38] bg-gradient-to-b from-[#202029] to-[#16161d] text-[#f4f4f7]"
      : "border-slate-300/80 bg-gradient-to-b from-slate-200/85 to-slate-100/95 text-slate-900";

  const trayChipClass =
    theme === "dark"
      ? "border-primary/40 bg-primary/18 text-white"
      : "border-primary/30 bg-white/90 text-slate-900 shadow-2xs";

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-primary" />
            <CardTitle>菜单栏北京时间</CardTitle>
            <Badge variant="secondary" className="font-mono text-[10.5px]">
              UTC+8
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
          始终按北京时间（UTC+8，无夏令时）在菜单栏图标左侧展示时间，可整体移到菜单栏正中间；修改后立即生效并与托盘右键菜单实时同步
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {errorText && (
          <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{errorText}</span>
          </div>
        )}

        {/* 1. Master Visibility Toggle */}
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3.5">
          <div className="min-w-0">
            <div className="text-sm font-medium text-foreground">
              在菜单栏图标左侧显示北京时间
            </div>
            <div className="mt-0.5 text-xs text-muted-foreground">
              关闭后仅保留 OpenBox 菜单栏图标；当前所选格式与自定义模板会完整保留
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2.5">
            <span className="text-xs font-medium text-muted-foreground">
              {settings.show_beijing_clock ? "已开启" : "已隐藏"}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.show_beijing_clock}
              aria-label="在菜单栏图标左侧显示北京时间"
              disabled={!loaded}
              onClick={handleToggleEnabled}
              className={cn(
                "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors cursor-pointer disabled:opacity-50",
                settings.show_beijing_clock
                  ? "border-primary bg-primary"
                  : "border-border bg-foreground/15"
              )}
            >
              <span
                className={cn(
                  "pointer-events-none inline-block h-4.5 w-4.5 rounded-full bg-white shadow-sm transition-transform",
                  settings.show_beijing_clock
                    ? "translate-x-[22px]"
                    : "translate-x-[3px]"
                )}
              />
            </button>
          </div>
        </div>

        {/* Menu bar position */}
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3.5">
          <div className="min-w-0">
            <div className="text-sm font-medium text-foreground">
              在菜单栏正中间显示
            </div>
            <div className="mt-0.5 text-xs text-muted-foreground">
              把时间和 OpenBox 图标移到菜单栏中央，快捷面板也在正下方弹出；刘海屏会放在刘海右侧
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2.5">
            <span className="text-xs font-medium text-muted-foreground">
              {settings.center_in_menu_bar ? "已开启" : "已关闭"}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.center_in_menu_bar}
              aria-label="在菜单栏正中间显示"
              disabled={!loaded}
              onClick={handleToggleCentered}
              className={cn(
                "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors cursor-pointer disabled:opacity-50",
                settings.center_in_menu_bar
                  ? "border-primary bg-primary"
                  : "border-border bg-foreground/15"
              )}
            >
              <span
                className={cn(
                  "pointer-events-none inline-block h-4.5 w-4.5 rounded-full bg-white shadow-sm transition-transform",
                  settings.center_in_menu_bar
                    ? "translate-x-[22px]"
                    : "translate-x-[3px]"
                )}
              />
            </button>
          </div>
        </div>

        {/* 2. Live macOS Menu Bar Preview */}
        <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">
              菜单栏实时预览
            </span>
            <div className="flex items-center gap-1.5">
              {settings.show_beijing_clock ? (
                <Badge variant={secondTicking ? "info" : "outline"}>
                  {secondTicking ? "每秒刷新" : "每分钟刷新"}
                </Badge>
              ) : (
                <Badge variant="secondary">已隐藏</Badge>
              )}
            </div>
          </div>

          <div
            data-testid="tray-clock-preview-bar"
            className={cn(
              "relative flex h-9 w-full items-center justify-between overflow-hidden rounded-lg border px-3 shadow-inner transition-colors",
              menubarShellClass
            )}
          >
            <div className="hidden items-center gap-3 text-[11px] font-medium opacity-55 sm:flex select-none">
              <span className="font-semibold">OpenBox</span>
              <span>文件</span>
              <span>视图</span>
              <span>窗口</span>
            </div>
            <div className="ml-auto flex items-center gap-2.5">
              <Wifi className="h-3.5 w-3.5 opacity-60" />
              <BatteryCharging className="h-3.5 w-3.5 opacity-60" />
              <div
                data-testid="tray-clock-preview-item"
                className={cn(
                  "flex items-center gap-1.5 rounded-md border px-2 py-0.5 transition-all",
                  settings.center_in_menu_bar &&
                    "absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2",
                  trayChipClass
                )}
              >
                {settings.show_beijing_clock && (
                  <span
                    data-testid="tray-clock-preview-text"
                    className="font-mono text-[12px] font-medium tracking-tight tabular-nums whitespace-nowrap"
                  >
                    {liveClockTitle}
                  </span>
                )}
                <img
                  src="/app-icon-64.png"
                  alt="OpenBox"
                  draggable={false}
                  className="h-3.5 w-3.5 shrink-0 rounded-[3px] object-contain"
                />
              </div>
            </div>
          </div>

          <div
            className="truncate text-[11px] text-muted-foreground"
            title={liveTooltip}
          >
            悬停提示：{liveTooltip}
          </div>
        </div>

        {/* 3. Format Preset Selector */}
        <div
          className={cn(
            "space-y-2.5 transition-opacity",
            !settings.show_beijing_clock && "opacity-55"
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">
              显示格式预设
            </span>
            <span className="font-mono text-[11px] text-muted-foreground">
              当前模板：{effectiveTemplate}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {TRAY_CLOCK_PRESETS.map((preset) => {
              const active = settings.format_preset === preset.id;
              const sample =
                preset.template !== null
                  ? formatBeijingTemplate(preset.template, now)
                  : formatBeijingTemplate(customDraft, now);

              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={!settings.show_beijing_clock}
                  aria-pressed={active}
                  onClick={() => handleSelectPreset(preset.id)}
                  className={cn(
                    "flex flex-col items-start gap-1 rounded-lg border p-2.5 text-left transition-all cursor-pointer disabled:cursor-not-allowed",
                    active
                      ? "border-primary bg-primary/8 ring-1 ring-primary/25 shadow-soft"
                      : "border-border bg-card hover:border-primary/40 hover:bg-accent/40"
                  )}
                >
                  <div className="flex w-full items-center justify-between gap-1">
                    <span className="text-xs font-medium text-foreground">
                      {preset.label}
                    </span>
                    {active && (
                      <Check className="h-3.5 w-3.5 shrink-0 text-primary" />
                    )}
                  </div>
                  <div className="w-full truncate font-mono text-[13px] font-semibold text-foreground tabular-nums">
                    {sample}
                  </div>
                  <div className="w-full truncate text-[10.5px] text-muted-foreground">
                    {preset.description}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 4. Custom Template Editor */}
        {settings.format_preset === "custom" && (
          <div
            className={cn(
              "space-y-3 rounded-lg border border-border bg-muted/35 p-3.5 transition-opacity",
              !settings.show_beijing_clock && "opacity-55"
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-foreground">
                  自定义格式模板
                </span>
                <Badge variant="outline" className="font-mono text-[10.5px]">
                  {customValidation.charCount} / {MAX_CUSTOM_FORMAT_CHARS}
                </Badge>
              </div>
              <Button
                size="sm"
                variant="ghost"
                disabled={!settings.show_beijing_clock}
                onClick={handleResetCustomFormat}
                className="h-7 px-2 text-xs"
              >
                <RotateCcw className="h-3 w-3" />
                恢复默认
              </Button>
            </div>

            <Input
              ref={inputRef}
              value={customDraft}
              disabled={!settings.show_beijing_clock}
              placeholder="例如：MM/DD EEE HH:mm 或 北京 HH:mm:ss"
              aria-label="自定义时间格式模板"
              className="font-mono text-[13px]"
              onChange={(e) => handleCustomInputChange(e.target.value)}
              onBlur={() => flushCustomSave()}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  flushCustomSave();
                }
              }}
            />

            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-muted-foreground">
                点击快速插入占位符：
              </div>
              <div className="flex flex-wrap gap-1.5">
                {TRAY_CLOCK_TOKEN_CHIPS.map((chip) => (
                  <button
                    key={chip.token}
                    type="button"
                    disabled={!settings.show_beijing_clock}
                    onClick={() => handleInsertToken(chip.token)}
                    className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px] transition-colors hover:border-primary/45 hover:bg-accent cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <code className="font-mono font-semibold text-primary">
                      {chip.token.trim()}
                    </code>
                    <span className="text-muted-foreground">{chip.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2.5 text-[11px]">
              <div className="space-y-0.5 text-muted-foreground">
                <div>
                  另支持去零写法 <code className="font-mono text-foreground">M</code> /{" "}
                  <code className="font-mono text-foreground">D</code> /{" "}
                  <code className="font-mono text-foreground">H</code> /{" "}
                  <code className="font-mono text-foreground">h</code>，其余文字与空格原样保留。
                </div>
                {customValidation.isEmpty && (
                  <div className="font-medium text-amber-600 dark:text-amber-400">
                    模板为空或仅含空格，实际将安全回退为默认格式 HH:mm
                  </div>
                )}
                {!customValidation.isEmpty && !customValidation.hasTokens && (
                  <div className="font-medium text-amber-600 dark:text-amber-400">
                    未检测到时间占位符，当前仅展示字面文本
                  </div>
                )}
                {customValidation.isOutputTruncated && (
                  <div className="font-medium text-amber-600 dark:text-amber-400">
                    渲染内容超过 48 字符，菜单栏将自动截断保护布局
                  </div>
                )}
              </div>
              <div className="shrink-0 font-mono text-xs font-semibold text-foreground tabular-nums">
                最终显示：{liveClockTitle}
              </div>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
