import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  FolderOpen,
  Globe,
  Info,
  KeyRound,
  MessageSquareText,
  Play,
  QrCode,
  RefreshCw,
  Send,
  Server,
  ShieldCheck,
  ShieldOff,
  Smartphone,
  Square,
  Trash2,
  Upload,
  X,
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
import { generateQrMatrix, qrToSvgPath } from "@/lib/qrcode";
import { cn } from "@/lib/utils";
import type {
  AccountSyncSessionInfo,
  LanServerStatus,
  PairingSessionInfo,
} from "@/types";

interface LanServerPageProps {
  status: LanServerStatus | null;
  onStatusChange: (next: LanServerStatus) => void;
  platform?: "macos" | "windows";
}

const PORT_PRESETS = [8080, 8888, 3000, 9000];

export function LanServerPage({
  status,
  onStatusChange,
  platform = "macos",
}: LanServerPageProps) {
  const [rootDir, setRootDir] = useState(status?.root_dir || "");
  const [portInput, setPortInput] = useState(String(status?.port || 8080));
  const [showHidden, setShowHidden] = useState(status?.show_hidden ?? false);
  const [serveIndex, setServeIndex] = useState(status?.serve_index ?? false);
  const [allowUpload, setAllowUpload] = useState(status?.allow_upload ?? false);

  const [busy, setBusy] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [copiedNoteId, setCopiedNoteId] = useState<number | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [sendingNote, setSendingNote] = useState(false);
  const [selectedQrUrl, setSelectedQrUrl] = useState<string | null>(null);
  const [qrMode, setQrMode] = useState<"browser" | "android">("browser");
  const [pairingSession, setPairingSession] = useState<PairingSessionInfo | null>(
    null
  );
  const [pairingLoading, setPairingLoading] = useState(false);
  const [pairingRemainingSec, setPairingRemainingSec] = useState(0);
  const [copiedPairPayload, setCopiedPairPayload] = useState(false);
  const [syncSession, setSyncSession] = useState<AccountSyncSessionInfo | null>(
    null
  );
  const [syncLoadingDeviceId, setSyncLoadingDeviceId] = useState<string | null>(
    null
  );
  const [syncRemainingSec, setSyncRemainingSec] = useState(0);
  const [copiedSyncPayload, setCopiedSyncPayload] = useState(false);
  const [copiedSyncCode, setCopiedSyncCode] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "success" | "destructive" | "info";
    text: string;
  } | null>(null);

  const hydratedRef = useRef(false);
  const prevPairedCountRef = useRef<number>(status?.paired_devices?.length ?? 0);
  const prevDeviceSyncMapRef = useRef<Record<string, string | null>>({});

  // Sync saved config on initial async hydration, and keep toggle flags synced
  useEffect(() => {
    if (!status) return;
    if (!hydratedRef.current) {
      hydratedRef.current = true;
      setRootDir(status.root_dir || "");
      setPortInput(String(status.port || 8080));
    }
    setShowHidden(status.show_hidden);
    setServeIndex(status.serve_index);
    setAllowUpload(status.allow_upload);
  }, [status]);

  useEffect(() => {
    if (status?.running && status.primary_url) {
      if (!selectedQrUrl || !status.urls.includes(selectedQrUrl)) {
        setSelectedQrUrl(status.primary_url);
      }
    } else if (!status?.running) {
      setSelectedQrUrl(null);
      setPairingSession(null);
      setPairingRemainingSec(0);
      setSyncSession(null);
      setSyncRemainingSec(0);
    }
  }, [status?.running, status?.primary_url, status?.urls, selectedQrUrl]);

  useEffect(() => {
    const devices = status?.paired_devices ?? [];
    if (syncSession) {
      const target = devices.find((d) => d.id === syncSession.device_id);
      const prevSyncedAt = prevDeviceSyncMapRef.current[syncSession.device_id] ?? null;
      if (target && target.last_synced_at && target.last_synced_at !== prevSyncedAt) {
        setFeedback({
          type: "success",
          text: `设备「${target.name}」已完成 Google 账号端到端加密同步`,
        });
        setSyncSession(null);
        setSyncRemainingSec(0);
      }
    }
    const nextMap: Record<string, string | null> = {};
    for (const d of devices) {
      nextMap[d.id] = d.last_synced_at ?? null;
    }
    prevDeviceSyncMapRef.current = nextMap;
  }, [status?.paired_devices, syncSession]);

  useEffect(() => {
    if (!syncSession) {
      setSyncRemainingSec(0);
      return;
    }
    const tick = () => {
      const diff = Math.max(
        0,
        Math.ceil((syncSession.expires_at_ms - Date.now()) / 1000)
      );
      setSyncRemainingSec(diff);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [syncSession]);

  useEffect(() => {
    const nextCount = status?.paired_devices?.length ?? 0;
    if (nextCount > prevPairedCountRef.current && qrMode === "android") {
      const newest = status?.paired_devices?.[0];
      setFeedback({
        type: "success",
        text: newest
          ? `设备「${newest.name}」已配对成功，可在下方「已配对设备」中管理授权`
          : "新设备已配对成功",
      });
      setPairingSession(null);
      setPairingRemainingSec(0);
    }
    prevPairedCountRef.current = nextCount;
  }, [status?.paired_devices, qrMode]);

  useEffect(() => {
    if (!pairingSession) {
      setPairingRemainingSec(0);
      return;
    }
    const tick = () => {
      const diff = Math.max(
        0,
        Math.ceil((pairingSession.expires_at_ms - Date.now()) / 1000)
      );
      setPairingRemainingSec(diff);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [pairingSession]);

  const parsedPort = Number.parseInt(portInput, 10);
  const portValid =
    Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535;

  const isRunning = Boolean(status?.running);
  const needsRestart =
    isRunning &&
    (rootDir.trim() !== (status?.root_dir || "") ||
      (portValid && parsedPort !== status?.port));

  const activeQrUrl = selectedQrUrl || status?.primary_url || null;
  const activeQrText =
    qrMode === "android"
      ? pairingSession?.qr_payload || null
      : activeQrUrl;

  const qrData = useMemo(() => {
    if (!activeQrText) return null;
    const matrix = generateQrMatrix(activeQrText);
    if (!matrix) return null;
    return {
      size: matrix.size,
      path: qrToSvgPath(matrix),
    };
  }, [activeQrText]);

  const syncQrData = useMemo(() => {
    if (!syncSession?.qr_payload) return null;
    const matrix = generateQrMatrix(syncSession.qr_payload);
    if (!matrix) return null;
    return {
      size: matrix.size,
      path: qrToSvgPath(matrix),
    };
  }, [syncSession?.qr_payload]);

  const handleStartAccountSync = async (deviceId: string) => {
    if (!isRunning) {
      setFeedback({
        type: "info",
        text: "请先启动局域网服务器，再向伴侣端发起加密账号同步",
      });
      return;
    }
    setSyncLoadingDeviceId(deviceId);
    setFeedback(null);
    try {
      const session = await api.createAccountSyncSession(
        deviceId,
        activeQrUrl ?? undefined
      );
      setSyncSession(session);
      setCopiedSyncPayload(false);
      setCopiedSyncCode(false);
    } catch (e) {
      setFeedback({
        type: "destructive",
        text: `生成账号同步授权失败: ${String(e)}`,
      });
    } finally {
      setSyncLoadingDeviceId(null);
    }
  };

  const handleCopySyncPayload = async () => {
    if (!syncSession?.qr_payload) return;
    try {
      await navigator.clipboard.writeText(syncSession.qr_payload);
      setCopiedSyncPayload(true);
      window.setTimeout(() => setCopiedSyncPayload(false), 1800);
    } catch {
      setFeedback({
        type: "info",
        text: `请手动复制同步串：${syncSession.qr_payload}`,
      });
    }
  };

  const handleCopySyncCode = async () => {
    if (!syncSession?.sync_code) return;
    try {
      await navigator.clipboard.writeText(syncSession.sync_code);
      setCopiedSyncCode(true);
      window.setTimeout(() => setCopiedSyncCode(false), 1800);
    } catch {
      setFeedback({
        type: "info",
        text: `一次性同步确认码：${syncSession.sync_code}`,
      });
    }
  };

  const handleGeneratePairingSession = async (overrideHostUrl?: string | null) => {
    if (!isRunning) return;
    setPairingLoading(true);
    setFeedback(null);
    try {
      const hostHint = overrideHostUrl ?? activeQrUrl ?? undefined;
      const session = await api.createPairingSession(hostHint);
      setPairingSession(session);
    } catch (e) {
      setFeedback({ type: "destructive", text: `生成配对二维码失败: ${String(e)}` });
    } finally {
      setPairingLoading(false);
    }
  };

  useEffect(() => {
    if (isRunning && qrMode === "android" && !pairingSession && !pairingLoading) {
      void handleGeneratePairingSession();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRunning, qrMode]);

  const handleCopyPairPayload = async () => {
    if (!pairingSession?.qr_payload) return;
    try {
      await navigator.clipboard.writeText(pairingSession.qr_payload);
      setCopiedPairPayload(true);
      window.setTimeout(() => setCopiedPairPayload(false), 1800);
    } catch {
      setFeedback({
        type: "info",
        text: `请手动复制配对串：${pairingSession.qr_payload}`,
      });
    }
  };

  const handleRevokeDevice = async (deviceId: string, deviceName: string) => {
    setRevokingId(deviceId);
    setFeedback(null);
    try {
      const next = await api.revokePairedDevice(deviceId);
      onStatusChange(next);
      setFeedback({
        type: "info",
        text: `已撤销「${deviceName}」的访问授权，该设备的令牌已立即失效`,
      });
    } catch (e) {
      setFeedback({ type: "destructive", text: `撤销授权失败: ${String(e)}` });
    } finally {
      setRevokingId(null);
    }
  };

  const handlePickDir = async () => {
    try {
      const picked = await api.pickDirectoryDialog(rootDir || undefined);
      if (!picked) return;
      setRootDir(picked);
      setFeedback(null);
      if (!isRunning && portValid) {
        const next = await api.updateLanServerConfig({
          rootDir: picked,
          port: parsedPort,
          showHidden,
          serveIndex,
          allowUpload,
        });
        onStatusChange(next);
      }
    } catch (e) {
      setFeedback({ type: "destructive", text: `选择目录失败: ${String(e)}` });
    }
  };

  const handleStartOrRestart = async () => {
    const trimmed = rootDir.trim();
    if (!trimmed) {
      setFeedback({ type: "destructive", text: "请先选择一个本地目录" });
      return;
    }
    if (!portValid) {
      setFeedback({
        type: "destructive",
        text: "端口需为 1024 ~ 65535 之间的整数",
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const next = await api.startLanServer({
        rootDir: trimmed,
        port: parsedPort,
        showHidden,
        serveIndex,
        allowUpload,
      });
      onStatusChange(next);
      setSelectedQrUrl(next.primary_url);
      setFeedback({
        type: "success",
        text: `局域网服务器已启动，同 Wi-Fi 设备可访问 ${next.primary_url || `http://127.0.0.1:${next.port}`}`,
      });
    } catch (e) {
      setFeedback({ type: "destructive", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const next = await api.stopLanServer();
      onStatusChange(next);
      setFeedback({ type: "info", text: "局域网服务器已停止" });
    } catch (e) {
      setFeedback({ type: "destructive", text: `停止失败: ${String(e)}` });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleOption = async (
    key: "showHidden" | "serveIndex" | "allowUpload",
    value: boolean
  ) => {
    const nextShowHidden = key === "showHidden" ? value : showHidden;
    const nextServeIndex = key === "serveIndex" ? value : serveIndex;
    const nextAllowUpload = key === "allowUpload" ? value : allowUpload;

    setShowHidden(nextShowHidden);
    setServeIndex(nextServeIndex);
    setAllowUpload(nextAllowUpload);

    try {
      const next = await api.updateLanServerConfig({
        rootDir: rootDir.trim() || null,
        port: portValid ? parsedPort : status?.port || 8080,
        showHidden: nextShowHidden,
        serveIndex: nextServeIndex,
        allowUpload: nextAllowUpload,
      });
      onStatusChange(next);
    } catch (e) {
      setFeedback({ type: "destructive", text: `保存选项失败: ${String(e)}` });
    }
  };

  const handleCopyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      window.setTimeout(() => {
        setCopiedUrl((prev) => (prev === url ? null : prev));
      }, 1800);
    } catch {
      setFeedback({ type: "info", text: `请手动复制地址：${url}` });
    }
  };

  const handleRefreshStatus = async () => {
    try {
      const next = await api.getLanServerStatus();
      onStatusChange(next);
    } catch (e) {
      setFeedback({ type: "destructive", text: `刷新状态失败: ${String(e)}` });
    }
  };

  const handleClearLogs = async () => {
    try {
      const next = await api.clearLanServerLogs();
      onStatusChange(next);
    } catch (e) {
      setFeedback({ type: "destructive", text: `清空日志失败: ${String(e)}` });
    }
  };

  const handleSendNote = async () => {
    const text = noteDraft.trim();
    if (!text) return;
    setSendingNote(true);
    try {
      const next = await api.addLanNote(text);
      onStatusChange(next);
      setNoteDraft("");
    } catch (e) {
      setFeedback({ type: "destructive", text: `发送文本失败: ${String(e)}` });
    } finally {
      setSendingNote(false);
    }
  };

  const handleCopyNote = async (id: number, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedNoteId(id);
      window.setTimeout(() => {
        setCopiedNoteId((prev) => (prev === id ? null : prev));
      }, 1600);
    } catch {
      setFeedback({ type: "info", text: "复制失败，请手动选中复制" });
    }
  };

  const handleClearNotes = async () => {
    try {
      const next = await api.clearLanNotes();
      onStatusChange(next);
    } catch (e) {
      setFeedback({ type: "destructive", text: `清空快传失败: ${String(e)}` });
    }
  };

  const logs = status?.recent_logs || [];
  const notes = status?.notes || [];
  const pairedDevices = status?.paired_devices || [];

  return (
    <div className="flex h-full flex-col">
      {/* Top Bar */}
      <header data-tauri-drag-region className="page-header justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <h2 className="text-base font-semibold tracking-tight">局域网服务</h2>
          {isRunning ? (
            <Badge variant="success">运行中 · :{status?.port}</Badge>
          ) : (
            <Badge variant="secondary">未启动</Badge>
          )}
        </div>

        <div className="flex items-center gap-2">
          {isRunning && status?.primary_url && (
            <Button
              size="sm"
              variant="outline"
              className="h-8 text-xs"
              onClick={() => api.openExternal(status.primary_url!)}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              浏览器打开
            </Button>
          )}
          {isRunning ? (
            <>
              {needsRestart && (
                <Button
                  size="sm"
                  className="h-8 rounded-full px-3.5 text-xs"
                  disabled={busy || !rootDir.trim() || !portValid}
                  onClick={handleStartOrRestart}
                >
                  {busy ? (
                    <Spinner className="h-3.5 w-3.5" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  应用并重启
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                disabled={busy}
                onClick={handleStop}
              >
                {busy ? (
                  <Spinner className="h-3.5 w-3.5" />
                ) : (
                  <Square className="h-3 w-3 fill-current" />
                )}
                停止服务
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              className="h-8 rounded-full px-4 text-xs"
              disabled={busy || !rootDir.trim() || !portValid}
              onClick={handleStartOrRestart}
            >
              {busy ? (
                <Spinner className="h-3.5 w-3.5" />
              ) : (
                <Play className="h-3.5 w-3.5 fill-current" />
              )}
              启动服务器
            </Button>
          )}
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-5">
        <div className="mx-auto max-w-4xl space-y-4">
          {feedback && (
            <Alert variant={feedback.type}>
              {feedback.type === "success" ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              ) : feedback.type === "destructive" ? (
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              ) : (
                <Info className="mt-0.5 h-4 w-4 shrink-0" />
              )}
              <AlertDescription className="mt-0">{feedback.text}</AlertDescription>
            </Alert>
          )}

          {/* 1. 目录与服务配置 */}
          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <FolderOpen className="h-4 w-4 text-primary" />
                <CardTitle className="text-sm">共享目录与端口配置</CardTitle>
              </div>
              <CardDescription>
                选择一个本地文件夹对外展示，同局域网下的手机、平板或电脑打开浏览器即可直接浏览与下载文件。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* 目录选择 */}
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">
                  展示目录
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={rootDir}
                    onChange={(e) => setRootDir(e.target.value)}
                    placeholder={
                      platform === "windows"
                        ? "点击右侧「选择目录」或输入本地文件夹路径，例如 C:\\Users\\you\\Downloads"
                        : "点击右侧「选择目录」或输入本地文件夹路径，例如 /Users/you/Downloads"
                    }
                    className="h-9 min-w-[240px] flex-1 rounded-md border border-input bg-background px-3 font-mono text-xs outline-none focus:border-primary"
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-9 px-3.5 text-xs"
                    onClick={handlePickDir}
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    选择目录
                  </Button>
                  {rootDir.trim() && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-9 px-3 text-xs"
                      title={platform === "windows" ? "在资源管理器中打开" : "在访达中打开"}
                      onClick={() =>
                        api.openFolderInFinder(rootDir.trim()).catch((e) =>
                          setFeedback({ type: "destructive", text: String(e) })
                        )
                      }
                    >
                      {platform === "windows" ? "资源管理器打开" : "访达打开"}
                    </Button>
                  )}
                </div>
              </div>

              {/* 端口设置 */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
                <div className="flex items-center gap-2.5">
                  <span className="text-xs font-medium text-foreground">
                    监听端口
                  </span>
                  <input
                    type="number"
                    min={1024}
                    max={65535}
                    value={portInput}
                    onChange={(e) => setPortInput(e.target.value)}
                    className={cn(
                      "h-8 w-24 rounded-md border bg-background px-2.5 font-mono text-xs outline-none focus:border-primary",
                      portValid ? "border-input" : "border-destructive"
                    )}
                  />
                  {!portValid && (
                    <span className="text-[11px] text-destructive">
                      需在 1024 ~ 65535 之间
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-muted-foreground">常用：</span>
                  {PORT_PRESETS.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setPortInput(String(p))}
                      className={cn(
                        "rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors cursor-pointer",
                        parsedPort === p
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-card text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </div>

              {/* 功能开关（支持热生效） */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <ToggleOptionCard
                  icon={<Globe className="h-3.5 w-3.5" />}
                  title="渲染 index.html"
                  desc="存在 index.html 时展示静态网页"
                  checked={serveIndex}
                  onToggle={(v) => handleToggleOption("serveIndex", v)}
                />
                <ToggleOptionCard
                  icon={<Upload className="h-3.5 w-3.5" />}
                  title="允许局域网上传"
                  desc="访客可直接上传文件到当前目录"
                  checked={allowUpload}
                  onToggle={(v) => handleToggleOption("allowUpload", v)}
                />
                <ToggleOptionCard
                  icon={<Eye className="h-3.5 w-3.5" />}
                  title="显示隐藏文件"
                  desc="展示以 . 开头的文件和文件夹"
                  checked={showHidden}
                  onToggle={(v) => handleToggleOption("showHidden", v)}
                />
              </div>
            </CardContent>
          </Card>

          {/* 2. 访问地址与扫码 */}
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Server
                    className={cn(
                      "h-4 w-4",
                      isRunning ? "text-emerald-500" : "text-muted-foreground"
                    )}
                  />
                  <CardTitle className="text-sm">局域网访问入口</CardTitle>
                </div>
                {isRunning && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs text-muted-foreground"
                    onClick={handleRefreshStatus}
                  >
                    <RefreshCw className="h-3 w-3" />
                    刷新网卡 IP
                  </Button>
                )}
              </div>
              <CardDescription>
                确保访问设备与本机连接在同一个 Wi-Fi / 局域网下；支持在线预览图片、PDF、音视频（含进度条拖拽）与大文件流式下载。
              </CardDescription>
            </CardHeader>
            <CardContent>
              {isRunning && status ? (
                <div className="flex flex-col gap-4 md:flex-row md:items-start">
                  {/* Left: URL list + metadata */}
                  <div className="min-w-0 flex-1 space-y-2.5">
                    {status.urls.map((url, idx) => {
                      const isLocal = url.includes("127.0.0.1");
                      const isSelected = activeQrUrl === url;
                      return (
                        <div
                          key={url}
                          onClick={() => {
                            setSelectedQrUrl(url);
                            if (qrMode === "android") {
                              void handleGeneratePairingSession(url);
                            }
                          }}
                          className={cn(
                            "flex items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 transition-colors cursor-pointer",
                            isSelected
                              ? "border-emerald-500/60 bg-emerald-500/5"
                              : "border-border bg-muted/20 hover:bg-muted/40"
                          )}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="truncate font-mono text-xs font-semibold text-foreground">
                                {url}
                              </span>
                              <Badge
                                variant={idx === 0 && !isLocal ? "success" : "outline"}
                                className="px-1.5 py-0 text-[10px]"
                              >
                                {isLocal ? "本机" : idx === 0 ? "局域网 · 推荐" : "局域网"}
                              </Badge>
                            </div>
                          </div>
                          <div
                            className="flex shrink-0 items-center gap-1.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 px-2.5 text-xs"
                              onClick={() => handleCopyUrl(url)}
                            >
                              {copiedUrl === url ? (
                                <>
                                  <Check className="h-3 w-3 text-emerald-500" />
                                  已复制
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3 w-3" />
                                  复制
                                </>
                              )}
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              className="h-7 px-2.5 text-xs"
                              onClick={() => api.openExternal(url)}
                            >
                              <ExternalLink className="h-3 w-3" />
                              打开
                            </Button>
                          </div>
                        </div>
                      );
                    })}

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-muted/30 px-3.5 py-2 text-[11px] text-muted-foreground">
                      <span className="truncate">
                        目录：
                        <span className="font-mono text-foreground/85">
                          {status.root_dir}
                        </span>
                      </span>
                      {status.started_at && (
                        <span>启动于 {status.started_at}</span>
                      )}
                      <span className="tabular-nums">
                        累计请求 {status.request_count} 次
                      </span>
                    </div>
                  </div>

                  {/* Right: QR Code (Browser vs Android Companion Pairing) */}
                  <div className="flex w-full shrink-0 flex-col items-center gap-2.5 rounded-xl border border-border bg-muted/20 p-3.5 md:w-56">
                    <div className="grid w-full grid-cols-2 rounded-lg border border-border bg-background/80 p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setQrMode("browser")}
                        className={cn(
                          "rounded-md px-2 py-1 font-medium transition-colors cursor-pointer",
                          qrMode === "browser"
                            ? "bg-primary text-primary-foreground shadow-2xs"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        浏览器扫码
                      </button>
                      <button
                        type="button"
                        onClick={() => setQrMode("android")}
                        className={cn(
                          "rounded-md px-2 py-1 font-medium transition-colors cursor-pointer",
                          qrMode === "android"
                            ? "bg-primary text-primary-foreground shadow-2xs"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        配对安卓端
                      </button>
                    </div>

                    <div className="relative rounded-lg bg-white p-2.5 shadow-2xs">
                      {qrMode === "android" && pairingLoading ? (
                        <div className="flex h-36 w-36 items-center justify-center text-muted-foreground">
                          <Spinner className="h-5 w-5" />
                        </div>
                      ) : qrData ? (
                        <svg
                          viewBox={`-2 -2 ${qrData.size + 4} ${qrData.size + 4}`}
                          className={cn(
                            "h-36 w-36 transition-opacity",
                            qrMode === "android" && pairingRemainingSec === 0 && "opacity-25"
                          )}
                          shapeRendering="crispEdges"
                          aria-label={
                            qrMode === "android"
                              ? "Android Companion Pairing QR Code"
                              : `QR Code for ${activeQrUrl}`
                          }
                        >
                          <rect
                            x={-2}
                            y={-2}
                            width={qrData.size + 4}
                            height={qrData.size + 4}
                            fill="#ffffff"
                          />
                          <path d={qrData.path} fill="#111827" />
                        </svg>
                      ) : (
                        <div className="flex h-36 w-36 items-center justify-center px-3 text-center text-[11px] text-muted-foreground">
                          {qrMode === "android"
                            ? "点击下方按钮生成配对码"
                            : "无法生成二维码"}
                        </div>
                      )}

                      {qrMode === "android" &&
                        pairingSession &&
                        pairingRemainingSec === 0 && (
                          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 rounded-lg bg-background/80 p-2 text-center backdrop-blur-[1px]">
                            <span className="text-[11px] font-medium text-foreground">
                              配对码已过期
                            </span>
                            <Button
                              size="sm"
                              className="h-7 px-2.5 text-[11px]"
                              onClick={() => void handleGeneratePairingSession()}
                            >
                              <RefreshCw className="h-3 w-3" />
                              重新生成
                            </Button>
                          </div>
                        )}
                    </div>

                    {qrMode === "browser" ? (
                      <div className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                        <QrCode className="h-3 w-3" />
                        <span>手机浏览器扫码直接访问</span>
                      </div>
                    ) : (
                      <div className="w-full space-y-1.5 text-center">
                        <div className="flex items-center justify-center gap-1 text-[11px] font-medium text-muted-foreground">
                          <Smartphone className="h-3 w-3 text-primary" />
                          <span>
                            {pairingSession && pairingRemainingSec > 0
                              ? `一次性配对码 · 剩余 ${pairingRemainingSec} 秒`
                              : "OpenBox 安卓伴侣端扫码"}
                          </span>
                        </div>
                        <div className="flex items-center justify-center gap-1.5">
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 flex-1 px-2 text-[11px]"
                            disabled={pairingLoading}
                            onClick={() => void handleGeneratePairingSession()}
                          >
                            <RefreshCw className="h-3 w-3" />
                            刷新
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            className="h-7 flex-1 px-2 text-[11px]"
                            disabled={!pairingSession || pairingRemainingSec === 0}
                            onClick={handleCopyPairPayload}
                          >
                            {copiedPairPayload ? (
                              <>
                                <Check className="h-3 w-3 text-emerald-500" />
                                已复制
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" />
                                复制串
                              </>
                            )}
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-border py-8 text-center text-xs text-muted-foreground">
                  选择上方共享目录并点击右上角「启动服务器」，即可生成局域网访问链接与二维码
                </div>
              )}
            </CardContent>
          </Card>

          {/* 2.5 已配对的伴侣设备 */}
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Smartphone className="h-4 w-4 text-primary" />
                  <CardTitle className="text-sm">已配对设备</CardTitle>
                  <Badge variant="outline" className="tabular-nums">
                    {pairedDevices.length} 台
                  </Badge>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs text-muted-foreground"
                  onClick={handleRefreshStatus}
                >
                  <RefreshCw className="h-3 w-3" />
                  刷新状态
                </Button>
              </div>
              <CardDescription>
                长期设备令牌仅用于局域网文件快传与目录浏览；每次后续同步 Google 2FA / Gmail / 日历凭据均需在此点击「同步账号」显式授权，全程 AES-256-GCM 端到端加密。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {syncSession && (
                <div className="rounded-xl border border-primary/40 bg-primary/5 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-primary" />
                      <span className="text-xs font-semibold text-foreground">
                        账号同步授权 · {syncSession.device_name}
                      </span>
                      <Badge
                        variant={syncRemainingSec > 10 ? "secondary" : "destructive"}
                        className="tabular-nums text-[10px]"
                      >
                        {syncRemainingSec > 0
                          ? `单次有效 · 剩余 ${syncRemainingSec}s`
                          : "已过期"}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-[11px]"
                        disabled={syncLoadingDeviceId === syncSession.device_id}
                        onClick={() => void handleStartAccountSync(syncSession.device_id)}
                      >
                        <RefreshCw className="h-3 w-3" />
                        刷新授权
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 w-7 p-0"
                        aria-label="关闭同步授权"
                        onClick={() => setSyncSession(null)}
                      >
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-[156px_minmax(0,1fr)]">
                    <div className="flex flex-col items-center gap-2 rounded-lg border border-border bg-card p-2.5">
                      <div className="flex h-[132px] w-[132px] items-center justify-center rounded-md bg-white p-2 shadow-2xs">
                        {syncRemainingSec === 0 ? (
                          <div className="text-center text-[11px] text-neutral-500">
                            授权已过期
                          </div>
                        ) : syncQrData ? (
                          <svg
                            viewBox={`0 0 ${syncQrData.size} ${syncQrData.size}`}
                            className="h-full w-full text-neutral-950"
                            shapeRendering="crispEdges"
                            role="img"
                            aria-label="Google 账号一次性同步二维码"
                          >
                            <rect
                              width={syncQrData.size}
                              height={syncQrData.size}
                              fill="#ffffff"
                            />
                            <path d={syncQrData.path} fill="currentColor" />
                          </svg>
                        ) : (
                          <Spinner className="h-4 w-4 text-neutral-500" />
                        )}
                      </div>
                      <Button
                        size="sm"
                        variant="secondary"
                        className="h-7 w-full px-2 text-[11px]"
                        disabled={syncRemainingSec === 0}
                        onClick={handleCopySyncPayload}
                      >
                        {copiedSyncPayload ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-500" />
                            已复制同步串
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            复制同步串
                          </>
                        )}
                      </Button>
                    </div>

                    <div className="flex flex-col justify-between gap-2.5 rounded-lg border border-border bg-card p-3">
                      <div className="space-y-1">
                        <div className="text-[11px] font-medium text-muted-foreground">
                          方式一：使用手机扫描左侧同步码 · 方式二：在手机输入下方 6 位确认码
                        </div>
                        <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/35 px-3 py-2">
                          <span className="font-mono text-xl font-bold tracking-[0.28em] text-foreground tabular-nums">
                            {syncSession.sync_code.slice(0, 3)}{" "}
                            {syncSession.sync_code.slice(3)}
                          </span>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2.5 text-[11px]"
                            disabled={syncRemainingSec === 0}
                            onClick={handleCopySyncCode}
                          >
                            {copiedSyncCode ? (
                              <>
                                <Check className="h-3 w-3 text-emerald-500" />
                                已复制
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" />
                                复制码
                              </>
                            )}
                          </Button>
                        </div>
                      </div>
                      <div className="text-[11px] leading-relaxed text-muted-foreground">
                        将同步 Mac 端全部 Google 账号的 TOTP 2FA 密钥、Gmail IMAP 应用密码与日历 .ics 链接（单向覆盖快照）。局域网链路采用会话密钥 / X25519 + AES-256-GCM 端到端加密，传输中不可见任何明文。
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {pairedDevices.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
                  暂无已配对设备。启动服务器后，在上方二维码区切换至「配对安卓端」并使用 OpenBox 安卓伴侣端扫码即可配对。
                </div>
              ) : (
                <div className="space-y-2">
                  {pairedDevices.map((dev) => (
                    <div
                      key={dev.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 px-3.5 py-2.5"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                          <Smartphone className="h-4 w-4" />
                        </div>
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-xs font-semibold text-foreground">
                              {dev.name}
                            </span>
                            <Badge variant="secondary" className="px-1.5 py-0 text-[10px] uppercase">
                              {dev.platform}
                            </Badge>
                            <Badge
                              variant={dev.online ? "success" : "outline"}
                              className="px-1.5 py-0 text-[10px]"
                            >
                              {dev.online ? "最近活跃" : "离线"}
                            </Badge>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                            <span>最近活跃：{formatIsoTime(dev.last_seen_at)}</span>
                            <span>
                              上次同步：
                              {dev.last_synced_at
                                ? formatIsoTime(dev.last_synced_at)
                                : "尚未同步"}
                            </span>
                            <span>配对于：{formatIsoTime(dev.paired_at)}</span>
                            {dev.last_ip && (
                              <span className="font-mono">{dev.last_ip}</span>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="secondary"
                          className="h-7 px-2.5 text-xs"
                          disabled={!isRunning || syncLoadingDeviceId === dev.id}
                          title={
                            isRunning
                              ? "生成一次性端到端加密同步授权"
                              : "请先启动局域网服务器"
                          }
                          onClick={() => void handleStartAccountSync(dev.id)}
                        >
                          {syncLoadingDeviceId === dev.id ? (
                            <Spinner className="h-3 w-3" />
                          ) : (
                            <KeyRound className="h-3 w-3" />
                          )}
                          同步账号
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 px-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                          disabled={revokingId === dev.id}
                          onClick={() => handleRevokeDevice(dev.id, dev.name)}
                        >
                          {revokingId === dev.id ? (
                            <Spinner className="h-3 w-3" />
                          ) : (
                            <ShieldOff className="h-3 w-3" />
                          )}
                          撤销授权
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* 3. 局域网文字快传 */}
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <MessageSquareText className="h-4 w-4 text-primary" />
                  <CardTitle className="text-sm">局域网文字快传</CardTitle>
                  {notes.length > 0 && (
                    <Badge variant="outline" className="tabular-nums">
                      {notes.length} 条
                    </Badge>
                  )}
                </div>
                {notes.length > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs text-muted-foreground"
                    onClick={handleClearNotes}
                  >
                    <Trash2 className="h-3 w-3" />
                    清空
                  </Button>
                )}
              </div>
              <CardDescription>
                与手机、平板或 Windows 浏览器双向实时互传文本、链接与验证码（纯内存暂存，不写磁盘）。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      handleSendNote();
                    }
                  }}
                  placeholder="输入文字或链接按回车发送，局域网设备打开网页右上角「快传文本」即可一键复制"
                  className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-xs outline-none focus:border-primary"
                />
                <Button
                  size="sm"
                  className="h-9 px-3.5 text-xs"
                  disabled={sendingNote || !noteDraft.trim()}
                  onClick={handleSendNote}
                >
                  {sendingNote ? (
                    <Spinner className="h-3.5 w-3.5" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  发送
                </Button>
              </div>

              {notes.length > 0 ? (
                <div className="max-h-52 space-y-2 overflow-y-auto pr-0.5">
                  {notes.map((n) => (
                    <div
                      key={n.id}
                      className="flex items-start justify-between gap-3 rounded-lg border border-border bg-muted/25 px-3 py-2"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                          <span className="font-medium text-foreground/80">
                            {n.sender}
                          </span>
                          <span className="tabular-nums">{n.time}</span>
                        </div>
                        <div className="whitespace-pre-wrap break-all text-xs text-foreground">
                          {n.text}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 shrink-0 px-2.5 text-xs"
                        onClick={() => handleCopyNote(n.id, n.text)}
                      >
                        {copiedNoteId === n.id ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-500" />
                            已复制
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            复制
                          </>
                        )}
                      </Button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-border py-5 text-center text-xs text-muted-foreground">
                  暂无快传记录，可在上方输入发送，或在手机网页点击「快传文本」发回本机
                </div>
              )}
            </CardContent>
          </Card>

          {/* 4. 实时访问日志 */}
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CardTitle className="text-sm">实时访问日志</CardTitle>
                  {logs.length > 0 && (
                    <Badge variant="outline" className="tabular-nums">
                      最近 {logs.length} 条
                    </Badge>
                  )}
                </div>
                {logs.length > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs text-muted-foreground"
                    onClick={handleClearLogs}
                  >
                    <Trash2 className="h-3 w-3" />
                    清空
                  </Button>
                )}
              </div>
              <CardDescription>
                实时记录局域网设备的目录浏览、文件下载与上传请求。
              </CardDescription>
            </CardHeader>
            <CardContent>
              {logs.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
                  暂无访问记录
                </div>
              ) : (
                <div className="max-h-60 overflow-y-auto rounded-lg border border-border bg-muted/25 divide-y divide-border/60 font-mono text-[11px]">
                  {logs.map((entry) => {
                    const statusColor =
                      entry.status >= 500
                        ? "text-destructive"
                        : entry.status >= 400
                        ? "text-amber-600 dark:text-amber-400"
                        : entry.status >= 300
                        ? "text-blue-600 dark:text-blue-400"
                        : "text-emerald-600 dark:text-emerald-400";
                    return (
                      <div
                        key={entry.id}
                        className="flex items-center gap-2.5 px-3 py-1.5 hover:bg-muted/40"
                      >
                        <span className="shrink-0 text-muted-foreground tabular-nums">
                          {entry.time}
                        </span>
                        <span className="w-28 shrink-0 truncate text-foreground/80">
                          {entry.client_ip}
                        </span>
                        <span className="w-13 shrink-0 font-semibold text-primary">
                          {entry.method}
                        </span>
                        <span className={cn("w-8 shrink-0 font-semibold", statusColor)}>
                          {entry.status}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-foreground">
                          {entry.path}
                        </span>
                        {entry.detail && (
                          <span className="shrink-0 text-muted-foreground">
                            {entry.detail}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

function formatIsoTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function ToggleOptionCard({
  icon,
  title,
  desc,
  checked,
  onToggle,
}: {
  icon: ReactNode;
  title: string;
  desc: string;
  checked: boolean;
  onToggle: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onToggle(!checked)}
      className={cn(
        "flex items-start justify-between gap-2.5 rounded-lg border p-3 text-left transition-colors cursor-pointer",
        checked
          ? "border-primary/50 bg-primary/5"
          : "border-border bg-muted/20 hover:bg-muted/35"
      )}
    >
      <div className="min-w-0 space-y-0.5">
        <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <span className={checked ? "text-primary" : "text-muted-foreground"}>
            {icon}
          </span>
          <span>{title}</span>
        </div>
        <div className="text-[11px] leading-snug text-muted-foreground">
          {desc}
        </div>
      </div>
      <span
        className={cn(
          "mt-0.5 inline-flex h-4.5 w-8 shrink-0 items-center rounded-full p-0.5 transition-colors",
          checked ? "bg-primary" : "bg-muted-foreground/30"
        )}
      >
        <span
          className={cn(
            "h-3.5 w-3.5 rounded-full bg-white shadow-2xs transition-transform",
            checked ? "translate-x-3.5" : "translate-x-0"
          )}
        />
      </span>
    </button>
  );
}
