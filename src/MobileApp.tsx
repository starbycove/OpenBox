import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Calendar,
  Fingerprint,
  KeyRound,
  Lock,
  Moon,
  ShieldCheck,
  Smartphone,
  Sun,
  Wifi,
  WifiOff,
} from "lucide-react";
import { api } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  THEME_STORAGE_KEY,
  applyThemeToDom,
  readStoredTheme,
} from "@/lib/theme";
import { cn } from "@/lib/utils";
import { MobileCalendarTab } from "@/pages/mobile/MobileCalendarTab";
import { MobileCodesTab } from "@/pages/mobile/MobileCodesTab";
import { MobileDeviceTab } from "@/pages/mobile/MobileDeviceTab";
import { MobileShareSheetOverlay } from "@/pages/mobile/MobileShareSheetOverlay";
import { MobileTransferTab } from "@/pages/mobile/MobileTransferTab";
import type {
  MobileCompanionSettings,
  MobileIncomingShare,
  MobileMacStatus,
  PairedMacView,
  ThemeMode,
} from "@/types";

type MobileTab = "transfer" | "codes" | "calendar" | "device";

const TAB_ITEMS: Array<{
  id: MobileTab;
  label: string;
  icon: typeof ArrowLeftRight;
}> = [
  { id: "transfer", label: "快传", icon: ArrowLeftRight },
  { id: "codes", label: "验证码", icon: KeyRound },
  { id: "calendar", label: "日历", icon: Calendar },
  { id: "device", label: "设备", icon: Smartphone },
];

const DEFAULT_SETTINGS: MobileCompanionSettings = {
  auto_discovery_enabled: true,
  app_lock_enabled: false,
  privacy_shield_enabled: true,
  lock_timeout_secs: 0,
};

