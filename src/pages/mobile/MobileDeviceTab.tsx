import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  EyeOff,
  Fingerprint,
  Globe,
  KeyRound,
  Laptop,
  Link2Off,
  QrCode,
  Radar,
  RefreshCw,
  ScanLine,
  ShieldAlert,
  ShieldCheck,
  Wifi,
  WifiOff,
} from "lucide-react";
import { api } from "@/api";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import type {
  MobileAccountSyncResult,
  MobileBiometricCapability,
  MobileCompanionSettings,
  MobileMacStatus,
  MobileSyncState,
  PairedMacView,
  ProxyConfig,
} from "@/types";

interface MobileDeviceTabProps {
  pairedMac: PairedMacView | null;
  macStatus: MobileMacStatus | null;
  checkingStatus: boolean;
  syncVersion: number;
  settings: MobileCompanionSettings;
  onUpdateSettings: (next: MobileCompanionSettings) => Promise<void>;
  onDiscoverReconnect: () => Promise<{
    reconnected: boolean;
    message: string;
  }>;
  onPaired: (mac: PairedMacView) => void;
  onUnpaired: () => void;
  onRefreshStatus: () => void;
  onAccountsSynced: () => void;
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function MobileDeviceTab({
  pairedMac,
  macStatus,
  checkingStatus,
  syncVersion,
  settings,
  onUpdateSettings,
  onDiscoverReconnect,
  onPaired,
  onUnpaired,
  onRefreshStatus,
  onAccountsSynced,
}: MobileDeviceTabProps) {
  const [deviceName, setDeviceName] = useState("Android 手机");
  const [manualUri, setManualUri] = useState("");
  const [showManual, setShowManual] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [unpairing, setUnpairing] = useState(false);
  const [discoveringMdns, setDiscoveringMdns] = useState(false);
  const [togglingLock, setTogglingLock] = useState(false);
  const [togglingPrivacy, setTogglingPrivacy] = useState(false);
  const [biometricCap, setBiometricCap] =
    useState<MobileBiometricCapability | null>(null);

  // Account sync state
  const [syncState, setSyncState] = useState<MobileSyncState | null>(null);
  const [showSyncPanel, setShowSyncPanel] = useState(false);
  const [syncCodeInput, setSyncCodeInput] = useState("");
  const [manualSyncUri, setManualSyncUri] = useState("");
  const [showManualSync, setShowManualSync] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [scanningSyncQr, setScanningSyncQr] = useState(false);

  // Mobile proxy config (for Gmail IMAP & Calendar .ics on restricted Wi-Fi)
  const [showProxyCard, setShowProxyCard] = useState(false);
  const [proxyConfig, setProxyConfig] = useState<ProxyConfig>({
    enabled: false,
    url: null,
  });
  const [proxyUrlDraft, setProxyUrlDraft] = useState("");
  const [proxySaving, setProxySaving] = useState(false);
  const [proxyTesting, setProxyTesting] = useState(false);

  const [feedback, setFeedback] = useState<{
    type: "success" | "destructive" | "info";
    text: string;
  } | null>(null);

  const loadSyncAndProxyState = useCallback(async () => {
    try {
      const [s, p, bio] = await Promise.all([
        api.mobileGetSyncState(),
        api.getProxyConfig(),
        api.mobileGetBiometricCapability().catch(() => null),
      ]);
      setSyncState(s);
      setProxyConfig(p);
      setProxyUrlDraft(p.url || "");
      if (bio) setBiometricCap(bio);
    } catch {
      // ignore initial read errors
    }
  }, []);

  const handleToggleAutoDiscovery = async () => {
    const nextEnabled = !settings.auto_discovery_enabled;
    try {
      await onUpdateSettings({
        ...settings,
        auto_discovery_enabled: nextEnabled,
      });
      setFeedback({
        type: "info",
        text: nextEnabled
          ? "已开启同 Wi-Fi mDNS 自动发现，回到局域网将自动刷新 Mac IP 并无感重连"
          : "已关闭同 Wi-Fi 自动发现，将仅连接上次保存的局域网地址",
      });
    } catch (e) {
      setFeedback({ type: "destructive", text: `保存设置失败: ${String(e)}` });
    }
  };

  const handleScanMdnsNow = async () => {
    setDiscoveringMdns(true);
    setFeedback(null);
    try {
      const res = await onDiscoverReconnect();
      setFeedback({
        type: res.reconnected ? "success" : "info",
        text: res.message,
      });
    } catch (e) {
      setFeedback({ type: "destructive", text: `mDNS 发现失败: ${String(e)}` });
    } finally {
      setDiscoveringMdns(false);
    }
  };

  const handleToggleAppLock = async () => {
    const enabling = !settings.app_lock_enabled;
    setTogglingLock(true);
    setFeedback(null);
    try {
      if (enabling) {
        const cap = await api.mobileGetBiometricCapability();
        setBiometricCap(cap);
        if (!cap.available) {
          setFeedback({
            type: "destructive",
            text: "当前设备未启用指纹、面容或系统锁屏密码，请先在系统安全设置中开启后再启用应用锁",
          });
          return;
        }
        const auth = await api.mobileAuthenticateBiometric(
          "开启 OpenBox 应用锁",
          "验证指纹、面容或锁屏密码以确认启用保护"
        );
        if (!auth.authenticated) {
          setFeedback({
            type: auth.cancelled ? "info" : "destructive",
            text: auth.cancelled
              ? "已取消开启应用锁"
              : auth.error || "身份验证未通过，未开启应用锁",
          });
          return;
        }
      }
      await onUpdateSettings({
        ...settings,
        app_lock_enabled: enabling,
      });
      setFeedback({
        type: "success",
        text: enabling
          ? "已开启应用锁：重新进入 App 时需通过生物识别或锁屏验证，保护「验证码」与「日历」"
          : "已关闭应用锁",
      });
    } catch (e) {
      setFeedback({ type: "destructive", text: `切换应用锁失败: ${String(e)}` });
    } finally {
      setTogglingLock(false);
    }
  };

  const handleTogglePrivacyShield = async () => {
    const nextEnabled = !settings.privacy_shield_enabled;
    setTogglingPrivacy(true);
    setFeedback(null);
    try {
      await onUpdateSettings({
        ...settings,
        privacy_shield_enabled: nextEnabled,
      });
      setFeedback({
        type: "info",
        text: nextEnabled
          ? "已开启后台防窥与防截屏保护（FLAG_SECURE），切至多任务视图不暴露明文 2FA 验证码"
          : "已关闭全局防窥保护（开启应用锁时敏感页仍受保护）",
      });
    } catch (e) {
      setFeedback({
        type: "destructive",
        text: `切换防窥保护失败: ${String(e)}`,
      });
    } finally {
      setTogglingPrivacy(false);
    }
  };

  useEffect(() => {
    void loadSyncAndProxyState();
  }, [loadSyncAndProxyState, syncVersion, pairedMac?.device_id]);

  const performPair = async (payload: string) => {
    const trimmed = payload.trim();
    if (!trimmed) {
      setFeedback({ type: "destructive", text: "请粘贴有效的 OpenBox 配对串" });
      return;
    }
    setPairing(true);
    setFeedback(null);
    try {
      const mac = await api.mobilePairWithMac(
        trimmed,
        deviceName.trim() || null
      );
      setManualUri("");
      setShowManual(false);
      const syncHint =
        mac.last_synced_at !== null
          ? `，并已完成初始账号加密同步（${mac.synced_account_count ?? 0} 个账号）`
          : "";
      setFeedback({
        type: "success",
        text: `已与「${mac.mac_name}」建立长期配对信任${syncHint}`,
      });
      onPaired(mac);
      onAccountsSynced();
    } catch (e) {
      setFeedback({ type: "destructive", text: String(e) });
    } finally {
      setPairing(false);
    }
  };

  const scanOpenBoxQr = async (): Promise<
    | { kind: "text"; content: string }
    | { kind: "denied" }
    | { kind: "cancelled" }
    | { kind: "failed"; message: string }
  > => {
    try {
      const result = await api.mobileScanQr();
      if (result.status === "ok" && result.content?.trim()) {
        return { kind: "text", content: result.content.trim() };
      }
      if (result.status === "denied") return { kind: "denied" };
      if (result.status === "cancelled") return { kind: "cancelled" };
      return {
        kind: "failed",
        message: result.message?.trim() || "扫码界面没有打开",
      };
    } catch (e) {
      return { kind: "failed", message: String(e) };
    }
  };

  const handleScanQr = async () => {
    setScanning(true);
    setFeedback(null);
    try {
      const scanned = await scanOpenBoxQr();
      if (scanned.kind === "text") {
        await performPair(scanned.content);
        return;
      }
      if (scanned.kind === "cancelled") {
        setFeedback({ type: "info", text: "已取消扫码" });
        return;
      }
      if (scanned.kind === "denied") {
        setFeedback({
          type: "destructive",
          text: "未授予相机权限。请在系统设置中允许 OpenBox 使用相机，或在下方手动粘贴配对串。",
        });
        setShowManual(true);
        return;
      }
      setFeedback({
        type: "destructive",
        text: `扫码不可用（${scanned.message}），可使用下方手动输入配对串完成配对`,
      });
      setShowManual(true);
    } finally {
      setScanning(false);
    }
  };

  const applySyncSuccess = (res: MobileAccountSyncResult) => {
    setSyncCodeInput("");
    setManualSyncUri("");
    setShowManualSync(false);
    setShowSyncPanel(false);
    setFeedback({
      type: "success",
      text: `已从「${res.mac_name}」完成端到端加密同步：共 ${res.account_count} 个账号（2FA ${res.totp_count} · Gmail ${res.imap_count} · 日历 ${res.calendar_count}），已换用本机 Keystore 重新加密存储`,
    });
    onAccountsSynced();
    onRefreshStatus();
  };

  const performSyncByQr = async (payload: string) => {
    const trimmed = payload.trim();
    if (!trimmed) {
      setFeedback({
        type: "destructive",
        text: "请粘贴 Mac 上生成的 openbox://sync?... 同步串",
      });
      return;
    }
    setSyncing(true);
    setFeedback(null);
    try {
      const res = await api.mobileSyncAccountsByQr(trimmed);
      applySyncSuccess(res);
    } catch (e) {
      setFeedback({ type: "destructive", text: String(e) });
    } finally {
      setSyncing(false);
    }
  };

  const handleScanSyncQr = async () => {
    setScanningSyncQr(true);
    setFeedback(null);
    try {
      const scanned = await scanOpenBoxQr();
      if (scanned.kind === "text") {
        await performSyncByQr(scanned.content);
        return;
      }
      if (scanned.kind === "cancelled") {
        setFeedback({ type: "info", text: "已取消扫描同步码" });
        return;
      }
      if (scanned.kind === "denied") {
        setFeedback({
          type: "destructive",
          text: "未授予相机权限。请在系统设置中允许 OpenBox 使用相机，或输入 6 位同步确认码，或粘贴同步串。",
        });
        setShowManualSync(true);
        return;
      }
      setFeedback({
        type: "destructive",
        text: `扫码不可用（${scanned.message}），可直接使用 6 位确认码或手动粘贴同步串`,
      });
      setShowManualSync(true);
    } finally {
      setScanningSyncQr(false);
    }
  };

  const handleSyncByCode = async () => {
    const cleaned = syncCodeInput.replace(/\D/g, "");
    if (cleaned.length !== 6) {
      setFeedback({
        type: "destructive",
        text: "请输入 Mac「已配对设备 → 同步账号」中显示的 6 位数字确认码",
      });
      return;
    }
    setSyncing(true);
    setFeedback(null);
    try {
      const res = await api.mobileSyncAccountsByCode(cleaned);
      applySyncSuccess(res);
    } catch (e) {
      setFeedback({ type: "destructive", text: String(e) });
    } finally {
      setSyncing(false);
    }
  };

  const handleUnpair = async () => {
    setUnpairing(true);
    setFeedback(null);
    try {
      await api.mobileUnpairMac();
      setFeedback({ type: "info", text: "已解除当前 Mac 配对" });
      onUnpaired();
    } catch (e) {
      setFeedback({ type: "destructive", text: `解除配对失败: ${String(e)}` });
    } finally {
      setUnpairing(false);
    }
  };

  const handleSaveProxy = async (enabled: boolean) => {
    setProxySaving(true);
    setFeedback(null);
    try {
      const next = await api.setProxyConfig(
        enabled,
        proxyUrlDraft.trim() || null
      );
      setProxyConfig(next);
      setProxyUrlDraft(next.url || "");
      setFeedback({
        type: "success",
        text: next.enabled
          ? `已启用代理通道：${next.url}`
          : "已切换为手机直连模式",
      });
    } catch (e) {
      setFeedback({ type: "destructive", text: `保存代理配置失败: ${String(e)}` });
    } finally {
      setProxySaving(false);
    }
  };

  const handleTestProxy = async () => {
    const target = proxyUrlDraft.trim();
    if (!target) {
      setFeedback({
        type: "destructive",
        text: "请先输入代理地址，例如 http://192.168.1.10:7897",
      });
      return;
    }
    setProxyTesting(true);
    setFeedback(null);
    try {
      const res = await api.testProxy(target);
      if (res.ok) {
        setFeedback({
          type: "success",
          text: `代理连通正常（延迟 ${res.latency_ms ?? 0} ms）`,
        });
      } else {
        setFeedback({
          type: "destructive",
          text: `代理测试失败：${res.error || "无法连接"}`,
        });
      }
    } catch (e) {
      setFeedback({ type: "destructive", text: `代理测试失败: ${String(e)}` });
    } finally {
      setProxyTesting(false);
    }
  };

  const lastSyncedText = formatTime(
    syncState?.last_synced_at ?? pairedMac?.last_synced_at
  );

  return (
    <div className="space-y-4">
      {feedback && (
        <Alert variant={feedback.type}>
          {feedback.type === "success" ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          )}
          <AlertDescription className="mt-0 text-xs">
            {feedback.text}
          </AlertDescription>
        </Alert>
      )}

      {/* 已配对 Mac 状态卡 */}
      {pairedMac ? (
        <>
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                    <Laptop className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <CardTitle className="truncate text-sm">
                      {macStatus?.mac_name || pairedMac.mac_name}
                    </CardTitle>
                    <CardDescription className="font-mono text-[11px]">
                      {pairedMac.host}:{pairedMac.port}
                    </CardDescription>
                  </div>
                </div>
                {checkingStatus ? (
                  <Badge variant="secondary" className="gap-1">
                    <Spinner className="h-3 w-3" />
                    检测中
                  </Badge>
                ) : macStatus?.revoked ? (
                  <Badge variant="destructive" className="gap-1">
                    <ShieldAlert className="h-3 w-3" />
                    授权已撤销
                  </Badge>
                ) : macStatus?.reachable ? (
                  <Badge variant="success" className="gap-1">
                    <Wifi className="h-3 w-3" />
                    已连接
                  </Badge>
                ) : (
                  <Badge variant="outline" className="gap-1 text-muted-foreground">
                    <WifiOff className="h-3 w-3" />
                    未连接
                  </Badge>
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {macStatus?.revoked && (
                <Alert variant="destructive">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  <AlertDescription className="mt-0 text-xs">
                    Mac 端已撤销该设备授权，请点击下方「重新扫码配对」建立新连接。
                  </AlertDescription>
                </Alert>
              )}

              {macStatus &&
                !macStatus.reachable &&
                !macStatus.revoked &&
                macStatus.error && (
                  <div className="rounded-lg border border-border bg-muted/35 px-3 py-2 text-[11px] text-muted-foreground">
                    无法访问 Mac 局域网服务，请确认手机与 Mac 处于同一 Wi-Fi 且 Mac 端「局域网服务」已启动（已同步的 2FA 动态码与日历缓存仍可离线使用）。
                  </div>
                )}

              <div className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-muted/20 p-3 text-[11px]">
                <div>
                  <div className="text-muted-foreground">本机名称</div>
                  <div className="mt-0.5 font-medium text-foreground">
                    {pairedMac.device_name}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">Mac 共享目录</div>
                  <div className="mt-0.5 truncate font-medium text-foreground">
                    {macStatus?.root_name || "—"}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">上次同步账号</div>
                  <div className="mt-0.5 font-medium text-foreground">
                    {lastSyncedText}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">已同步凭据</div>
                  <div className="mt-0.5 font-medium text-foreground tabular-nums">
                    {syncState
                      ? `${syncState.synced_account_count} 账号（2FA ${syncState.totp_count}）`
                      : "—"}
                  </div>
                </div>
                <div className="col-span-2 flex items-center justify-between border-t border-border/60 pt-2">
                  <span className="text-muted-foreground">Mac 设备指纹</span>
                  <span className="font-mono text-[10px] text-foreground/80">
                    {pairedMac.mac_fingerprint}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-9 text-xs"
                  disabled={checkingStatus || discoveringMdns}
                  onClick={() => void handleScanMdnsNow()}
                >
                  {checkingStatus || discoveringMdns ? (
                    <Spinner className="h-3.5 w-3.5" />
                  ) : (
                    <Radar className="h-3.5 w-3.5" />
                  )}
                  mDNS 重连
                </Button>
                <Button
                  size="sm"
                  className="h-9 text-xs"
                  disabled={scanning || pairing}
                  onClick={handleScanQr}
                >
                  {scanning || pairing ? (
                    <Spinner className="h-3.5 w-3.5" />
                  ) : (
                    <ScanLine className="h-3.5 w-3.5" />
                  )}
                  重新扫码配对
                </Button>
              </div>

              {/* 同 Wi-Fi mDNS 自动发现开关 */}
              <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 px-3 py-2.5">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-foreground">
                    同 Wi-Fi 自动发现（mDNS）
                  </div>
                  <div className="text-[11px] leading-snug text-muted-foreground">
                    回到同一局域网自动发现 Mac 最新 IP 并静默重连
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.auto_discovery_enabled}
                  aria-label="切换同 Wi-Fi 自动发现"
                  onClick={() => void handleToggleAutoDiscovery()}
                  className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                    settings.auto_discovery_enabled
                      ? "bg-primary"
                      : "bg-muted-foreground/30"
                  }`}
                >
                  <span
                    className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-xs transition-transform ${
                      settings.auto_discovery_enabled
                        ? "translate-x-4.5"
                        : "translate-x-0.5"
                    }`}
                  />
                </button>
              </div>

              <Button
                variant="ghost"
                size="sm"
                className="h-8 w-full text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                disabled={unpairing}
                onClick={handleUnpair}
              >
                {unpairing ? (
                  <Spinner className="h-3.5 w-3.5" />
                ) : (
                  <Link2Off className="h-3.5 w-3.5" />
                )}
                解除与 Mac 的配对
              </Button>
            </CardContent>
          </Card>

          {/* 同步最新账号数据卡（需 Mac 显式确认授权） */}
          <Card>
            <CardHeader className="pb-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-4 w-4 text-primary" />
                  <CardTitle className="text-sm">同步最新账号数据</CardTitle>
                </div>
                <Badge variant="outline" className="text-[10px]">
                  上次：{lastSyncedText}
                </Badge>
              </div>
              <CardDescription className="text-xs leading-relaxed">
                Mac 为唯一主库。为防止长期令牌泄露被静默导出凭据，每次重新同步需在 Mac 端「局域网服务 → 已配对设备」中点击「同步账号」批准。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {!showSyncPanel ? (
                <Button
                  className="h-10 w-full text-xs font-medium"
                  disabled={macStatus?.revoked}
                  onClick={() => setShowSyncPanel(true)}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  同步最新账号数据（2FA / Gmail / 日历）
                </Button>
              ) : (
                <div className="space-y-3 rounded-lg border border-primary/30 bg-primary/[0.03] p-3">
                  <div className="text-[11px] leading-relaxed text-muted-foreground">
                    1. 请在 Mac 版 OpenBox「局域网服务 → 已配对设备」找到本机，点击「同步账号」
                    <br />
                    2. 扫描 Mac 弹出的同步二维码，或输入 Mac 上显示的 6 位一次性确认码
                  </div>

                  {/* 方式 A：扫描同步二维码 */}
                  <Button
                    size="sm"
                    className="h-9 w-full text-xs"
                    disabled={syncing || scanningSyncQr}
                    onClick={handleScanSyncQr}
                  >
                    {scanningSyncQr ? (
                      <Spinner className="h-3.5 w-3.5" />
                    ) : (
                      <ScanLine className="h-3.5 w-3.5" />
                    )}
                    {scanningSyncQr ? "正在打开相机..." : "扫描 Mac 同步二维码"}
                  </Button>

                  {/* 方式 B：输入 6 位确认码（X25519 ECDH 端到端加密） */}
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={7}
                      value={syncCodeInput}
                      onChange={(e) => setSyncCodeInput(e.target.value)}
                      placeholder="输入 Mac 6 位确认码"
                      className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 font-mono text-sm tracking-[0.2em] outline-none focus:border-primary"
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-9 shrink-0 px-3 text-xs"
                      disabled={syncing || syncCodeInput.replace(/\D/g, "").length !== 6}
                      onClick={() => void handleSyncByCode()}
                    >
                      {syncing ? <Spinner className="h-3.5 w-3.5" /> : null}
                      立即同步
                    </Button>
                  </div>

                  {/* 手动粘贴同步串兜底 */}
                  <div className="flex items-center justify-between pt-0.5">
                    <button
                      type="button"
                      className="text-[11px] text-muted-foreground underline underline-offset-2 cursor-pointer"
                      onClick={() => setShowManualSync((v) => !v)}
                    >
                      {showManualSync ? "收起手动同步串" : "手动粘贴同步串"}
                    </button>
                    <button
                      type="button"
                      className="text-[11px] text-muted-foreground cursor-pointer"
                      onClick={() => setShowSyncPanel(false)}
                    >
                      收起
                    </button>
                  </div>

                  {showManualSync && (
                    <div className="space-y-2 pt-1">
                      <textarea
                        rows={2}
                        value={manualSyncUri}
                        onChange={(e) => setManualSyncUri(e.target.value)}
                        placeholder="粘贴 openbox://sync?v=1&h=... 同步串"
                        className="w-full rounded-md border border-input bg-background p-2 font-mono text-[11px] outline-none focus:border-primary"
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 w-full text-xs"
                        disabled={syncing || !manualSyncUri.trim()}
                        onClick={() => void performSyncByQr(manualSyncUri)}
                      >
                        使用同步串拉取加密快照
                      </Button>
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center gap-1.5 rounded-lg bg-muted/35 px-3 py-2 text-[11px] text-muted-foreground">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                <span>
                  传输层 AES-256-GCM 加密 · 落盘自动换用本机 Android Keystore 主密钥重加密
                </span>
              </div>
            </CardContent>
          </Card>
        </>
      ) : (
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <QrCode className="h-4 w-4 text-primary" />
              <CardTitle className="text-sm">扫码配对你的 Mac</CardTitle>
            </div>
            <CardDescription className="text-xs leading-relaxed">
              在 Mac 版 OpenBox 打开「局域网服务」→ 启动服务器 → 二维码区切换至「配对安卓端」，使用本机扫码建立长期加密信任并自动同步初始 Google 账号快照。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1.5">
              <label className="text-[11px] font-medium text-muted-foreground">
                本机显示名称（将展示在 Mac 已配对设备列表）
              </label>
              <input
                type="text"
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="例如 Pixel 9 / 小米 15"
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-xs outline-none focus:border-primary"
              />
            </div>

            <Button
              className="h-10 w-full text-sm font-medium"
              disabled={scanning || pairing}
              onClick={handleScanQr}
            >
              {scanning || pairing ? (
                <Spinner className="h-4 w-4" />
              ) : (
                <ScanLine className="h-4 w-4" />
              )}
              {scanning
                ? "正在打开相机扫码..."
                : pairing
                ? "正在加密配对与初始同步..."
                : "扫描 Mac 配对二维码"}
            </Button>

            <div className="flex items-center gap-1.5 rounded-lg bg-muted/35 px-3 py-2 text-[11px] text-muted-foreground">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
              <span>纯局域网直连 · 60 秒一次性配对码 · AES-256-GCM 加密签发令牌</span>
            </div>
          </CardContent>
        </Card>
      )}

      {/* 安全锁屏与防窥保护（M3） */}
      <Card>
        <CardHeader className="pb-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Fingerprint className="h-4 w-4 text-primary" />
              <CardTitle className="text-sm">应用锁与后台防窥保护</CardTitle>
            </div>
            <Badge
              variant={settings.app_lock_enabled ? "success" : "secondary"}
              className="px-1.5 py-0 text-[10px]"
            >
              {settings.app_lock_enabled ? "已开启锁屏" : "未锁定"}
            </Badge>
          </div>
          <CardDescription className="text-xs leading-relaxed">
            使用指纹、面容或系统锁屏密码保护「验证码」与「日历」敏感数据，并防止切至后台多任务视图时泄露明文 2FA 动态码。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2.5">
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 px-3 py-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <Fingerprint className="h-3.5 w-3.5 text-primary" />
                <span>应用锁（生物识别 / 锁屏验证）</span>
              </div>
              <div className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                {biometricCap && !biometricCap.available
                  ? "未检测到系统生物识别或锁屏密码，请先在系统设置开启"
                  : "冷启动或从后台返回时验证身份，保护 2FA 与日历"}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              disabled={togglingLock}
              aria-checked={settings.app_lock_enabled}
              aria-label="切换生物识别应用锁"
              onClick={() => void handleToggleAppLock()}
              className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
                settings.app_lock_enabled
                  ? "bg-primary"
                  : "bg-muted-foreground/30"
              }`}
            >
              <span
                className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-xs transition-transform ${
                  settings.app_lock_enabled
                    ? "translate-x-4.5"
                    : "translate-x-0.5"
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 px-3 py-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <EyeOff className="h-3.5 w-3.5 text-muted-foreground" />
                <span>后台防窥与防截屏（FLAG_SECURE）</span>
              </div>
              <div className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                禁止系统截屏/录屏，并在切换至后台多任务卡片时遮罩敏感页面
              </div>
            </div>
            <button
              type="button"
              role="switch"
              disabled={togglingPrivacy}
              aria-checked={settings.privacy_shield_enabled}
              aria-label="切换后台防窥与防截屏保护"
              onClick={() => void handleTogglePrivacyShield()}
              className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
                settings.privacy_shield_enabled
                  ? "bg-primary"
                  : "bg-muted-foreground/30"
              }`}
            >
              <span
                className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-xs transition-transform ${
                  settings.privacy_shield_enabled
                    ? "translate-x-4.5"
                    : "translate-x-0.5"
                }`}
              />
            </button>
          </div>
        </CardContent>
      </Card>

      {/* 网络代理设置（用于 Gmail IMAP 与 Google Calendar .ics） */}
      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-muted-foreground" />
              <CardTitle className="text-xs font-medium text-foreground">
                Gmail / 日历网络代理设置
              </CardTitle>
              <Badge
                variant={proxyConfig.enabled ? "success" : "secondary"}
                className="px-1.5 py-0 text-[10px]"
              >
                {proxyConfig.enabled ? "代理已启用" : "直连"}
              </Badge>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => setShowProxyCard((v) => !v)}
            >
              {showProxyCard ? "收起" : "配置"}
            </Button>
          </div>
        </CardHeader>
        {showProxyCard && (
          <CardContent className="space-y-2.5 pt-1">
            <div className="text-[11px] leading-relaxed text-muted-foreground">
              移动网络或海外 Wi-Fi 默认直连；若局域网内需复用代理访问 Gmail IMAP 与 Google Calendar，可填写 HTTP / SOCKS5 代理地址（不影响局域网 Mac 直连）。
            </div>
            <input
              type="text"
              value={proxyUrlDraft}
              onChange={(e) => setProxyUrlDraft(e.target.value)}
              placeholder="例如 http://192.168.1.10:7897 或 socks5://192.168.1.10:1080"
              className="h-9 w-full rounded-md border border-input bg-background px-3 font-mono text-xs outline-none focus:border-primary"
            />
            <div className="grid grid-cols-3 gap-2">
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-xs"
                disabled={proxyTesting || !proxyUrlDraft.trim()}
                onClick={() => void handleTestProxy()}
              >
                {proxyTesting ? <Spinner className="h-3 w-3" /> : null}
                测速
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-xs"
                disabled={proxySaving}
                onClick={() => void handleSaveProxy(false)}
              >
                切换直连
              </Button>
              <Button
                size="sm"
                className="h-8 text-xs"
                disabled={proxySaving || !proxyUrlDraft.trim()}
                onClick={() => void handleSaveProxy(true)}
              >
                启用代理
              </Button>
            </div>
          </CardContent>
        )}
      </Card>

      {/* 手动粘贴配对串兜底入口 */}
      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="text-xs font-medium text-muted-foreground">
              手动粘贴配对串（调试 / 无相机兜底）
            </CardTitle>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => setShowManual((v) => !v)}
            >
              {showManual ? "收起" : "展开"}
            </Button>
          </div>
        </CardHeader>
        {showManual && (
          <CardContent className="space-y-2.5 pt-1">
            {pairedMac && (
              <input
                type="text"
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="本机设备名（如 Android 手机）"
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-xs outline-none focus:border-primary"
              />
            )}
            <textarea
              rows={3}
              value={manualUri}
              onChange={(e) => setManualUri(e.target.value)}
              placeholder="粘贴 Mac 端复制的 openbox://pair?v=1&h=... 配对串"
              className="w-full rounded-md border border-input bg-background p-2.5 font-mono text-[11px] outline-none focus:border-primary"
            />
            <Button
              size="sm"
              variant="secondary"
              className="h-9 w-full text-xs"
              disabled={pairing || !manualUri.trim()}
              onClick={() => void performPair(manualUri)}
            >
              {pairing ? <Spinner className="h-3.5 w-3.5" /> : null}
              使用配对串连接 Mac
            </Button>
          </CardContent>
        )}
      </Card>
    </div>
  );
}
