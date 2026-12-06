import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  Coffee,
  Copy,
  KeyRound,
  Mail,
  Mouse,
  Package,
  Power,
  QrCode,
  RefreshCw,
  Rocket,
  SlidersHorizontal,
  Zap,
} from "lucide-react";
import { api } from "@/api";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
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
  MailSummary,
  NavTab,
  ProxyConfig,
  ThemeMode,
  TotpCodeView,
  TrayTaskSummary,
} from "@/types";

const GMAIL_CACHE_KEY = "openbox-tray-gmail-codes-cache-v1";

interface CachedGmailCodes {
  fetchedAt: string;
  codes: MailSummary[];
}

function readCachedGmailCodes(): CachedGmailCodes | null {
  try {
    const raw = localStorage.getItem(GMAIL_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedGmailCodes;
    if (!Array.isArray(parsed.codes)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCachedGmailCodes(data: CachedGmailCodes): void {
  try {
    localStorage.setItem(GMAIL_CACHE_KEY, JSON.stringify(data));
  } catch {
    // ignore
  }
}

function formatTotpCode(code: string): string {
  if (code.length === 6) return `${code.slice(0, 3)} ${code.slice(3)}`;
  if (code.length === 8) return `${code.slice(0, 4)} ${code.slice(4)}`;
  return code;
}

function shortProxyLabel(url: string | null | undefined): string {
  if (!url) return "未配置";
  return url.replace(/^[a-z0-9]+:\/\//i, "").replace(/\/+$/, "");
}

function formatTimeShort(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return "";
  }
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
  const [totpMap, setTotpMap] = useState<Record<string, TotpCodeView>>({});
  const [gmailCache, setGmailCache] = useState<CachedGmailCodes | null>(() =>
    readCachedGmailCodes()
  );
  const [gmailLoading, setGmailLoading] = useState(false);
  const [gmailError, setGmailError] = useState<string | null>(null);
  const [taskSummary, setTaskSummary] = useState<TrayTaskSummary | null>(null);
  const [busyToggle, setBusyToggle] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [previewHideAccounts, setPreviewHideAccounts] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastReportedHeightRef = useRef(0);
  const totpFetchingRef = useRef(false);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    applyThemeToDom(theme);
  }, [theme]);

  const refreshTotp = useCallback(async () => {
    if (totpFetchingRef.current) return;
    totpFetchingRef.current = true;
    try {
      const list = await api.getTotpCodes();
      const map: Record<string, TotpCodeView> = {};
      for (const item of list) {
        map[item.account_id] = item;
      }
      setTotpMap(map);
    } catch {
      // ignore
    } finally {
      totpFetchingRef.current = false;
    }
  }, []);

  const refreshAllData = useCallback(async () => {
    try {
      const [proxy, lan, macTweaks, accList] = await Promise.all([
        api.getProxyConfig().catch(() => null),
        api.getLanServerStatus().catch(() => null),
        api.getMacTweaks().catch(() => null),
        api.listGoogleAccounts().catch(() => [] as GoogleAccountView[]),
      ]);
      if (proxy) setProxyConfig(proxy);
      if (lan) setLanStatus(lan);
      if (macTweaks) setTweaks(macTweaks);
      setAccounts(accList);
      if (accList.some((a) => a.has_totp)) {
        void refreshTotp();
      } else {
        setTotpMap({});
      }
    } catch {
      // ignore
    }
  }, [refreshTotp]);

  useEffect(() => {
    void refreshAllData();
    void emit("tray-request-task-summary").catch(() => {});
  }, [refreshAllData]);

  // Listen to cross-window Tauri events + localStorage theme sync
  useEffect(() => {
    const unlistenOpened = listen("tray-popover-opened", () => {
      setTheme(readStoredTheme());
      void refreshAllData();
      void emit("tray-request-task-summary").catch(() => {});
    });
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
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [isBrowserPreview, refreshAllData]);

  // 1s TOTP countdown ticker
  const totpAccounts = useMemo(
    () => (previewHideAccounts ? [] : accounts.filter((a) => a.has_totp)),
    [accounts, previewHideAccounts]
  );
  const visibleAccounts = useMemo(
    () => (previewHideAccounts ? [] : accounts),
    [accounts, previewHideAccounts]
  );
  const hasImapAccount = useMemo(
    () => visibleAccounts.some((a) => a.has_imap_password),
    [visibleAccounts]
  );

  useEffect(() => {
    if (totpAccounts.length === 0) return;
    const id = window.setInterval(() => {
      let needRefetch = false;
      setTotpMap((prev) => {
        const next: Record<string, TotpCodeView> = {};
        for (const [accId, view] of Object.entries(prev)) {
          if (view.remaining_seconds <= 1) {
            needRefetch = true;
            next[accId] = { ...view, remaining_seconds: 1 };
          } else {
            next[accId] = {
              ...view,
              remaining_seconds: view.remaining_seconds - 1,
            };
          }
        }
        return next;
      });
      if (needRefetch) {
        void refreshTotp();
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [totpAccounts.length, refreshTotp]);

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

  const handleCopy = useCallback(async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      setActionError("复制到剪贴板失败");
    }
  }, []);

  const handleOpenMain = (tab?: NavTab) => {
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

  const handleRefreshGmailCodes = async () => {
    if (gmailLoading) return;
    if (!hasImapAccount) {
      handleOpenMain("google_accounts");
      return;
    }
    setGmailLoading(true);
    setGmailError(null);
    try {
      const res = await api.fetchGmailInbox(5);
      const codes = res.verification_codes.slice(0, 3);
      const nextCache: CachedGmailCodes = {
        fetchedAt: new Date().toISOString(),
        codes,
      };
      setGmailCache(nextCache);
      writeCachedGmailCodes(nextCache);
    } catch (e) {
      setGmailError(String(e));
    } finally {
      setGmailLoading(false);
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
  const cachedCodes = gmailCache?.codes ?? [];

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

        {/* 3. Verification Codes (Google 2FA + Gmail) */}
        <div className="rounded-xl border border-border bg-card/70 p-2.5">
          {visibleAccounts.length === 0 ? (
            <div className="flex items-center justify-between gap-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <KeyRound className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-foreground">
                    未配置 Google 账号
                  </div>
                  <div className="truncate text-[10.5px] text-muted-foreground">
                    配置后可在此一键复制 2FA 与邮件验证码
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleOpenMain("google_accounts")}
                className="shrink-0 rounded-lg bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 cursor-pointer"
              >
                前往配置
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {/* 2FA TOTP Section */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-foreground">
                    <KeyRound className="h-3 w-3 text-primary" />
                    <span>Google 2FA 动态码</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleOpenMain("google_accounts")}
                    className="text-[10.5px] text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    管理账号
                  </button>
                </div>

                {totpAccounts.length === 0 ? (
                  <button
                    type="button"
                    onClick={() => handleOpenMain("google_accounts")}
                    className="flex w-full items-center justify-between rounded-lg border border-dashed border-border bg-muted/35 px-2.5 py-1.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground cursor-pointer"
                  >
                    <span>尚未绑定 2FA 密钥</span>
                    <span className="font-medium text-primary">去绑定</span>
                  </button>
                ) : (
                  <div className="space-y-1.5">
                    {totpAccounts.slice(0, 3).map((acc) => {
                      const totp = totpMap[acc.id];
                      const pct = totp
                        ? Math.round((totp.remaining_seconds / totp.period) * 100)
                        : 0;
                      const isCopied = copiedKey === `totp-${acc.id}`;
                      const isUrgent = Boolean(totp && totp.remaining_seconds <= 5);
                      return (
                        <button
                          key={acc.id}
                          type="button"
                          disabled={!totp}
                          onClick={() =>
                            totp && void handleCopy(`totp-${acc.id}`, totp.code)
                          }
                          className="relative flex w-full items-center justify-between gap-2 overflow-hidden rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 text-left transition-colors hover:border-primary/40 hover:bg-muted/70 disabled:opacity-60 cursor-pointer"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[11px] font-medium text-foreground">
                              {acc.label || acc.email}
                            </div>
                            <div className="truncate text-[10px] text-muted-foreground">
                              {acc.email}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <span className="font-mono text-sm font-bold tracking-wider text-foreground tabular-nums">
                              {totp ? formatTotpCode(totp.code) : "--- ---"}
                            </span>
                            <span
                              className={cn(
                                "w-6 text-right font-mono text-[10.5px] font-medium tabular-nums",
                                isUrgent
                                  ? "text-amber-600 dark:text-amber-400"
                                  : "text-muted-foreground"
                              )}
                            >
                              {totp ? `${totp.remaining_seconds}s` : "--"}
                            </span>
                            {isCopied ? (
                              <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                                <Check className="h-3 w-3" />
                                已复制
                              </span>
                            ) : (
                              <Copy className="h-3 w-3 text-muted-foreground" />
                            )}
                          </div>
                          <span
                            className={cn(
                              "absolute bottom-0 left-0 h-0.5 transition-all duration-700",
                              isUrgent ? "bg-amber-500" : "bg-primary"
                            )}
                            style={{ width: `${pct}%` }}
                          />
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Gmail Verification Codes Section */}
              <div className="space-y-1.5 border-t border-border/70 pt-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-foreground">
                    <Mail className="h-3 w-3 text-primary" />
                    <span>Gmail 验证码</span>
                    {gmailCache?.fetchedAt && (
                      <span className="font-normal text-[10px] text-muted-foreground">
                        · {formatTimeShort(gmailCache.fetchedAt)}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={gmailLoading}
                    onClick={() => void handleRefreshGmailCodes()}
                    className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 px-2 py-0.5 text-[10.5px] font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50 cursor-pointer"
                  >
                    {gmailLoading ? (
                      <Spinner className="h-2.5 w-2.5" />
                    ) : (
                      <RefreshCw className="h-2.5 w-2.5" />
                    )}
                    {hasImapAccount ? "刷新" : "配置邮箱"}
                  </button>
                </div>

                {gmailError && (
                  <div className="truncate rounded-md bg-destructive/8 px-2 py-1 text-[10.5px] text-destructive">
                    {gmailError}
                  </div>
                )}

                {!hasImapAccount ? (
                  <div className="rounded-lg border border-dashed border-border bg-muted/30 px-2.5 py-1.5 text-[10.5px] text-muted-foreground">
                    为 Google 账号配置应用专用密码后，可一键刷新提取邮件验证码
                  </div>
                ) : cachedCodes.length === 0 ? (
                  <div className="rounded-lg border border-border/70 bg-muted/30 px-2.5 py-1.5 text-[10.5px] text-muted-foreground">
                    {gmailCache
                      ? "最近邮件中暂未提取到验证码"
                      : "点击右上角「刷新」按需拉取最新 Gmail 验证码"}
                  </div>
                ) : (
                  <div className="space-y-1">
                    {cachedCodes.map((mail) => {
                      const code = mail.extracted_code;
                      if (!code) return null;
                      const copyId = `mail-${mail.account_id}-${mail.uid}`;
                      const isCopied = copiedKey === copyId;
                      return (
                        <button
                          key={copyId}
                          type="button"
                          onClick={() => void handleCopy(copyId, code)}
                          className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 text-left transition-colors hover:border-primary/40 hover:bg-muted/70 cursor-pointer"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[11px] font-medium text-foreground">
                              {mail.subject || mail.from}
                            </div>
                            <div className="truncate text-[10px] text-muted-foreground">
                              {mail.account_label || mail.account_email}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <span className="rounded-md bg-primary/10 px-1.5 py-0.5 font-mono text-xs font-bold tracking-wider text-primary tabular-nums">
                              {code}
                            </span>
                            {isCopied ? (
                              <Check className="h-3 w-3 text-emerald-500" />
                            ) : (
                              <Copy className="h-3 w-3 text-muted-foreground" />
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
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
    <div className="flex min-h-screen w-screen flex-col items-center justify-center gap-4 overflow-y-auto bg-background p-6 text-foreground">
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
    </div>
  );
}
