import { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Laptop,
  Link2Off,
  QrCode,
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
import type { MobileMacStatus, PairedMacView } from "@/types";

interface MobileDeviceTabProps {
  pairedMac: PairedMacView | null;
  macStatus: MobileMacStatus | null;
  checkingStatus: boolean;
  onPaired: (mac: PairedMacView) => void;
  onUnpaired: () => void;
  onRefreshStatus: () => void;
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
  onPaired,
  onUnpaired,
  onRefreshStatus,
}: MobileDeviceTabProps) {
  const [deviceName, setDeviceName] = useState("Android 手机");
  const [manualUri, setManualUri] = useState("");
  const [showManual, setShowManual] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [unpairing, setUnpairing] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "destructive" | "info";
    text: string;
  } | null>(null);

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
      setFeedback({
        type: "success",
        text: `已与「${mac.mac_name}」建立长期配对信任`,
      });
      onPaired(mac);
    } catch (e) {
      setFeedback({ type: "destructive", text: String(e) });
    } finally {
      setPairing(false);
    }
  };

  const handleScanQr = async () => {
    setScanning(true);
    setFeedback(null);
    try {
      const scanner = await import("@tauri-apps/plugin-barcode-scanner");
      let perm = await scanner.checkPermissions();
      if (perm !== "granted") {
        perm = await scanner.requestPermissions();
      }
      if (perm !== "granted") {
        setFeedback({
          type: "destructive",
          text: "未授予相机权限，请在系统设置中允许相机访问，或展开下方手动粘贴配对串",
        });
        setShowManual(true);
        return;
      }

      const result = await scanner.scan({
        windowed: false,
        formats: [scanner.Format.QRCode],
      });
      if (result?.content) {
        await performPair(result.content);
      }
    } catch (e) {
      const msg = String(e);
      if (msg.toLowerCase().includes("cancel")) {
        setFeedback({ type: "info", text: "已取消扫码" });
      } else {
        setFeedback({
          type: "destructive",
          text: `扫码不可用（${msg}），可使用下方手动输入配对串完成配对`,
        });
        setShowManual(true);
      }
    } finally {
      setScanning(false);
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

            {macStatus && !macStatus.reachable && !macStatus.revoked && macStatus.error && (
              <div className="rounded-lg border border-border bg-muted/35 px-3 py-2 text-[11px] text-muted-foreground">
                无法访问 Mac 局域网服务，请确认手机与 Mac 处于同一 Wi-Fi 且 Mac 端「局域网服务」已启动。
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
                <div className="text-muted-foreground">上传权限</div>
                <div className="mt-0.5 font-medium text-foreground">
                  {macStatus?.reachable
                    ? macStatus.allow_upload
                      ? "允许上传"
                      : "只读浏览"
                    : "待连接确认"}
                </div>
              </div>
              <div>
                <div className="text-muted-foreground">配对时间</div>
                <div className="mt-0.5 font-medium text-foreground">
                  {formatTime(pairedMac.paired_at)}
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
                disabled={checkingStatus}
                onClick={onRefreshStatus}
              >
                {checkingStatus ? (
                  <Spinner className="h-3.5 w-3.5" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                检测连接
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
      ) : (
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <QrCode className="h-4 w-4 text-primary" />
              <CardTitle className="text-sm">扫码配对你的 Mac</CardTitle>
            </div>
            <CardDescription className="text-xs leading-relaxed">
              在 Mac 版 OpenBox 打开「局域网服务」→ 启动服务器 → 二维码区切换至「配对安卓端」，使用本机扫码建立长期加密信任。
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
              {scanning ? "正在打开相机扫码..." : pairing ? "正在加密配对..." : "扫描 Mac 配对二维码"}
            </Button>

            <div className="flex items-center gap-1.5 rounded-lg bg-muted/35 px-3 py-2 text-[11px] text-muted-foreground">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
              <span>纯局域网直连 · 60 秒一次性配对码 · AES-256-GCM 加密签发令牌</span>
            </div>
          </CardContent>
        </Card>
      )}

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
