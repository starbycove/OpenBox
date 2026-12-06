import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import {
  AlertCircle,
  ArrowUpRight,
  Chrome,
  Coffee,
  Mouse,
  Package,
  Power,
  QrCode,
  Rocket,
  SlidersHorizontal,
  Zap,
} from "lucide-react";
import { api } from "@/api";
import { GoogleServiceIcon } from "@/components/GoogleServiceIcons";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import {
  GOOGLE_BUILTIN_SERVICES,
  buildGoogleServiceUrl,
  type GoogleBuiltinService,
} from "@/lib/googleServices";
import {
  THEME_CHANGED_EVENT,
  THEME_STORAGE_KEY,
  applyThemeToDom,
  isThemeMode,
  readStoredTheme,
} from "@/lib/theme";
import { cn } from "@/lib/utils";
import type {
  GoogleAccountView,
  LanServerStatus,
  MacTweaksStatus,
  NavTab,
  ProxyConfig,
  ThemeMode,
  TrayTaskSummary,
} from "@/types";

function shortProxyLabel(url: string | null | undefined): string {
  if (!url) return "未配置";
  return url.replace(/^[a-z0-9]+:\/\//i, "").replace(/\/+$/, "");
}

export function TrayPopover() {
  const searchParams = useMemo(
    () => new URLSearchParams(window.location.search),
    []
  );
  const isBrowserPreview =
    import.meta.env.DEV && searchParams.get("window") === "tray";

  const [theme, setTheme] = useState<ThemeMode>(() => {
    const paramTheme = searchParams.get("theme");
    if (isThemeMode(paramTheme)) return paramTheme;
    return readStoredTheme();
  });

  const [proxyConfig, setProxyConfig] = useState<ProxyConfig | null>(null);
  const [lanStatus, setLanStatus] = useState<LanServerStatus | null>(null);
  const [tweaks, setTweaks] = useState<MacTweaksStatus | null>(null);
  const [accounts, setAccounts] = useState<GoogleAccountView[]>([]);
  const [taskSummary, setTaskSummary] = useState<TrayTaskSummary | null>(null);
  const [busyToggle, setBusyToggle] = useState<string | null>(null);
  const [launchingKey, setLaunchingKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [previewHideAccounts, setPreviewHideAccounts] = useState(false);
  const [previewLastAction, setPreviewLastAction] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastReportedHeightRef = useRef(0);
  const lastRefreshAtRef = useRef(0);

  useEffect(() => {
    applyThemeToDom(theme);
  }, [theme]);

  const refreshAllData = useCallback(async () => {
    const now = Date.now();
    if (now - lastRefreshAtRef.current < 150) return;
    lastRefreshAtRef.current = now;
    try {
      const [proxy, lan, macTweaks, accList] = await Promise.all([
        api.getProxyConfig().catch(() => null),
        api.getLanServerStatus().catch(() => null),
        api.getMacTweaks().catch(() => null),
        api.listGoogleAccounts().catch(() => null),
      ]);
      if (proxy) setProxyConfig(proxy);
      if (lan) setLanStatus(lan);
      if (macTweaks) setTweaks(macTweaks);
      if (accList !== null) setAccounts(accList);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshAllData();
    void emit("tray-request-task-summary").catch(() => {});
  }, [refreshAllData]);

  // Listen to cross-window Tauri events, window focus, and localStorage theme sync
  useEffect(() => {
    const syncOnShow = (syncTheme: boolean) => {
      if (syncTheme) {
        setTheme(readStoredTheme());
      }
      setActionError(null);
      void refreshAllData();
      void emit("tray-request-task-summary").catch(() => {});
    };

    const unlistenOpened = listen("tray-popover-opened", () => syncOnShow(true));
    const unlistenTheme = listen<ThemeMode>(THEME_CHANGED_EVENT, (event) => {
      if (isThemeMode(event.payload)) {
        setTheme(event.payload);
      }
    });
    const unlistenProxy = listen<ProxyConfig>("proxy-config-changed", (event) => {
      setProxyConfig(event.payload);
    });
    const unlistenLan = listen<LanServerStatus>(
      "lan-server-status-changed",
      (event) => {
        setLanStatus(event.payload);
      }
    );
    const unlistenTweaks = listen<MacTweaksStatus>("mac-tweaks-changed", (event) => {
      setTweaks(event.payload);
    });
    const unlistenKeepAwake = listen<boolean>("keep-awake-changed", (event) => {
      setTweaks((prev) => (prev ? { ...prev, keep_awake: event.payload } : prev));
    });
    const unlistenTasks = listen<TrayTaskSummary>("tray-task-summary", (event) => {
      setTaskSummary(event.payload);
    });

    const onFocus = () => {
      syncOnShow(!isBrowserPreview);
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_STORAGE_KEY && isThemeMode(e.newValue)) {
        setTheme(e.newValue);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isBrowserPreview) {
        void api.hideTrayPopover();
      }
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("storage", onStorage);
    window.addEventListener("keydown", onKeyDown);

    return () => {
      unlistenOpened.then((fn) => fn()).catch(() => {});
      unlistenTheme.then((fn) => fn()).catch(() => {});
      unlistenProxy.then((fn) => fn()).catch(() => {});
      unlistenLan.then((fn) => fn()).catch(() => {});
      unlistenTweaks.then((fn) => fn()).catch(() => {});
      unlistenKeepAwake.then((fn) => fn()).catch(() => {});
      unlistenTasks.then((fn) => fn()).catch(() => {});
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [isBrowserPreview, refreshAllData]);

  const visibleAccounts = useMemo(
    () => (previewHideAccounts ? [] : accounts),
    [accounts, previewHideAccounts]
  );

  // Auto-size native tray window cleanly to match content height
  useEffect(() => {
    if (isBrowserPreview || !containerRef.current) return;
    const el = containerRef.current;
    const syncHeight = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      if (h > 0 && Math.abs(h - lastReportedHeightRef.current) >= 2) {
        lastReportedHeightRef.current = h;
        void api.resizeTrayPopover(h).catch(() => {});
      }
    };
    syncHeight();
    const observer = new ResizeObserver(syncHeight);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isBrowserPreview]);

  const handleOpenMain = (tab?: NavTab) => {
    if (isBrowserPreview) {
      setPreviewLastAction(
        tab ? `打开主窗口并跳转页面：${tab}` : "打开主窗口"
      );
    }
    void api.openMainWindowTab(tab ?? null).catch(() => {});
  };

  const handleToggleProxy = async () => {
    if (busyToggle) return;
    if (!proxyConfig?.url) {
      handleOpenMain("proxy");
      return;
    }
    setBusyToggle("proxy");
    setActionError(null);
    try {
      const next = await api.setProxyConfig(!proxyConfig.enabled, proxyConfig.url);
      setProxyConfig(next);
    } catch (e) {
      setActionError(String(e));
    } finally {
      setBusyToggle(null);
    }
  };

  const handleToggleLan = async () => {
    if (busyToggle) return;
    if (!lanStatus) {
      handleOpenMain("lan_server");
      return;
    }
    if (!lanStatus.running && !lanStatus.root_dir) {
      handleOpenMain("lan_server");
      return;
    }
    setBusyToggle("lan");
    setActionError(null);
    try {
      const next = lanStatus.running
        ? await api.stopLanServer()
        : await api.startLanServer({
            rootDir: lanStatus.root_dir!,
            port: lanStatus.port || 8080,
            showHidden: lanStatus.show_hidden,
            serveIndex: lanStatus.serve_index,
            allowUpload: lanStatus.allow_upload,
          });
      setLanStatus(next);
    } catch (e) {
      setActionError(String(e));
    } finally {
      setBusyToggle(null);
    }
  };

  const handleToggleKeepAwake = async () => {
    if (busyToggle || !tweaks) return;
    setBusyToggle("keep_awake");
    setActionError(null);
    try {
      const running = await api.setKeepAwake(!tweaks.keep_awake);
      setTweaks((prev) => (prev ? { ...prev, keep_awake: running } : prev));
    } catch (e) {
      setActionError(String(e));
    } finally {
      setBusyToggle(null);
    }
  };

  const handleToggleNaturalScroll = async () => {
    if (busyToggle || !tweaks) return;
    setBusyToggle("natural_scroll");
    setActionError(null);
    try {
      const updated = await api.setMacTweak(
        "natural_scroll",
        !tweaks.natural_scroll
      );
      setTweaks(updated);
    } catch (e) {
      setActionError(String(e));
    } finally {
      setBusyToggle(null);
    }
  };

  const handleOpenGoogleService = async (
    acc: GoogleAccountView,
    service: GoogleBuiltinService
  ) => {
    if (launchingKey) return;
    const key = `${acc.id}:${service.key}`;
    setLaunchingKey(key);
    setActionError(null);
    const targetUrl = buildGoogleServiceUrl(service.url, acc.email);
    try {
      if (acc.chrome_profile_dir) {
        await api.openInChromeProfile(acc.chrome_profile_dir, targetUrl);
      } else {
        await api.openExternal(targetUrl);
      }
      if (isBrowserPreview) {
        const targetEnv = acc.chrome_profile_dir
          ? `Chrome「${acc.chrome_profile_name || acc.chrome_profile_dir}」`
          : "默认浏览器";
        setPreviewLastAction(
          `已在${targetEnv}中为 ${acc.email} 打开 ${service.label}`
        );
      }
      await api.hideTrayPopover().catch(() => {});
    } catch (e) {
      setActionError(`打开 ${service.label} 失败：${String(e)}`);
    } finally {
      setLaunchingKey(null);
    }
  };

  const handleBrowserPreviewTheme = (nextTheme: ThemeMode) => {
    setTheme(nextTheme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
    } catch {
      // ignore
    }
  };

  const proxyOn = Boolean(proxyConfig?.enabled && proxyConfig.url);
  const lanOn = Boolean(lanStatus?.running);
  const keepAwakeOn = Boolean(tweaks?.keep_awake);
  const naturalScroll = tweaks?.natural_scroll ?? true;

  const cardContent = (
    <div
      ref={containerRef}
      className={cn(
        "w-[340px] select-none bg-popover text-popover-foreground",
        isBrowserPreview
          ? "overflow-hidden rounded-2xl border border-border shadow-float"
          : "overflow-x-hidden"
      )}
    >
      {/* 1. Header */}
      <div className="flex items-center justify-between gap-2 border-b border-border/80 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <img
            src="/app-icon.png"
            alt="OpenBox"
            draggable={false}
            className="h-5 w-5 shrink-0 rounded-[5px] object-contain"
          />
          <span className="text-[13px] font-semibold tracking-tight text-foreground">
            OpenBox
          </span>
          <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            快捷面板
          </span>
        </div>
        <button
          type="button"
          onClick={() => handleOpenMain()}
          className="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-card px-2.5 text-[11.5px] font-medium text-foreground shadow-soft transition-colors hover:bg-accent cursor-pointer"
        >
          打开主界面
          <ArrowUpRight className="h-3 w-3 text-muted-foreground" />
        </button>
      </div>

      <div className="space-y-2.5 p-3">
        {actionError && (
          <div className="flex items-center gap-1.5 rounded-lg border border-destructive/30 bg-destructive/8 px-2.5 py-1.5 text-[11px] text-destructive">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{actionError}</span>
          </div>
        )}

        {/* 2. 2×2 High-Frequency Quick Toggles */}
        <div className="grid grid-cols-2 gap-2">
          {/* Proxy */}
          <button
            type="button"
            disabled={busyToggle === "proxy"}
            onClick={() => void handleToggleProxy()}
            className={cn(
              "flex flex-col items-start gap-1 rounded-xl border p-2.5 text-left transition-all cursor-pointer",
              proxyOn
                ? "border-emerald-500/35 bg-emerald-500/10"
                : "border-border bg-muted/45 hover:bg-muted/75"
            )}
          >
            <div className="flex w-full items-center justify-between gap-1">
              <div className="flex items-center gap-1.5">
                {busyToggle === "proxy" ? (
                  <Spinner className="h-3.5 w-3.5 text-primary" />
                ) : (
                  <Zap
                    className={cn(
                      "h-3.5 w-3.5",
                      proxyOn ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"
                    )}
                  />
                )}
                <span className="text-xs font-semibold text-foreground">代理加速</span>
              </div>
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  proxyOn ? "bg-emerald-500" : "bg-muted-foreground/35"
                )}
              />
            </div>
            <div className="w-full truncate font-mono text-[10.5px] text-muted-foreground">
              {proxyConfig?.url
                ? `${proxyOn ? "已开启" : "已停用"} · ${shortProxyLabel(proxyConfig.url)}`
                : "点击前往配置"}
            </div>
          </button>

          {/* LAN Server */}
          <button
            type="button"
            disabled={busyToggle === "lan"}
            onClick={() => void handleToggleLan()}
            className={cn(
              "flex flex-col items-start gap-1 rounded-xl border p-2.5 text-left transition-all cursor-pointer",
              lanOn
                ? "border-emerald-500/35 bg-emerald-500/10"
                : "border-border bg-muted/45 hover:bg-muted/75"
            )}
          >
            <div className="flex w-full items-center justify-between gap-1">
              <div className="flex items-center gap-1.5">
                {busyToggle === "lan" ? (
                  <Spinner className="h-3.5 w-3.5 text-primary" />
                ) : (
                  <QrCode
                    className={cn(
                      "h-3.5 w-3.5",
                      lanOn ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"
                    )}
                  />
                )}
                <span className="text-xs font-semibold text-foreground">局域网快传</span>
              </div>
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  lanOn ? "bg-emerald-500" : "bg-muted-foreground/35"
                )}
              />
            </div>
            <div className="w-full truncate font-mono text-[10.5px] text-muted-foreground">
              {lanOn
                ? `运行中 · :${lanStatus?.port ?? 8080}`
                : lanStatus?.root_dir
                ? `已停止 · :${lanStatus.port || 8080}`
                : "点击选择目录"}
            </div>
          </button>

          {/* Keep Awake */}
          <button
            type="button"
            disabled={!tweaks || busyToggle === "keep_awake"}
            onClick={() => void handleToggleKeepAwake()}
            className={cn(
              "flex flex-col items-start gap-1 rounded-xl border p-2.5 text-left transition-all cursor-pointer",
              keepAwakeOn
                ? "border-primary/40 bg-primary/10"
                : "border-border bg-muted/45 hover:bg-muted/75"
            )}
          >
            <div className="flex w-full items-center justify-between gap-1">
              <div className="flex items-center gap-1.5">
                {busyToggle === "keep_awake" ? (
                  <Spinner className="h-3.5 w-3.5 text-primary" />
                ) : (
                  <Coffee
                    className={cn(
                      "h-3.5 w-3.5",
                      keepAwakeOn ? "text-primary" : "text-muted-foreground"
                    )}
                  />
                )}
                <span className="text-xs font-semibold text-foreground">防休眠</span>
              </div>
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  keepAwakeOn ? "bg-primary" : "bg-muted-foreground/35"
                )}
              />
            </div>
            <div className="w-full truncate text-[10.5px] text-muted-foreground">
              {keepAwakeOn ? "常亮防休眠中" : "已关闭 · 点击开启"}
            </div>
          </button>

          {/* Scroll Direction */}
          <button
            type="button"
            disabled={!tweaks || busyToggle === "natural_scroll"}
            onClick={() => void handleToggleNaturalScroll()}
            className={cn(
              "flex flex-col items-start gap-1 rounded-xl border p-2.5 text-left transition-all cursor-pointer",
              !naturalScroll
                ? "border-primary/40 bg-primary/10"
                : "border-border bg-muted/45 hover:bg-muted/75"
            )}
          >
            <div className="flex w-full items-center justify-between gap-1">
              <div className="flex items-center gap-1.5">
                {busyToggle === "natural_scroll" ? (
                  <Spinner className="h-3.5 w-3.5 text-primary" />
                ) : (
                  <Mouse
                    className={cn(
                      "h-3.5 w-3.5",
                      !naturalScroll ? "text-primary" : "text-muted-foreground"
                    )}
                  />
                )}
                <span className="text-xs font-semibold text-foreground">滚轮方向</span>
              </div>
              <span className="text-[10px] font-medium text-muted-foreground">切换</span>
            </div>
            <div className="w-full truncate text-[10.5px] text-muted-foreground">
              当前：{naturalScroll ? "自然滚动" : "传统滚轮"}
            </div>
          </button>
        </div>

        {/* 3. Google Account Quick Shortcuts */}
        <div className="rounded-xl border border-border bg-card/70 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <Chrome className="h-3.5 w-3.5 shrink-0 text-primary" />
              <span className="text-[11.5px] font-semibold text-foreground">
                Google 账号
              </span>
              <span className="rounded-full bg-primary/12 px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums text-primary">
                {visibleAccounts.length}
              </span>
            </div>
            <button
              type="button"
              onClick={() => handleOpenMain("google_accounts")}
              className="shrink-0 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
            >
              管理账号
            </button>
          </div>

          {visibleAccounts.length === 0 ? (
            <div className="mt-2 flex items-center justify-between gap-2.5 rounded-lg border border-dashed border-border bg-muted/35 px-2.5 py-2">
              <div className="min-w-0">
                <div className="truncate text-[11.5px] font-medium text-foreground">
                  尚未添加 Google 账号
                </div>
                <div className="mt-0.5 truncate text-[10px] text-muted-foreground">
                  添加后可一键直达各账号常用服务
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleOpenMain("google_accounts")}
                className="shrink-0 rounded-lg bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 cursor-pointer"
              >
                去添加
              </button>
            </div>
          ) : (
            <div className="mt-2 max-h-[268px] space-y-1.5 overflow-y-auto pr-0.5">
              {visibleAccounts.map((acc) => {
                const accountDisplay = acc.label || acc.email;
                const profileDisplay = acc.chrome_profile_dir
                  ? acc.chrome_profile_name || acc.chrome_profile_dir
                  : null;
                const accountTooltip = profileDisplay
                  ? `${acc.email} · Chrome Profile: ${profileDisplay}`
                  : `${acc.email} · 未绑定 Chrome Profile（点击将使用默认浏览器打开）`;
                const avatarInitial =
                  (acc.label || acc.email || "G").trim().slice(0, 1).toUpperCase();

                return (
                  <div
                    key={acc.id}
                    className="rounded-lg border border-border/75 bg-muted/40 px-2.5 py-2 transition-colors hover:border-border"
                  >
                    <div
                      className="flex items-center gap-2"
                      title={accountTooltip}
                    >
                      {acc.avatar_data_url ? (
                        <img
                          src={acc.avatar_data_url}
                          alt={accountDisplay}
                          draggable={false}
                          className="h-7 w-7 shrink-0 rounded-full border border-border object-cover"
                        />
                      ) : (
                        <div
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white shadow-2xs"
                          style={{ backgroundColor: acc.color || "#4f5bf0" }}
                        >
                          {avatarInitial}
                        </div>
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[11.5px] font-semibold leading-tight text-foreground">
                          {accountDisplay}
                        </div>
                        {acc.email && acc.label && acc.label !== acc.email && (
                          <div className="mt-0.5 truncate text-[10px] leading-tight text-muted-foreground">
                            {acc.email}
                          </div>
                        )}
                      </div>

                      {acc.chrome_profile_dir ? (
                        <span className="inline-flex max-w-[74px] shrink-0 items-center gap-1 rounded-md border border-border/70 bg-popover/80 px-1.5 py-0.5 text-[9.5px] font-medium text-muted-foreground">
                          <Chrome className="h-2.5 w-2.5 shrink-0 opacity-75" />
                          <span className="truncate">{profileDisplay}</span>
                        </span>
                      ) : (
                        <span className="shrink-0 rounded-md border border-dashed border-border px-1.5 py-0.5 text-[9.5px] text-muted-foreground">
                          默认浏览器
                        </span>
                      )}
                    </div>

                    <div className="mt-1.5 grid grid-cols-6 gap-1 rounded-lg border border-border/60 bg-popover/75 p-0.5">
                      {GOOGLE_BUILTIN_SERVICES.map((svc) => {
                        const actionKey = `${acc.id}:${svc.key}`;
                        const isLaunching = launchingKey === actionKey;
                        const tooltip = profileDisplay
                          ? `在 ${accountDisplay}（${profileDisplay}）中打开 ${svc.label}`
                          : `在默认浏览器中为 ${accountDisplay} 打开 ${svc.label}`;

                        return (
                          <button
                            key={svc.key}
                            type="button"
                            disabled={Boolean(launchingKey)}
                            onClick={() => void handleOpenGoogleService(acc, svc)}
                            title={tooltip}
                            aria-label={tooltip}
                            className="flex h-7 items-center justify-center rounded-md border border-transparent transition-all hover:border-border/80 hover:bg-accent hover:shadow-2xs active:scale-95 disabled:opacity-60 cursor-pointer"
                          >
                            {isLaunching ? (
                              <Spinner className="h-3.5 w-3.5 text-primary" />
                            ) : (
                              <GoogleServiceIcon
                                service={svc.key}
                                className="h-4 w-4"
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 4. Conditional Real-Time Task Progress */}
        {taskSummary && taskSummary.active_count > 0 && (
          <button
            type="button"
            onClick={() => handleOpenMain("queue")}
            className="w-full space-y-1.5 rounded-xl border border-primary/30 bg-primary/8 p-2.5 text-left transition-colors hover:bg-primary/12 cursor-pointer"
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="flex min-w-0 items-center gap-1.5 font-medium text-primary">
                <Spinner className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  {taskSummary.items[0]?.app_name
                    ? `正在处理 ${taskSummary.items[0].app_name}`
                    : `${taskSummary.active_count} 个安装任务进行中`}
                </span>
              </div>
              <span className="shrink-0 font-mono text-[11px] font-semibold text-primary tabular-nums">
                {taskSummary.active_count} 项 · {taskSummary.average_progress}%
              </span>
            </div>
            <Progress value={taskSummary.average_progress} className="h-1.5" />
          </button>
        )}
      </div>

      {/* 5. Footer: Quick Navigation & Quit */}
      <div className="flex items-center justify-between gap-2 border-t border-border/80 bg-muted/30 px-2.5 py-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => handleOpenMain("starter")}
            className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-card hover:text-foreground cursor-pointer"
          >
            <Rocket className="h-3 w-3" />
            新机启航
          </button>
          <button
            type="button"
            onClick={() => handleOpenMain("apps")}
            className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-card hover:text-foreground cursor-pointer"
          >
            <Package className="h-3 w-3" />
            我的应用
          </button>
          <button
            type="button"
            onClick={() => handleOpenMain("tweaks")}
            className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-card hover:text-foreground cursor-pointer"
          >
            <SlidersHorizontal className="h-3 w-3" />
            系统调优
          </button>
        </div>
        <button
          type="button"
          onClick={() => void api.quitApp()}
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive cursor-pointer"
        >
          <Power className="h-3 w-3" />
          退出
        </button>
      </div>
    </div>
  );

  if (!isBrowserPreview) {
    return cardContent;
  }

  return (
    <div className="flex h-full w-screen flex-col items-center justify-center gap-3 overflow-y-auto bg-background p-6 text-foreground">
      {cardContent}

      {/* Dev-only browser preview controls outside the 340px popover card */}
      <div className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-xs shadow-soft">
        <span className="font-medium text-muted-foreground">预览调试：</span>
        {(
          [
            ["light", "浅色"],
            ["warm", "暖白"],
            ["dark", "深色"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => handleBrowserPreviewTheme(id)}
            className={cn(
              "rounded-md px-2 py-1 text-xs font-medium cursor-pointer",
              theme === id
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-muted-foreground hover:text-foreground"
            )}
          >
            {label}
          </button>
        ))}
        <button
          type="button"
          onClick={() =>
            setTaskSummary((prev) =>
              prev && prev.active_count > 0
                ? null
                : {
                    active_count: 2,
                    running_count: 1,
                    queued_count: 1,
                    average_progress: 64,
                    items: [
                      {
                        task_id: "demo-1",
                        app_name: "Raycast",
                        action: "install",
                        status: "running",
                        progress: 64,
                        stage: "downloading",
                      },
                    ],
                  }
            )
          }
          className={cn(
            "rounded-md border border-border px-2 py-1 text-xs cursor-pointer",
            taskSummary && taskSummary.active_count > 0
              ? "bg-primary/15 text-primary border-primary/30"
              : "bg-muted text-muted-foreground hover:text-foreground"
          )}
        >
          模拟任务进度
        </button>
        <button
          type="button"
          onClick={() => setPreviewHideAccounts((prev) => !prev)}
          className={cn(
            "rounded-md border border-border px-2 py-1 text-xs cursor-pointer",
            previewHideAccounts
              ? "bg-primary/15 text-primary border-primary/30"
              : "bg-muted text-muted-foreground hover:text-foreground"
          )}
        >
          {previewHideAccounts ? "恢复账号视图" : "模拟无账号"}
        </button>
      </div>

      {previewLastAction && (
        <div
          data-testid="preview-last-action"
          className="max-w-md rounded-lg border border-primary/30 bg-primary/10 px-3 py-1.5 text-center text-xs font-medium text-primary"
        >
          {previewLastAction}
        </div>
      )}
    </div>
  );
}
