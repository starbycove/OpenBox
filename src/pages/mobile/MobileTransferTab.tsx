import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import { listen } from "@tauri-apps/api/event";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  Download,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileText,
  FileVideo,
  Folder,
  Grid2x2,
  Image as ImageIcon,
  List,
  MessageSquareText,
  RefreshCw,
  Send,
  ShieldAlert,
  Smartphone,
  Upload,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { api } from "@/api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type {
  LanApiFileEntry,
  LanNoteItem,
  MobileFilePreview,
  MobileMacStatus,
  MobileTransferProgressEvent,
  PairedMacView,
} from "@/types";

interface MobileTransferTabProps {
  pairedMac: PairedMacView | null;
  macStatus: MobileMacStatus | null;
  reconnecting: boolean;
  autoDiscoveryEnabled: boolean;
  refreshSignal: number;
  initialSubView?: "files" | "notes";
  onGoToDeviceTab: () => void;
  onTriggerReconnect: () => void;
  onAuthRevoked: () => void;
}

type SubView = "files" | "notes";

function readFileAsBase64(file: globalThis.File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const idx = result.indexOf(",");
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error("读取本地文件失败"));
    reader.readAsDataURL(file);
  });
}

function fileIcon(entry: LanApiFileEntry) {
  if (entry.is_dir) return <Folder className="h-4 w-4 text-amber-500" />;
  switch (entry.kind) {
    case "img":
      return <ImageIcon className="h-4 w-4 text-emerald-500" />;
    case "vid":
      return <FileVideo className="h-4 w-4 text-purple-500" />;
    case "aud":
      return <FileAudio className="h-4 w-4 text-pink-500" />;
    case "doc":
      return <FileText className="h-4 w-4 text-blue-500" />;
    case "arc":
      return <FileArchive className="h-4 w-4 text-orange-500" />;
    case "code":
      return <FileCode className="h-4 w-4 text-cyan-500" />;
    default:
      return <File className="h-4 w-4 text-muted-foreground" />;
  }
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

export function MobileTransferTab({
  pairedMac,
  macStatus,
  reconnecting,
  autoDiscoveryEnabled,
  refreshSignal,
  initialSubView,
  onGoToDeviceTab,
  onTriggerReconnect,
  onAuthRevoked,
}: MobileTransferTabProps) {
  const [subView, setSubView] = useState<SubView>(initialSubView ?? "files");
  const [viewMode, setViewMode] = useState<"list" | "grid">("list");

  // File browser state
  const [currentPath, setCurrentPath] = useState("/");
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [allowUpload, setAllowUpload] = useState(macStatus?.allow_upload ?? false);
  const [entries, setEntries] = useState<LanApiFileEntry[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});

  // Preview & download modal state
  const [selectedEntry, setSelectedEntry] = useState<LanApiFileEntry | null>(null);
  const [preview, setPreview] = useState<MobileFilePreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [transferProgress, setTransferProgress] =
    useState<MobileTransferProgressEvent | null>(null);

  // Bidirectional notes state
  const [notes, setNotes] = useState<LanNoteItem[]>([]);
  const [loadingNotes, setLoadingNotes] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [sendingNote, setSendingNote] = useState(false);
  const [copiedNoteId, setCopiedNoteId] = useState<number | null>(null);

  const [notice, setNotice] = useState<{
    type: "success" | "destructive" | "info";
    text: string;
  } | null>(null);

  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const thumbsRequestedRef = useRef<Set<string>>(new Set());

  const handleApiError = useCallback(
    (err: unknown, prefix: string) => {
      const raw = String(err);
      if (raw.includes("UNAUTHORIZED:")) {
        onAuthRevoked();
        setNotice({
          type: "destructive",
          text: raw.replace(/^.*UNAUTHORIZED:/, "") || "设备授权已被撤销，请重新扫码配对",
        });
      } else {
        setNotice({ type: "destructive", text: `${prefix}: ${raw}` });
      }
    },
    [onAuthRevoked]
  );

  const loadDirectory = useCallback(
    async (targetPath: string) => {
      if (!pairedMac) return;
      setLoadingFiles(true);
      setNotice(null);
      try {
        const res = await api.mobileListFiles(targetPath);
        setCurrentPath(res.path);
        setParentPath(res.parent_path);
        setAllowUpload(res.allow_upload);
        setEntries(res.entries);
      } catch (e) {
        handleApiError(e, "加载共享目录失败");
      } finally {
        setLoadingFiles(false);
      }
    },
    [pairedMac, handleApiError]
  );

  const loadNotes = useCallback(async () => {
    if (!pairedMac) return;
    setLoadingNotes(true);
    try {
      const list = await api.mobileGetNotes();
      setNotes(list);
    } catch (e) {
      handleApiError(e, "刷新快传文本失败");
    } finally {
      setLoadingNotes(false);
    }
  }, [pairedMac, handleApiError]);

  useEffect(() => {
    if (initialSubView) {
      setSubView(initialSubView);
    }
  }, [initialSubView]);

  useEffect(() => {
    if (!pairedMac) {
      setEntries([]);
      setNotes([]);
      return;
    }
    void loadDirectory("/");
    void loadNotes();
  }, [pairedMac, pairedMac?.host, pairedMac?.port, refreshSignal, loadDirectory, loadNotes]);

  // Listen to streaming download progress from Rust
  useEffect(() => {
    const unlisten = listen<MobileTransferProgressEvent>(
      "mobile-transfer-progress",
      (event) => {
        setTransferProgress(event.payload);
        if (event.payload.done) {
          window.setTimeout(() => setTransferProgress(null), 1600);
        }
      }
    );
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // Lazy-load image thumbnails in grid view (capped to images <= 6 MB for responsiveness)
  useEffect(() => {
    if (viewMode !== "grid" || !pairedMac) return;
    const candidates = entries
      .filter(
        (e) =>
          e.preview === "image" &&
          e.size <= 6 * 1024 * 1024 &&
          !thumbsRequestedRef.current.has(e.path)
      )
      .slice(0, 12);

    for (const item of candidates) {
      thumbsRequestedRef.current.add(item.path);
      void api
        .mobileFetchFilePreview(item.path, 6 * 1024 * 1024)
        .then((res) => {
          if (res.data_url) {
            setThumbs((prev) => ({ ...prev, [item.path]: res.data_url! }));
          }
        })
        .catch(() => {});
    }
  }, [viewMode, entries, pairedMac]);

  const handleOpenEntry = async (entry: LanApiFileEntry) => {
    if (entry.is_dir) {
      await loadDirectory(entry.path);
      return;
    }
    setSelectedEntry(entry);
    setPreview(null);
    setPreviewError(null);
    if (!entry.preview) return;
    setPreviewLoading(true);
    try {
      const res = await api.mobileFetchFilePreview(entry.path);
      setPreview(res);
    } catch (e) {
      const raw = String(e);
      if (raw.includes("UNAUTHORIZED:")) {
        onAuthRevoked();
      }
      setPreviewError(raw.replace(/^.*UNAUTHORIZED:/, ""));
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleDownloadSelected = async () => {
    if (!selectedEntry) return;
    setDownloading(true);
    setNotice(null);
    try {
      const res = await api.mobileDownloadFile(
        selectedEntry.path,
        selectedEntry.name
      );
      setNotice({
        type: "success",
        text: `已保存「${res.filename}」（${formatBytes(res.size)}）至 ${res.saved_path}`,
      });
    } catch (e) {
      handleApiError(e, "下载文件失败");
    } finally {
      setDownloading(false);
    }
  };

  const handleFilesPicked = async (e: ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    e.target.value = "";

    setUploading(true);
    setNotice(null);
    let uploadedCount = 0;
    try {
      await api.mobileSetKeepScreenOn(true).catch(() => {});
      for (const file of files) {
        const b64 = await readFileAsBase64(file);
        await api.mobileUploadFile({
          dir: currentPath,
          filename: file.name,
          contentBase64: b64,
        });
        uploadedCount += 1;
      }
      setNotice({
        type: "success",
        text:
          uploadedCount === 1
            ? `已上传「${files[0].name}」到 Mac`
            : `已上传 ${uploadedCount} 个文件到 Mac`,
      });
      await loadDirectory(currentPath);
    } catch (err) {
      handleApiError(err, "上传文件失败");
    } finally {
      await api.mobileSetKeepScreenOn(false).catch(() => {});
      setUploading(false);
    }
  };

  const handleSendNote = async () => {
    const text = noteDraft.trim();
    if (!text) return;
    setSendingNote(true);
    setNotice(null);
    try {
      const created = await api.mobileSendNote(text);
      setNotes((prev) => [created, ...prev.filter((n) => n.id !== created.id)]);
      setNoteDraft("");
    } catch (e) {
      handleApiError(e, "发送文字失败");
    } finally {
      setSendingNote(false);
    }
  };

  const handleCopyNote = async (item: LanNoteItem) => {
    try {
      await navigator.clipboard.writeText(item.text);
      setCopiedNoteId(item.id);
      window.setTimeout(() => {
        setCopiedNoteId((prev) => (prev === item.id ? null : prev));
      }, 1600);
    } catch {
      setNotice({ type: "info", text: "复制失败，请长按文本手动复制" });
    }
  };

  const breadcrumbs = useMemo(() => {
    const parts = currentPath.split("/").filter(Boolean);
    const items: Array<{ label: string; path: string }> = [
      { label: macStatus?.root_name || "共享根目录", path: "/" },
    ];
    let acc = "";
    for (const part of parts) {
      acc += `/${part}`;
      items.push({ label: part, path: acc });
    }
    return items;
  }, [currentPath, macStatus?.root_name]);

  if (!pairedMac) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
            <Smartphone className="h-6 w-6" />
          </div>
          <div className="space-y-1">
            <div className="text-sm font-semibold text-foreground">
              尚未配对 Mac
            </div>
            <p className="max-w-xs text-xs text-muted-foreground">
              扫码配对 Mac 版 OpenBox 后，即可在局域网高速浏览目录、互传图片/文件与双向文字快传。
            </p>
          </div>
          <Button size="sm" className="mt-1 h-9 px-4 text-xs" onClick={onGoToDeviceTab}>
            前往「设备」页扫码配对
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-3">
      {/* Hidden native pickers for Android gallery & files */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={handleFilesPicked}
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handleFilesPicked}
      />

      {/* 顶部 Mac 连接状态胶囊（清晰展示自动重连 / 在线 / 离线 / 已撤销） */}
      <div className="flex items-center justify-between gap-2 rounded-full border border-border bg-card/90 px-3 py-1.5 shadow-2xs">
        <div className="flex min-w-0 items-center gap-2">
          {reconnecting ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-[10px] font-medium text-primary">
              <Spinner className="h-2.5 w-2.5" />
              自动重连中
            </span>
          ) : macStatus?.revoked ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-destructive/15 px-2 py-0.5 text-[10px] font-medium text-destructive">
              <ShieldAlert className="h-3 w-3" />
              授权已撤销
            </span>
          ) : macStatus?.reachable ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
              <Wifi className="h-3 w-3" />
              {macStatus.reconnected_via_mdns ? "已自动重连" : "在线"}
            </span>
          ) : (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
              <WifiOff className="h-3 w-3" />
              离线
            </span>
          )}
          <div className="min-w-0 truncate text-[11px] text-muted-foreground">
            <span className="font-medium text-foreground">
              {macStatus?.mac_name || pairedMac.mac_name}
            </span>
            <span className="ml-1.5 font-mono text-[10px]">
              {pairedMac.host}:{pairedMac.port}
            </span>
          </div>
        </div>
        {macStatus?.revoked ? (
          <Button
            size="sm"
            variant="ghost"
            className="h-6 shrink-0 rounded-full px-2 text-[10px] text-destructive"
            onClick={onGoToDeviceTab}
          >
            重新配对
          </Button>
        ) : !macStatus?.reachable && !reconnecting ? (
          <Button
            size="sm"
            variant="secondary"
            className="h-6 shrink-0 rounded-full px-2.5 text-[10px]"
            onClick={onTriggerReconnect}
          >
            <RefreshCw className="h-2.5 w-2.5" />
            {autoDiscoveryEnabled ? "自动重连" : "重试连接"}
          </Button>
        ) : null}
      </div>

      {/* 子视图切换：共享文件 / 双向文字 */}
      <div className="grid grid-cols-2 rounded-xl border border-border bg-card p-1">
        <button
          type="button"
          onClick={() => setSubView("files")}
          className={cn(
            "flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-medium transition-colors cursor-pointer",
            subView === "files"
              ? "bg-primary text-primary-foreground shadow-2xs"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          <Folder className="h-3.5 w-3.5" />
          共享文件
        </button>
        <button
          type="button"
          onClick={() => {
            setSubView("notes");
            void loadNotes();
          }}
          className={cn(
            "flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-medium transition-colors cursor-pointer",
            subView === "notes"
              ? "bg-primary text-primary-foreground shadow-2xs"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          <MessageSquareText className="h-3.5 w-3.5" />
          双向文字
          {notes.length > 0 && (
            <span
              className={cn(
                "rounded-full px-1.5 py-0.2 text-[10px] tabular-nums",
                subView === "notes"
                  ? "bg-primary-foreground/20 text-primary-foreground"
                  : "bg-muted text-muted-foreground"
              )}
            >
              {notes.length}
            </span>
          )}
        </button>
      </div>

      {notice && (
        <Alert variant={notice.type}>
          {notice.type === "success" ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          )}
          <AlertDescription className="mt-0 text-xs">{notice.text}</AlertDescription>
        </Alert>
      )}

      {transferProgress && (
        <div className="rounded-xl border border-border bg-card px-3 py-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-medium">
              正在下载 {transferProgress.filename}
            </span>
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
              {formatBytes(transferProgress.transferred)}
              {transferProgress.total
                ? ` / ${formatBytes(transferProgress.total)}`
                : ""}
            </span>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary transition-all"
              style={{
                width: transferProgress.total
                  ? `${Math.min(
                      100,
                      Math.round(
                        (transferProgress.transferred / transferProgress.total) * 100
                      )
                    )}%`
                  : "60%",
              }}
            />
          </div>
        </div>
      )}

      {subView === "files" ? (
        <div className="space-y-3">
          {/* 操作栏 + 路径导航 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {parentPath !== null && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 px-2.5 text-xs"
                  onClick={() => void loadDirectory(parentPath)}
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  上级
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="h-8 px-2.5 text-xs"
                disabled={loadingFiles}
                onClick={() => void loadDirectory(currentPath)}
              >
                {loadingFiles ? (
                  <Spinner className="h-3.5 w-3.5" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                刷新
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-8 w-8 p-0"
                title={viewMode === "list" ? "切换相册网格视图" : "切换列表视图"}
                onClick={() =>
                  setViewMode((m) => (m === "list" ? "grid" : "list"))
                }
              >
                {viewMode === "list" ? (
                  <Grid2x2 className="h-3.5 w-3.5" />
                ) : (
                  <List className="h-3.5 w-3.5" />
                )}
              </Button>
            </div>

            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="secondary"
                className="h-8 px-2.5 text-xs"
                disabled={!allowUpload || uploading}
                onClick={() => imageInputRef.current?.click()}
              >
                <ImageIcon className="h-3.5 w-3.5" />
                传图片
              </Button>
              <Button
                size="sm"
                className="h-8 px-2.5 text-xs"
                disabled={!allowUpload || uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploading ? (
                  <Spinner className="h-3.5 w-3.5" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                传文件
              </Button>
            </div>
          </div>

          {!allowUpload && (
            <div className="rounded-lg border border-border bg-muted/30 px-3 py-1.5 text-[11px] text-muted-foreground">
              当前 Mac 处于只读模式；如需从手机上传文件，请在 Mac 端开启「允许局域网上传」。
            </div>
          )}

          {/* 面包屑 */}
          <div className="no-scrollbar flex items-center gap-1 overflow-x-auto rounded-lg border border-border bg-card px-2.5 py-1.5 text-[11px]">
            {breadcrumbs.map((crumb, idx) => (
              <div key={crumb.path} className="flex shrink-0 items-center gap-1">
                {idx > 0 && <span className="text-muted-foreground">/</span>}
                <button
                  type="button"
                  onClick={() => void loadDirectory(crumb.path)}
                  className={cn(
                    "rounded px-1.5 py-0.5 transition-colors cursor-pointer",
                    idx === breadcrumbs.length - 1
                      ? "font-semibold text-foreground"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  )}
                >
                  {crumb.label}
                </button>
              </div>
            ))}
          </div>

          {/* 文件列表 / 网格 */}
          {loadingFiles && entries.length === 0 ? (
            <div className="flex items-center justify-center py-12 text-muted-foreground">
              <Spinner className="h-5 w-5" />
            </div>
          ) : entries.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border py-10 text-center text-xs text-muted-foreground">
              当前目录为空
            </div>
          ) : viewMode === "grid" ? (
            <div className="grid grid-cols-2 gap-2.5">
              {entries.map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => void handleOpenEntry(entry)}
                  className="flex flex-col overflow-hidden rounded-xl border border-border bg-card text-left transition-colors hover:bg-muted/30 cursor-pointer"
                >
                  <div className="flex h-28 w-full items-center justify-center bg-muted/35">
                    {thumbs[entry.path] ? (
                      <img
                        src={thumbs[entry.path]}
                        alt={entry.name}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex flex-col items-center gap-1.5 text-muted-foreground">
                        {fileIcon(entry)}
                        <span className="text-[10px]">{entry.type_label}</span>
                      </div>
                    )}
                  </div>
                  <div className="space-y-0.5 p-2.5">
                    <div className="truncate text-xs font-medium text-foreground">
                      {entry.name}
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                      <span>{entry.size_text}</span>
                      <span>{entry.modified_text}</span>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <div className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border bg-card">
              {entries.map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => void handleOpenEntry(entry)}
                  className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/35 active:bg-muted/50 cursor-pointer"
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted/50">
                    {fileIcon(entry)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-foreground">
                      {entry.name}
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-[11px] text-muted-foreground">
                      <span>{entry.type_label}</span>
                      {!entry.is_dir && <span>· {entry.size_text}</span>}
                      <span>· {entry.modified_text}</span>
                    </div>
                  </div>
                  {entry.preview && (
                    <Badge variant="outline" className="shrink-0 text-[10px]">
                      预览
                    </Badge>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        /* 双向文字快传 */
        <div className="space-y-3">
          <div className="rounded-xl border border-border bg-card p-3 space-y-2.5">
            <textarea
              rows={3}
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              placeholder="输入文本、链接或验证码发送至 Mac..."
              className="w-full resize-none rounded-lg border border-input bg-background p-2.5 text-xs outline-none focus:border-primary"
            />
            <div className="flex items-center justify-between gap-2">
              <Button
                size="sm"
                variant="outline"
                className="h-8 px-2.5 text-xs"
                disabled={loadingNotes}
                onClick={() => void loadNotes()}
              >
                {loadingNotes ? (
                  <Spinner className="h-3.5 w-3.5" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                刷新
              </Button>
              <Button
                size="sm"
                className="h-8 px-4 text-xs"
                disabled={sendingNote || !noteDraft.trim()}
                onClick={() => void handleSendNote()}
              >
                {sendingNote ? (
                  <Spinner className="h-3.5 w-3.5" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                发送到 Mac
              </Button>
            </div>
          </div>

          {notes.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border py-10 text-center text-xs text-muted-foreground">
              暂无快传文本，发送后会实时同步至 Mac「局域网服务」页面
            </div>
          ) : (
            <div className="space-y-2">
              {notes.map((item) => (
                <div
                  key={item.id}
                  className="rounded-xl border border-border bg-card p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                      <span className="font-medium text-foreground/85">
                        {item.sender}
                      </span>
                      <span className="tabular-nums">{item.time}</span>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 px-2.5 text-[11px]"
                      onClick={() => void handleCopyNote(item)}
                    >
                      {copiedNoteId === item.id ? (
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
                  <div className="whitespace-pre-wrap break-all text-xs leading-relaxed text-foreground">
                    {item.text}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 文件预览 & 下载弹层 */}
      {selectedEntry && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3 sm:items-center">
          <div className="flex max-h-[86vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-xl">
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-foreground">
                  {selectedEntry.name}
                </div>
                <div className="text-[11px] text-muted-foreground">
                  {selectedEntry.type_label} · {selectedEntry.size_text} ·{" "}
                  {selectedEntry.modified_text}
                </div>
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="h-8 w-8 shrink-0 p-0"
                onClick={() => setSelectedEntry(null)}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>

            <div className="flex-1 overflow-y-auto p-4">
              {previewLoading ? (
                <div className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
                  <Spinner className="h-5 w-5" />
                  <span>正在加载预览...</span>
                </div>
              ) : previewError ? (
                <div className="rounded-lg border border-border bg-muted/30 p-4 text-center text-xs text-muted-foreground">
                  {previewError}
                </div>
              ) : preview?.kind === "image" && preview.data_url ? (
                <img
                  src={preview.data_url}
                  alt={selectedEntry.name}
                  className="mx-auto max-h-[55vh] rounded-lg object-contain"
                />
              ) : preview?.kind === "text" && preview.text_content !== null ? (
                <div className="space-y-2">
                  <pre className="max-h-[55vh] overflow-auto rounded-lg border border-border bg-muted/30 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all">
                    {preview.text_content}
                  </pre>
                  {preview.truncated && (
                    <div className="text-center text-[11px] text-muted-foreground">
                      仅预览前 512 KB，点击下方「保存到本机」查看完整文件
                    </div>
                  )}
                </div>
              ) : preview?.kind === "audio" && preview.data_url ? (
                <audio controls src={preview.data_url} className="w-full" />
              ) : preview?.kind === "video" && preview.data_url ? (
                <video
                  controls
                  src={preview.data_url}
                  className="mx-auto max-h-[55vh] w-full rounded-lg bg-black"
                />
              ) : preview?.kind === "pdf" && preview.data_url ? (
                <iframe
                  title={selectedEntry.name}
                  src={preview.data_url}
                  className="h-[55vh] w-full rounded-lg border border-border"
                />
              ) : (
                <div className="flex flex-col items-center gap-2 py-10 text-center text-xs text-muted-foreground">
                  {fileIcon(selectedEntry)}
                  <span>该文件类型暂不支持在线预览，请保存到本机打开</span>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
              <Button
                size="sm"
                variant="outline"
                className="h-9 text-xs"
                onClick={() => setSelectedEntry(null)}
              >
                关闭
              </Button>
              <Button
                size="sm"
                className="h-9 px-4 text-xs"
                disabled={downloading}
                onClick={() => void handleDownloadSelected()}
              >
                {downloading ? (
                  <Spinner className="h-3.5 w-3.5" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                保存到本机
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