export function MobileApp() {
  const [activeTab, setActiveTab] = useState<MobileTab>("transfer");
  const [transferSubView, setTransferSubView] = useState<
    "files" | "notes" | undefined
  >(undefined);
  const [transferRefreshSignal, setTransferRefreshSignal] = useState(0);
  const [theme, setTheme] = useState<ThemeMode>(() => readStoredTheme());

  const [pairedMac, setPairedMac] = useState<PairedMacView | null>(null);
  const [macStatus, setMacStatus] = useState<MobileMacStatus | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [syncVersion, setSyncVersion] = useState(0);

  // M3: Settings, App Lock & Privacy Shield
  const [settings, setSettings] =
    useState<MobileCompanionSettings>(DEFAULT_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [isLocked, setIsLocked] = useState(false);
  const [authenticating, setAuthenticating] = useState(false);
  const [lockError, setLockError] = useState<string | null>(null);
  const [isBackgroundShielded, setIsBackgroundShielded] = useState(false);

  // M3: System Share Sheet payload
  const [pendingShare, setPendingShare] = useState<MobileIncomingShare | null>(
    null
  );

  const settingsRef = useRef<MobileCompanionSettings>(DEFAULT_SETTINGS);
  const pairedMacRef = useRef<PairedMacView | null>(null);
  const isLockedRef = useRef(false);
  const backgroundedAtRef = useRef<number | null>(null);
  const authenticatingRef = useRef(false);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    pairedMacRef.current = pairedMac;
  }, [pairedMac]);

  useEffect(() => {
    isLockedRef.current = isLocked;
  }, [isLocked]);

  useEffect(() => {
    applyThemeToDom(theme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  // Trigger native BiometricPrompt unlock
  const requestUnlock = useCallback(async () => {
    if (authenticatingRef.current) return;
    authenticatingRef.current = true;
    setAuthenticating(true);
    setLockError(null);
    try {
      const res = await api.mobileAuthenticateBiometric(
        "解锁 OpenBox",
        "验证指纹、面容或锁屏密码以查看验证码与日历"
      );
      if (res.authenticated) {
        setIsLocked(false);
        setLockError(null);
      } else if (!res.cancelled && res.error) {
        setLockError(res.error);
      }
    } catch (e) {
      setLockError(`验证失败：${String(e)}`);
    } finally {
      authenticatingRef.current = false;
      setAuthenticating(false);
    }
  }, []);

  // Load persisted mobile settings once on startup
  useEffect(() => {
    let active = true;
    void api
      .mobileGetSettings()
      .then((loaded) => {
        if (!active) return;
        setSettings(loaded);
        settingsRef.current = loaded;
        setSettingsLoaded(true);
        if (loaded.app_lock_enabled) {
          setIsLocked(true);
          isLockedRef.current = true;
          void requestUnlock();
        }
      })
      .catch(() => {
        if (active) setSettingsLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [requestUnlock]);

  // Synchronize Android FLAG_SECURE whenever privacy / lock / activeTab changes
  useEffect(() => {
    if (!settingsLoaded) return;
    const isSensitiveTab = activeTab === "codes" || activeTab === "calendar";
    const shouldSecure =
      settings.privacy_shield_enabled ||
      (settings.app_lock_enabled && (isLocked || isSensitiveTab));
    void api.mobileSetPrivacyScreen(shouldSecure).catch(() => {});
  }, [
    settingsLoaded,
    settings.privacy_shield_enabled,
    settings.app_lock_enabled,
    activeTab,
    isLocked,
  ]);

  const refreshMacState = useCallback(async (allowMdnsOverride?: boolean) => {
    setCheckingStatus(true);
    try {
      const mac = await api.mobileGetPairedMac();
      setPairedMac(mac);
      if (mac) {
        const allowMdns =
          allowMdnsOverride ?? settingsRef.current.auto_discovery_enabled;
        const status = await api.mobileCheckMacStatus(allowMdns);
        setMacStatus(status);
        // If mDNS silently refreshed the Mac's IP/port, reload pairedMac view
        if (
          status.reconnected_via_mdns ||
          (status.host && status.host !== mac.host) ||
          (status.port && status.port !== mac.port)
        ) {
          const updatedMac = await api.mobileGetPairedMac();
          setPairedMac(updatedMac);
          setTransferRefreshSignal((n) => n + 1);
        }
      } else {
        setMacStatus(null);
      }
    } catch {
      // ignore initial check errors
    } finally {
      setCheckingStatus(false);
    }
  }, []);

  const handleDiscoverReconnect = useCallback(async () => {
    setCheckingStatus(true);
    try {
      const res = await api.mobileDiscoverAndReconnect();
      setMacStatus(res.status);
      const latestMac = await api.mobileGetPairedMac();
      setPairedMac(latestMac);
      if (res.reconnected) {
        setTransferRefreshSignal((n) => n + 1);
        const addr =
          res.updated_host && res.updated_port
            ? `${res.updated_host}:${res.updated_port}`
            : latestMac
            ? `${latestMac.host}:${latestMac.port}`
            : "";
        return {
          reconnected: true,
          message: res.matched_mac
            ? `已通过 mDNS 发现「${res.matched_mac.mac_name}」并静默重连（${addr}）`
            : `已重新连接到 Mac（${addr}）`,
        };
      }
      if (res.status.revoked) {
        return {
          reconnected: false,
          message: "Mac 已撤销本机授权，请重新扫码配对",
        };
      }
      return {
        reconnected: false,
        message:
          res.discovered_count > 0
            ? `同网段发现 ${res.discovered_count} 台 OpenBox，但未匹配到已配对的 Mac 指纹`
            : "当前 Wi-Fi 未发现已配对 Mac，请确认 Mac 端「局域网服务」已开启且在同一局域网",
      };
    } finally {
      setCheckingStatus(false);
    }
  }, []);

  const checkPendingShare = useCallback(async () => {
    try {
      const incoming = await api.mobileGetPendingShare();
      if (incoming) {
        setPendingShare(incoming);
      }
    } catch {
      // ignore share bridge errors on non-Android platforms
    }
  }, []);

  // Initial status & cold-start Share Sheet check
  useEffect(() => {
    if (!settingsLoaded) return;
    void refreshMacState(settingsRef.current.auto_discovery_enabled);
    void checkPendingShare();
  }, [settingsLoaded, refreshMacState, checkPendingShare]);

  // Listen to hot-start Share Sheet events & foreground/background lifecycle
  useEffect(() => {
    const onShareEvent = () => {
      void checkPendingShare();
      if (pairedMacRef.current) {
        void refreshMacState(settingsRef.current.auto_discovery_enabled);
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        // Immediately veil sensitive UI before Android snapshots task thumbnail
        if (
          settingsRef.current.privacy_shield_enabled ||
          settingsRef.current.app_lock_enabled
        ) {
          setIsBackgroundShielded(true);
        }
        if (settingsRef.current.app_lock_enabled) {
          backgroundedAtRef.current = Date.now();
          if (settingsRef.current.lock_timeout_secs === 0) {
            setIsLocked(true);
          }
        }
      } else {
        setIsBackgroundShielded(false);

        if (settingsRef.current.app_lock_enabled) {
          const bgAt = backgroundedAtRef.current;
          backgroundedAtRef.current = null;
          const timeoutMs = settingsRef.current.lock_timeout_secs * 1000;
          const shouldLock =
            isLockedRef.current ||
            (bgAt !== null && Date.now() - bgAt >= timeoutMs);
          if (shouldLock) {
            setIsLocked(true);
            void requestUnlock();
          }
        }

        // Returning to foreground: silently refresh mDNS connection & check new shares
        void checkPendingShare();
        if (
          pairedMacRef.current &&
          settingsRef.current.auto_discovery_enabled
        ) {
          void refreshMacState(true);
        }
      }
    };

    window.addEventListener("openbox-share-intent", onShareEvent);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("openbox-share-intent", onShareEvent);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [checkPendingShare, refreshMacState, requestUnlock]);

  const handleUpdateSettings = useCallback(
    async (next: MobileCompanionSettings) => {
      const saved = await api.mobileUpdateSettings(next);
      setSettings(saved);
      settingsRef.current = saved;
      if (!saved.app_lock_enabled) {
        setIsLocked(false);
        setLockError(null);
      }
    },
    []
  );

  const handlePaired = (mac: PairedMacView) => {
    setPairedMac(mac);
    setSyncVersion((v) => v + 1);
    void refreshMacState(false);
  };

  const handleUnpaired = () => {
    setPairedMac(null);
    setMacStatus(null);
  };

  const handleAccountsSynced = useCallback(() => {
    setSyncVersion((v) => v + 1);
  }, []);

  const handleAuthRevoked = useCallback(() => {
    setMacStatus((prev) =>
      prev
        ? { ...prev, revoked: true, reachable: true }
        : {
            paired: true,
            reachable: true,
            revoked: true,
            mac_name: pairedMac?.mac_name ?? null,
            mac_fingerprint: pairedMac?.mac_fingerprint ?? null,
            allow_upload: false,
            show_hidden: false,
            root_name: null,
            error: "设备授权已被撤销",
          }
    );
  }, [pairedMac?.mac_fingerprint, pairedMac?.mac_name]);

  const handleDismissShare = useCallback(async () => {
    setPendingShare(null);
    await api.mobileClearPendingShare().catch(() => {});
  }, []);

  const handleShareDelivered = useCallback(
    (targetSubView?: "files" | "notes") => {
      setPendingShare(null);
      if (targetSubView) {
        setTransferSubView(targetSubView);
      }
      setActiveTab("transfer");
      setTransferRefreshSignal((n) => n + 1);
    },
    []
  );

  const currentTabTitle =
    TAB_ITEMS.find((t) => t.id === activeTab)?.label ?? "OpenBox";

  const showSensitiveContent = !(settings.app_lock_enabled && isLocked);

  return (
    <div className="relative flex h-full flex-col bg-background text-foreground">
      {/* 顶部栏 */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border bg-card/85 px-4 backdrop-blur-md">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary text-xs font-bold text-primary-foreground">
            OB
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold tracking-tight">
              OpenBox · {currentTabTitle}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {pairedMac && (
            <button
              type="button"
              onClick={() => setActiveTab("device")}
              className="cursor-pointer"
            >
              {checkingStatus ? (
                <Badge variant="secondary" className="gap-1 text-[10px]">
                  <Spinner className="h-2.5 w-2.5" />
                  自动重连中
                </Badge>
              ) : macStatus?.revoked ? (
                <Badge variant="destructive" className="text-[10px]">
                  已撤销
                </Badge>
              ) : macStatus?.reachable ? (
                <Badge variant="success" className="gap-1 text-[10px]">
                  <Wifi className="h-2.5 w-2.5" />
                  {pairedMac.mac_name}
                </Badge>
              ) : (
                <Badge variant="outline" className="gap-1 text-[10px]">
                  <WifiOff className="h-2.5 w-2.5" />
                  离线
                </Badge>
              )}
            </button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-8 w-8 p-0"
            aria-label="切换明暗主题"
            onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
          >
            {theme === "dark" ? (
              <Sun className="h-4 w-4" />
            ) : (
              <Moon className="h-4 w-4" />
            )}
          </Button>
        </div>
      </header>

      {/* 主内容滚动区 */}
      <main className="flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-xl pb-4">
          {activeTab === "transfer" && (
            <MobileTransferTab
              pairedMac={pairedMac}
              macStatus={macStatus}
              reconnecting={checkingStatus}
              autoDiscoveryEnabled={settings.auto_discovery_enabled}
              refreshSignal={transferRefreshSignal}
              initialSubView={transferSubView}
              onGoToDeviceTab={() => setActiveTab("device")}
              onTriggerReconnect={() => void handleDiscoverReconnect()}
              onAuthRevoked={handleAuthRevoked}
            />
          )}

          {activeTab === "codes" && showSensitiveContent && (
            <MobileCodesTab
              syncVersion={syncVersion}
              onGoToDeviceTab={() => setActiveTab("device")}
            />
          )}

          {activeTab === "calendar" && showSensitiveContent && (
            <MobileCalendarTab
              syncVersion={syncVersion}
              onGoToDeviceTab={() => setActiveTab("device")}
            />
          )}

          {activeTab === "device" && (
            <MobileDeviceTab
              pairedMac={pairedMac}
              macStatus={macStatus}
              checkingStatus={checkingStatus}
              syncVersion={syncVersion}
              settings={settings}
              onUpdateSettings={handleUpdateSettings}
              onDiscoverReconnect={handleDiscoverReconnect}
              onPaired={handlePaired}
              onUnpaired={handleUnpaired}
              onRefreshStatus={() =>
                void refreshMacState(settings.auto_discovery_enabled)
              }
              onAccountsSynced={handleAccountsSynced}
            />
          )}
        </div>
      </main>

      {/* 底部 4 Tab 导航栏 */}
      <nav
        aria-label="底部导航"
        className="grid shrink-0 grid-cols-4 border-t border-border bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md"
      >
        {TAB_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={cn(
                "flex flex-col items-center justify-center gap-1 py-2.5 text-[11px] font-medium transition-colors cursor-pointer",
                active
                  ? "text-primary"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Icon className={cn("h-4.5 w-4.5", active && "stroke-[2.25]")} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* 系统分享菜单（Share Sheet）轻量投递界面 */}
      {pendingShare && !isLocked && (
        <MobileShareSheetOverlay
          share={pendingShare}
          pairedMac={pairedMac}
          macStatus={macStatus}
          reconnecting={checkingStatus}
          onRetryReconnect={async () => {
            await handleDiscoverReconnect();
          }}
          onDismiss={handleDismissShare}
          onDelivered={handleShareDelivered}
          onAuthRevoked={handleAuthRevoked}
        />
      )}

      {/* 生物识别 / 系统锁屏全屏遮罩（锁定时不挂载验证码/日历 DOM） */}
      {settings.app_lock_enabled && isLocked && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="OpenBox 应用锁"
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-background/98 px-6 text-center backdrop-blur-xl"
        >
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-primary/12 text-primary shadow-sm">
            <Lock className="h-8 w-8" />
          </div>
          <h1 className="mt-5 text-lg font-semibold tracking-tight">
            OpenBox 已锁定
          </h1>
          <p className="mt-1.5 max-w-xs text-xs leading-relaxed text-muted-foreground">
            请通过生物识别（指纹 / 面容）或系统锁屏密码解锁，以保护你的 2FA 验证码与日历隐私数据。
          </p>
          {lockError && (
            <div className="mt-3 max-w-xs rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[11px] text-destructive">
              {lockError}
            </div>
          )}
          <Button
            className="mt-6 h-10 w-full max-w-xs text-sm font-medium"
            disabled={authenticating}
            onClick={() => void requestUnlock()}
          >
            {authenticating ? (
              <Spinner className="h-4 w-4" />
            ) : (
              <Fingerprint className="h-4 w-4" />
            )}
            {authenticating ? "正在验证身份..." : "验证身份并解锁"}
          </Button>
        </div>
      )}

      {/* 后台多任务防窥遮罩层（切至后台瞬间隐藏明文验证码与敏感信息） */}
      {isBackgroundShielded && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-[60] flex flex-col items-center justify-center bg-background"
        >
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/12 text-primary">
            <ShieldCheck className="h-7 w-7" />
          </div>
          <div className="mt-3 text-sm font-semibold">OpenBox 隐私保护中</div>
          <div className="mt-1 text-xs text-muted-foreground">
            已自动隐藏验证码与敏感页面内容
          </div>
        </div>
      )}
    </div>
  );
}
