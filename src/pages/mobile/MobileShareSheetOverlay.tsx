import { useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  AlertCircle,
  CheckCircle2,
  File as FileIcon,
  Image as ImageIcon,
  MessageSquareText,
  RefreshCw,
  Send,
  Share2,
  ShieldAlert,
  Upload,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { api } from "@/api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import type {
  MobileIncomingShare,
  MobileMacStatus,
  MobileTransferProgressEvent,
  PairedMacView,
} from "@/types";

interface MobileShareSheetOverlayProps {
  share: MobileIncomingShare;
  pairedMac: PairedMacView | null;
  macStatus: MobileMacStatus | null;
  reconnecting: boolean;
  onRetryReconnect: () => Promise<void>;
  onDismiss: () => Promise<void>;
  onDelivered: (targetSubView?: "files" | "notes") => void;
  onAuthRevoked: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let val = bytes / 1024;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(1)} ${units[i]}`;
}

function buildInitialNoteText(share: MobileIncomingShare): string {
  const body = (share.text ?? "").trim();
  const subject = (share.subject ?? "").trim();
  if (!body) return "";
  if (subject && !body.includes(subject)) {
    return `${subject}\n${body}`;
  }
  return body;
}

export function MobileShareSheetOverlay({
  share,
  pairedMac,
  macStatus,
  reconnecting,
  onRetryReconnect,
  onDismiss,
  onDelivered,
  onAuthRevoked,
}: MobileShareSheetOverlayProps) {
  const [noteText, setNoteText] = useState(() => buildInitialNoteText(share));
  const [delivering, setDelivering] = useState(false);
  const [currentFileIdx, setCurrentFileIdx] = useState(0);
  const [activeProgress, setActiveProgress] =
    useState<MobileTransferProgressEvent | null>(null);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    setNoteText(buildInitialNoteText(share));
    setDoneMessage(null);
    setErrorMessage(null);
    setCurrentFileIdx(0);
    setActiveProgress(null);
  }, [share]);

  useEffect(() => {
    const unlisten = listen<MobileTransferProgressEvent>(
      "mobile-transfer-progress",
      (event) => {
        if (event.payload.direction === "upload") {
          setActiveProgress(event.payload);
        }
      }
    );
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  const hasFiles = share.files.length > 0;
  const hasText = noteText.trim().length > 0;
  const totalBytes = useMemo(
    () => share.files.reduce((sum, f) => sum + (f.size || 0), 0),
    [share.files]
  );

  const isConnected = Boolean(
    pairedMac && macStatus?.reachable && !macStatus?.revoked
  );
  const canUploadFiles = Boolean(isConnected && macStatus?.allow_upload);

  const handleDeliver = async (mode: "all" | "files" | "text") => {
    if (!isConnected) return;
    setDelivering(true);
    setErrorMessage(null);
    setDoneMessage(null);

    const doFiles = (mode === "all" || mode === "files") && hasFiles;
    const doText = (mode === "all" || mode === "text") && hasText;

    try {
      if (doFiles) {
        await api.mobileSetKeepScreenOn(true).catch(() => {});
      }

      let uploadedCount = 0;
      if (doFiles) {
        if (!macStatus?.allow_upload) {
          throw new Error(
            "Mac 端当前未开启「允许局域网上传」，请先在 Mac 版 OpenBox「局域网服务」中开启上传权限"
          );
        }
        for (let i = 0; i < share.files.length; i++) {
          const item = share.files[i];
          setCurrentFileIdx(i + 1);
          setActiveProgress({
            id: `share-${i}`,
            direction: "upload",
            filename: item.name,
            transferred: 0,
            total: item.size || null,
            done: false,
          });
          await api.mobileUploadFile({
            dir: "/",
            filename: item.name,
            filePath: item.path,
          });
          uploadedCount += 1;
        }
      }

      let sentText = false;
      if (doText) {
        await api.mobileSendNote(noteText.trim());
        sentText = true;
      }

      const parts: string[] = [];
      if (uploadedCount > 0) {
        parts.push(`已上传 ${uploadedCount} 个文件至 Mac 共享目录`);
      }
      if (sentText) {
        parts.push("已写入 Mac 双向文字快传");
      }
      setDoneMessage(parts.join("，") || "投递完成");
      await api.mobileClearPendingShare().catch(() => {});
    } catch (e) {
      const raw = String(e);
      if (raw.includes("UNAUTHORIZED:")) {
        onAuthRevoked();
        setErrorMessage(
          raw.replace(/^.*UNAUTHORIZED:/, "") ||
            "设备授权已被 Mac 撤销，请重新扫码配对"
        );
      } else {
        setErrorMessage(raw);
      }
    } finally {
      if (doFiles) {
        await api.mobileSetKeepScreenOn(false).catch(() => {});
      }
      setDelivering(false);
    }
  };

  const progressPercent = useMemo(() => {
    if (!activeProgress || !activeProgress.total || activeProgress.total <= 0) {
      return 0;
    }
    return Math.min(
      100,
      Math.round((activeProgress.transferred / activeProgress.total) * 100)
    );
  }, [activeProgress]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="分享直传 Mac"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-3 backdrop-blur-xs sm:items-center"
    >
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">
        {/* 顶部标题栏 */}
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/12 text-primary">
              <Share2 className="h-4 w-4" />
            </div>
            <div>
              <div className="text-sm font-semibold">直传至 Mac</div>
              <div className="text-[11px] text-muted-foreground">
                来自系统分享菜单 · 纯局域网直传
              </div>
            </div>
          </div>
          <Button
            size="sm"
            variant="ghost"
            className="h-8 w-8 p-0"
            disabled={delivering}
            onClick={() => void onDismiss()}
            aria-label="关闭分享界面"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="max-h-[75vh] space-y-3 overflow-y-auto p-4">
          {/* 当前 Mac 连接状态 */}
          <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-3 py-2.5">
            <div className="min-w-0">
              <div className="truncate text-xs font-medium">
                {pairedMac
                  ? macStatus?.mac_name || pairedMac.mac_name
                  : "尚未配对 Mac"}
              </div>
              <div className="truncate font-mono text-[10px] text-muted-foreground">
                {pairedMac
                  ? `${pairedMac.host}:${pairedMac.port}${
                      macStatus?.root_name ? ` · ${macStatus.root_name}` : ""
                    }`
                  : "请先在「设备」页扫码配对 Mac"}
              </div>
            </div>
            {reconnecting ? (
              <Badge variant="secondary" className="shrink-0 gap-1 text-[10px]">
                <Spinner className="h-2.5 w-2.5" />
                发现中
              </Badge>
            ) : macStatus?.revoked ? (
              <Badge variant="destructive" className="shrink-0 gap-1 text-[10px]">
                <ShieldAlert className="h-3 w-3" />
                已撤销
              </Badge>
            ) : isConnected ? (
              <Badge variant="success" className="shrink-0 gap-1 text-[10px]">
                <Wifi className="h-3 w-3" />
                已连接
              </Badge>
            ) : (
              <Badge variant="outline" className="shrink-0 gap-1 text-[10px]">
                <WifiOff className="h-3 w-3" />
                未连接
              </Badge>
            )}
          </div>

          {!isConnected && !doneMessage && (
            <Alert variant={macStatus?.revoked ? "destructive" : "info"}>
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <AlertDescription className="mt-0 text-xs leading-relaxed">
                {macStatus?.revoked
                  ? "当前设备授权已被 Mac 撤销，请先在「设备」页重新扫码配对。"
                  : !pairedMac
                  ? "当前尚未配对任何 Mac。请先完成一次扫码配对，之后即可通过系统分享一键直传。"
                  : "当前未连接到同局域网 Mac。请确认手机与 Mac 处于同一 Wi-Fi 且 Mac 端「局域网服务」已启动。"}
              </AlertDescription>
            </Alert>
          )}

          {errorMessage && (
            <Alert variant="destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <AlertDescription className="mt-0 text-xs">
                {errorMessage}
              </AlertDescription>
            </Alert>
          )}

          {doneMessage && (
            <Alert variant="success">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <AlertDescription className="mt-0 text-xs">
                {doneMessage}
              </AlertDescription>
            </Alert>
          )}

          {/* 分享文件预览列表 */}
          {hasFiles && (
            <div className="space-y-2 rounded-xl border border-border bg-background/70 p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium">
                  待上传文件（{share.files.length} 个）
                </span>
                <span className="font-mono text-[11px] text-muted-foreground">
                  共 {formatBytes(totalBytes)}
                </span>
              </div>
              <div className="max-h-36 space-y-1.5 overflow-y-auto pr-0.5">
                {share.files.map((file, idx) => (
                  <div
                    key={`${file.path}-${idx}`}
                    className="flex items-center gap-2 rounded-lg border border-border/70 bg-muted/25 px-2.5 py-1.5"
                  >
                    {file.mime.startsWith("image/") ? (
                      <ImageIcon className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                    ) : (
                      <FileIcon className="h-3.5 w-3.5 shrink-0 text-blue-500" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium">
                        {file.name}
                      </div>
                      <div className="text-[10px] text-muted-foreground">
                        {formatBytes(file.size)} · {file.mime}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              {isConnected && !macStatus?.allow_upload && (
                <div className="text-[11px] text-amber-600 dark:text-amber-400">
                  Mac 端未开启「允许上传」，请在 Mac「局域网服务」页面开启后重试。
                </div>
              )}
            </div>
          )}

          {/* 分享纯文本 / 链接预览 */}
          {share.text && (
            <div className="space-y-1.5 rounded-xl border border-border bg-background/70 p-3">
              <div className="flex items-center gap-1.5 text-xs font-medium">
                <MessageSquareText className="h-3.5 w-3.5 text-primary" />
                <span>待写入 Mac 双向文字快传</span>
              </div>
              <textarea
                rows={3}
                value={noteText}
                disabled={delivering || Boolean(doneMessage)}
                onChange={(e) => setNoteText(e.target.value)}
                className="w-full rounded-lg border border-input bg-background p-2 text-xs leading-relaxed outline-none focus:border-primary"
              />
            </div>
          )}

          {/* 实时上传进度条（前台传输保持屏幕常亮） */}
          {delivering && activeProgress && (
            <div className="space-y-1.5 rounded-xl border border-primary/30 bg-primary/5 p-3">
              <div className="flex items-center justify-between text-[11px]">
                <span className="truncate font-medium">
                  正在上传 ({currentFileIdx}/{share.files.length})：
                  {activeProgress.filename}
                </span>
                <span className="shrink-0 font-mono text-primary">
                  {progressPercent}%
                </span>
              </div>
              <Progress value={progressPercent} className="h-2" />
              <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                <span>
                  {formatBytes(activeProgress.transferred)}
                  {activeProgress.total
                    ? ` / ${formatBytes(activeProgress.total)}`
                    : ""}
                </span>
                <span>传输中保持屏幕常亮</span>
              </div>
            </div>
          )}
        </div>

        {/* 底部操作区 */}
        <div className="flex flex-col gap-2 border-t border-border bg-muted/20 px-4 py-3">
          {doneMessage ? (
            <div className="grid grid-cols-2 gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-9 text-xs"
                onClick={() => void onDismiss()}
              >
                关闭
              </Button>
              <Button
                size="sm"
                className="h-9 text-xs"
                onClick={() => onDelivered(hasFiles ? "files" : "notes")}
              >
                前往快传查看
              </Button>
            </div>
          ) : isConnected ? (
            <>
              {hasFiles && hasText ? (
                <div className="space-y-2">
                  <Button
                    className="h-10 w-full text-xs font-medium"
                    disabled={delivering || !canUploadFiles}
                    onClick={() => void handleDeliver("all")}
                  >
                    {delivering ? (
                      <Spinner className="h-4 w-4" />
                    ) : (
                      <Upload className="h-4 w-4" />
                    )}
                    {delivering
                      ? "正在投递至 Mac..."
                      : `一键上传 ${share.files.length} 个文件并发送文字`}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 w-full text-xs"
                    disabled={delivering}
                    onClick={() => void handleDeliver("text")}
                  >
                    <Send className="h-3.5 w-3.5" />
                    仅发送文字至 Mac 快传
                  </Button>
                </div>
              ) : hasFiles ? (
                <Button
                  className="h-10 w-full text-xs font-medium"
                  disabled={delivering || !canUploadFiles}
                  onClick={() => void handleDeliver("files")}
                >
                  {delivering ? (
                    <Spinner className="h-4 w-4" />
                  ) : (
                    <Upload className="h-4 w-4" />
                  )}
                  {delivering
                    ? "正在上传至 Mac..."
                    : `一键上传至 Mac（${share.files.length} 个文件）`}
                </Button>
              ) : (
                <Button
                  className="h-10 w-full text-xs font-medium"
                  disabled={delivering || !hasText}
                  onClick={() => void handleDeliver("text")}
                >
                  {delivering ? (
                    <Spinner className="h-4 w-4" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                  {delivering ? "正在发送..." : "发送至 Mac 双向文字快传"}
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                className="h-8 w-full text-xs text-muted-foreground"
                disabled={delivering}
                onClick={() => void onDismiss()}
              >
                取消
              </Button>
            </>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-9 text-xs"
                onClick={() => void onDismiss()}
              >
                取消
              </Button>
              <Button
                size="sm"
                className="h-9 text-xs"
                disabled={reconnecting || !pairedMac || macStatus?.revoked}
                onClick={() => void onRetryReconnect()}
              >
                {reconnecting ? (
                  <Spinner className="h-3.5 w-3.5" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                重试同网段发现
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
