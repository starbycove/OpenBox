import { useCallback, useEffect, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { Moon, Power, QrCode, Sun, Zap } from "lucide-react";
import { api } from "@/api";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  THEME_CHANGED_EVENT,
  applyThemeToDom,
  isThemeMode,
  readStoredTheme,
} from "@/lib/theme";
import { cn } from "@/lib/utils";
import type { LanServerStatus, NavTab, ProxyConfig, ThemeMode } from "@/types";

const CONCURRENCY_CHANGED_EVENT = "install-concurrency-changed";

function clampConcurrency(value: number): number {
  if (!Number.isFinite(value)) return 5;
  return Math.min(5, Math.max(1, Math.round(value)));
}

function shortProxyLabel(url: string | null | undefined): string {
  if (!url) return "未配置";
  return url.replace(/^[a-z0-9]+:\/\//i, "").replace(/\/+$/, "");
}

/** Windows notification-area panel. No dock, Finder, Gatekeeper, or scroll controls. */
export function WindowsTrayPanel() {
  const [theme, setTheme] = useState<ThemeMode>(() => readStoredTheme());
  const [proxyConfig, setProxyConfig] = useState<ProxyConfig | null>(null);
  const [lanStatus, setLanStatus] = useState<LanServerStatus | null>(null);
  const [autostart, setAutostart] = useState(false);
  const [concurrency, setConcurrency] = useState(5);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [proxy, lan, start, slots] = await Promise.all([
      api.getProxyConfig().catch(() => null),
      api.getLanServerStatus().catch(() => null),
      api.getAutostartEnabled().catch(() => false),
      api.getInstallConcurrency().catch(() => 5),
    ]);
    if (proxy) setProxyConfig(proxy);
    if (lan) setLanStatus(lan);
    setAutostart(Boolean(start));
    setConcurrency(clampConcurrency(Number(slots)));
  }, []);

  useEffect(() => {
    document.title = "OpenBox 快捷面板";
  }, []);

  useEffect(() => {
    applyThemeToDom(theme);
  }, [theme]);

  useEffect(() => {
    void refresh();
    const unlisten = [
      listen("tray-popover-opened", () => {
        void refresh();
      }),
      listen<ProxyConfig>("proxy-config-changed", (event) => {
        setProxyConfig(event.payload);
      }),
      listen<LanServerStatus>("lan-server-status-changed", (event) => {
        setLanStatus(event.payload);
      }),
      listen<ThemeMode>(THEME_CHANGED_EVENT, (event) => {
        if (isThemeMode(event.payload)) setTheme(event.payload);
      }),
      listen<number>(CONCURRENCY_CHANGED_EVENT, (event) => {
        setConcurrency(clampConcurrency(event.payload));
      }),
    ];
    return () => {
      void Promise.all(unlisten).then((stops) => stops.forEach((stop) => stop()));
    };
  }, [refresh]);

  const openMain = (tab?: NavTab) => {
    if (tab) {
      void api.openMainWindowTab(tab);
    } else {
      void api.openMainWindow();
    }
  };

  const changeTheme = (next: ThemeMode) => {
    setTheme(next);
    void emit(THEME_CHANGED_EVENT, next);
  };

  const toggleProxy = async () => {
    if (!proxyConfig?.url) {
      openMain("proxy");
      return;
    }
    setBusy("proxy");
    try {
      const next = await api.setProxyConfig(!proxyConfig.enabled, proxyConfig.url);
      setProxyConfig(next);
    } finally {
      setBusy(null);
    }
  };

  const toggleAutostart = async () => {
    setBusy("autostart");
    try {
      setAutostart(await api.setAutostartEnabled(!autostart));
    } finally {
      setBusy(null);
    }
  };

  const changeConcurrency = async (value: number) => {
    const next = clampConcurrency(value);
    setConcurrency(next);
    try {
      const saved = await api.setInstallConcurrency(next);
      setConcurrency(clampConcurrency(saved));
      void emit(CONCURRENCY_CHANGED_EVENT, saved);
    } catch {
      void refresh();
    }
  };

  const proxyOn = Boolean(proxyConfig?.enabled && proxyConfig.url);
  const lanOn = Boolean(lanStatus?.running);

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <header className="flex items-center justify-between border-b border-border px-4 py-3">
        <div>
          <div className="text-sm font-semibold">OpenBox</div>
          <div className="text-[11px] text-muted-foreground">系统托盘快捷面板</div>
        </div>
        <Button size="sm" variant="outline" onClick={() => openMain()}>
          打开主窗口
        </Button>
      </header>

      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        <button
          type="button"
          onClick={() => void toggleProxy()}
          className="flex w-full items-center justify-between rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-left"
        >
          <span className="flex items-start gap-2">
            <Zap className={cn("mt-0.5 h-4 w-4", proxyOn ? "text-emerald-500" : "text-muted-foreground")} />
            <span>
              <span className="block text-sm font-medium">局域网加速</span>
              <span className="block text-[11px] text-muted-foreground">
                {proxyConfig?.url
                  ? `${proxyOn ? "已开启" : "已停用"} · ${shortProxyLabel(proxyConfig.url)}`
                  : "未配置，点此去设置"}
              </span>
            </span>
          </span>
          {busy === "proxy" ? <Spinner className="h-3.5 w-3.5" /> : null}
        </button>

        <button
          type="button"
          onClick={() => openMain("lan_server")}
          className="flex w-full items-center justify-between rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-left"
        >
          <span className="flex items-start gap-2">
            <QrCode className={cn("mt-0.5 h-4 w-4", lanOn ? "text-emerald-500" : "text-muted-foreground")} />
            <span>
              <span className="block text-sm font-medium">局域网传文件</span>
              <span className="block text-[11px] text-muted-foreground">
                {lanOn ? `运行中 · :${lanStatus?.port ?? 8080}` : "未启动，点此打开"}
              </span>
            </span>
          </span>
        </button>

        <div className="rounded-lg border border-border bg-muted/40 px-3 py-2.5">
          <div className="mb-2 text-sm font-medium">主题</div>
          <div className="inline-flex rounded-[10px] bg-foreground/[0.06] p-[3px]">
            {(
              [
                ["light", "浅色", Sun],
                ["dark", "深色", Moon],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => changeTheme(id)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-[7px] px-3 py-1 text-xs font-medium",
                  theme === id ? "bg-card text-foreground shadow-lift" : "text-muted-foreground"
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={() => void toggleAutostart()}
          className="flex w-full items-center justify-between rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-left"
        >
          <span className="flex items-start gap-2">
            <Power className="mt-0.5 h-4 w-4 text-muted-foreground" />
            <span>
              <span className="block text-sm font-medium">登录时自动启动</span>
              <span className="block text-[11px] text-muted-foreground">
                {autostart ? "已开启，登录 Windows 后停在托盘" : "未开启"}
              </span>
            </span>
          </span>
          {busy === "autostart" ? <Spinner className="h-3.5 w-3.5" /> : null}
        </button>

        <div className="rounded-lg border border-border bg-muted/40 px-3 py-2.5">
          <div className="mb-2 text-sm font-medium">安装并发</div>
          <div className="inline-flex rounded-[10px] bg-foreground/[0.06] p-[3px]">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => void changeConcurrency(n)}
                className={cn(
                  "min-w-7 rounded-[7px] px-2 py-1 text-xs font-medium",
                  concurrency === n ? "bg-card text-foreground shadow-lift" : "text-muted-foreground"
                )}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
      </div>

      <footer className="border-t border-border p-3">
        <Button variant="outline" className="w-full" onClick={() => void api.quitApp()}>
          退出 OpenBox
        </Button>
      </footer>
    </div>
  );
}
