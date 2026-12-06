import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  AlertCircle,
  ArrowUpRight,
  Camera,
  CheckCircle2,
  Coffee,
  FileCode2,
  FolderOpen,
  HardDrive,
  Keyboard,
  Monitor,
  Mouse,
  PanelBottom,
  PanelBottomClose,
  PanelTop,
  RefreshCw,
  RotateCcw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Touchpad,
  Upload,
  Wifi,
  Wrench,
} from "lucide-react";
import { api } from "@/api";
import { AppIcon } from "@/components/AppIcon";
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
import { cn } from "@/lib/utils";
import type {
  MacTweakKey,
  MacTweaksStatus,
  MaintenanceAction,
  QuarantinedApp,
  ScreenshotFormat,
} from "@/types";

type TweaksTab = "input" | "finder" | "repair" | "panes";

interface TweakItemConfig {
  key: MacTweakKey;
  title: string;
  desc: string;
  icon: typeof Mouse;
  onLabel?: string;
  offLabel?: string;
  note?: string;
}

const INPUT_TWEAKS: TweakItemConfig[] = [
  {
    key: "natural_scroll",
    title: "滚轮方向（自然滚动 / 传统滚轮）",
    desc: "开启为触控板自然滚动（内容随手指移动）；关闭为 Windows 传统外接鼠标滚轮方向，点击即刻全局生效",
    icon: Mouse,
    onLabel: "自然滚动",
    offLabel: "传统滚轮",
  },
  {
    key: "key_repeat",
    title: "键盘长按连续输入",
    desc: "开启后长按字母键会连续输入（适合写代码 / Vim / 游戏），关闭 macOS 默认的长按弹出重音选字框",
    icon: Keyboard,
    onLabel: "已开启",
    offLabel: "未开启",
  },
  {
    key: "three_finger_drag",
    title: "触控板三指拖移",
    desc: "无需重按触控板，三指轻扫即可拖移窗口或框选文本（同步写入内置与蓝牙触控板配置）",
    icon: Touchpad,
    onLabel: "已开启",
    offLabel: "未开启",
    note: "如未立即响应，可打开系统「触控板」设置或重新登录",
  },
  {
    key: "keep_awake",
    title: "防休眠（Keep Awake）",
    desc: "通过系统 caffeinate -di 阻止屏幕息屏与系统空闲休眠，大文件传输或下载安装时保持常亮，退出 OpenBox 时自动释放",
    icon: Coffee,
    onLabel: "防休眠中",
    offLabel: "未开启",
  },
  {
    key: "menubar_compact",
    title: "刘海屏菜单栏紧凑间距",
    desc: "缩小顶部状态栏图标之间的横向间距与内边距，防止图标过多时被 Mac 刘海屏遮挡",
    icon: PanelTop,
    onLabel: "紧凑模式",
    offLabel: "系统默认",
    note: "重新登录或重启目标应用后生效",
  },
];

const FINDER_DOCK_TWEAKS: TweakItemConfig[] = [
  {
    key: "show_hidden_files",
    title: "显示隐藏文件",
    desc: "在访达（Finder）中直接显示以 . 开头的隐藏文件与配置目录（如 .git、.zshrc）",
    icon: FolderOpen,
  },
  {
    key: "show_all_extensions",
    title: "显示所有文件扩展名",
    desc: "在访达中始终完整显示 .app、.png、.json 等文件后缀名，防止文件名伪装",
    icon: FileCode2,
  },
  {
    key: "finder_bars",
    title: "显示底部路径栏与状态栏",
    desc: "在访达窗口底部常驻显示完整目录层级路径与磁盘剩余可用空间",
    icon: PanelBottom,
  },
  {
    key: "no_ds_store",
    title: "禁止在 U 盘与局域网盘生成 .DS_Store",
    desc: "避免插拔移动硬盘或访问 SMB / NAS 共享目录时留下大量隐藏的 .DS_Store 文件",
    icon: HardDrive,
  },
  {
    key: "dock_autohide_fast",
    title: "Dock 自动隐藏 + 零延迟弹出",
    desc: "开启程序坞自动隐藏，并移除 macOS 默认的鼠标停顿等待延迟，贴边即刻丝滑呼出",
    icon: PanelBottomClose,
  },
];

const SCREENSHOT_SHADOW_TWEAK: TweakItemConfig = {
  key: "screencapture_no_shadow",
  title: "窗口截图去除四周大黑影",
  desc: "使用 Cmd+Shift+4+空格 截取单个窗口时，自动去掉四周巨大的透明阴影边框",
  icon: Camera,
};

const SCREENSHOT_FORMATS: { id: ScreenshotFormat; label: string }[] = [
  { id: "png", label: "PNG" },
  { id: "jpg", label: "JPG" },
  { id: "webp", label: "WebP" },
];

const MAINTENANCE_ACTIONS: {
  id: MaintenanceAction;
  title: string;
  desc: string;
  buttonLabel: string;
  icon: typeof Wifi;
}[] = [
  {
    id: "flush_dns",
    title: "刷新 DNS 缓存",
    desc: "执行 dscacheutil -flushcache 并重载 mDNSResponder，解决改 hosts 或切换网络后域名不生效问题（可能需要管理员授权）",
    buttonLabel: "刷新 DNS",
    icon: Wifi,
  },
  {
    id: "restart_finder",
    title: "重启访达（Finder）",
    desc: "重新加载访达进程，快速解决文件图标不更新、侧栏卡顿或预览无响应",
    buttonLabel: "重启访达",
    icon: FolderOpen,
  },
  {
    id: "restart_dock",
    title: "重启程序坞（Dock）",
    desc: "刷新桌面 Dock 与调度中心状态，使桌面或 Dock 布局改动立即生效",
    buttonLabel: "重启 Dock",
    icon: PanelBottomClose,
  },
];

const SYSTEM_PANES = [
  { id: "mouse", label: "鼠标设置", desc: "轨迹速度、滚轮速度与副键", icon: Mouse },
  { id: "trackpad", label: "触控板", desc: "轻点点按、三指手势与缩放", icon: Touchpad },
  { id: "keyboard", label: "键盘与快捷键", desc: "按键重复速率、修饰键与输入法", icon: Keyboard },
  { id: "displays", label: "显示器", desc: "分辨率缩放、刷新率与多屏排列", icon: Monitor },
  { id: "privacy", label: "隐私与安全性", desc: "辅助功能、完全磁盘访问与安全性授权", icon: Shield },
  { id: "login_items", label: "登录项与后台扩展", desc: "管理开机自启软件与后台常驻服务", icon: SlidersHorizontal },
  { id: "network", label: "网络与 Wi-Fi", desc: "DNS、硬件代理与防火墙配置", icon: Wifi },
];

function extractFilePathsFromDrop(e: DragEvent<HTMLDivElement>): {
  paths: string[];
  appNames: string[];
} {
  const paths: string[] = [];
  const appNames: string[] = [];

  const uriList = e.dataTransfer.getData("text/uri-list");
  const plainText = e.dataTransfer.getData("text/plain");
  for (const raw of [uriList, plainText]) {
    if (!raw) continue;
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      if (trimmed.startsWith("file://")) {
        try {
          const parsed = new URL(trimmed);
          const decoded = decodeURIComponent(parsed.pathname).replace(/\/+$/, "");
          if (decoded.toLowerCase().endsWith(".app")) {
            paths.push(decoded);
          }
        } catch {
          // ignore malformed URI
        }
      } else if (trimmed.startsWith("/") && trimmed.toLowerCase().endsWith(".app")) {
        paths.push(trimmed.replace(/\/+$/, ""));
      }
    }
  }

  for (const file of Array.from(e.dataTransfer.files)) {
    const fileWithPath = file as File & { path?: string };
    if (fileWithPath.path && fileWithPath.path.toLowerCase().endsWith(".app")) {
      paths.push(fileWithPath.path.replace(/\/+$/, ""));
    } else if (file.name && file.name.toLowerCase().endsWith(".app")) {
      appNames.push(file.name);
    }
  }

  return {
    paths: Array.from(new Set(paths)),
    appNames: Array.from(new Set(appNames)),
  };
}

export function QuickTweaksPage() {
  const [tab, setTab] = useState<TweaksTab>("input");
  const [status, setStatus] = useState<MacTweaksStatus | null>(null);
  const [busyKey, setBusyKey] = useState<MacTweakKey | null>(null);
  const [screenshotBusy, setScreenshotBusy] = useState(false);
  const [tweaksError, setTweaksError] = useState<string | null>(null);

  const [quarantinedApps, setQuarantinedApps] = useState<QuarantinedApp[]>([]);
  const [scanningQuarantine, setScanningQuarantine] = useState(false);
  const [hasScannedQuarantine, setHasScannedQuarantine] = useState(false);
  const [fixingPath, setFixingPath] = useState<string | null>(null);
  const [fixingAll, setFixingAll] = useState(false);
  const [dragOverApp, setDragOverApp] = useState(false);
  const [repairNotice, setRepairNotice] = useState<{
    type: "success" | "warning" | "destructive";
    text: string;
    showPrivacyLink?: boolean;
  } | null>(null);

  const [busyMaintenance, setBusyMaintenance] = useState<MaintenanceAction | null>(null);
  const [maintenanceNotice, setMaintenanceNotice] = useState<{
    type: "success" | "destructive";
    text: string;
  } | null>(null);

  const tabRef = useRef<TweaksTab>(tab);
  tabRef.current = tab;

  const loadTweaks = useCallback(async () => {
    try {
      const res = await api.getMacTweaks();
      setStatus(res);
    } catch {
      // ignore
    }
  }, []);

  const scanQuarantined = useCallback(async () => {
    setScanningQuarantine(true);
    try {
      const list = await api.scanQuarantinedApps();
      setQuarantinedApps(list);
      setHasScannedQuarantine(true);
    } catch (e) {
      setRepairNotice({
        type: "destructive",
        text: `扫描受隔离应用失败: ${String(e)}`,
      });
    } finally {
      setScanningQuarantine(false);
    }
  }, []);

  useEffect(() => {
    void loadTweaks();
  }, [loadTweaks]);

  useEffect(() => {
    if (tab === "repair" && !hasScannedQuarantine && !scanningQuarantine) {
      void scanQuarantined();
    }
  }, [tab, hasScannedQuarantine, scanningQuarantine, scanQuarantined]);

  // Keep tweaks synchronized with menu bar quick panel or backend updates
  useEffect(() => {
    const unlistenTweaks = listen<MacTweaksStatus>("mac-tweaks-changed", (event) => {
      setStatus(event.payload);
    });
    const unlistenKeepAwake = listen<boolean>("keep-awake-changed", (event) => {
      setStatus((prev) => (prev ? { ...prev, keep_awake: event.payload } : prev));
    });
    return () => {
      unlistenTweaks.then((fn) => fn()).catch(() => {});
      unlistenKeepAwake.then((fn) => fn()).catch(() => {});
    };
  }, []);

  const fixSingleAppPath = useCallback(
    async (appPath: string) => {
      setFixingPath(appPath);
      setRepairNotice(null);
      try {
        const res = await api.removeAppQuarantine(appPath);
        setQuarantinedApps((prev) => prev.filter((item) => item.app_path !== res.app_path && item.app_path !== appPath));
        setRepairNotice({
          type: "success",
          text: res.message,
        });
      } catch (e) {
        const msg = String(e);
        setRepairNotice({
          type: "destructive",
          text: msg,
          showPrivacyLink:
            msg.includes("隐私与安全性") || msg.includes("完全磁盘访问"),
        });
      } finally {
        setFixingPath(null);
      }
    },
    []
  );

  // Optional native Tauri drag-drop listener if enabled on a platform
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    try {
      void getCurrentWebview()
        .onDragDropEvent((event) => {
          if (tabRef.current !== "repair") return;
          if (event.payload.type === "enter" || event.payload.type === "over") {
            setDragOverApp(true);
          } else if (event.payload.type === "leave") {
            setDragOverApp(false);
          } else if (event.payload.type === "drop") {
            setDragOverApp(false);
            const appPaths = event.payload.paths.filter((p) =>
              p.toLowerCase().endsWith(".app")
            );
            if (appPaths.length > 0) {
              void fixSingleAppPath(appPaths[0]);
            }
          }
        })
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});
    } catch {
      // ignore in plain browser dev mode
    }
    return () => {
      if (unlisten) unlisten();
    };
  }, [fixSingleAppPath]);

  const handleToggle = async (item: TweakItemConfig) => {
    if (!status || busyKey) return;
    const nextVal = !status[item.key];
    setBusyKey(item.key);
    setTweaksError(null);
    try {
      if (item.key === "keep_awake") {
        const running = await api.setKeepAwake(nextVal);
        setStatus((prev) => (prev ? { ...prev, keep_awake: running } : prev));
      } else {
        const updated = await api.setMacTweak(item.key, nextVal);
        setStatus(updated);
      }
    } catch (e) {
      setTweaksError(String(e));
    } finally {
      setBusyKey(null);
    }
  };

  const handleScreenshotFormatChange = async (format: ScreenshotFormat) => {
    if (!status || screenshotBusy || status.screenshot_format === format) return;
    setScreenshotBusy(true);
    setTweaksError(null);
    try {
      const updated = await api.setScreenshotConfig({ format });
      setStatus(updated);
    } catch (e) {
      setTweaksError(String(e));
    } finally {
      setScreenshotBusy(false);
    }
  };

  const handlePickScreenshotLocation = async () => {
    if (!status || screenshotBusy) return;
    try {
      const picked = await api.pickDirectoryDialog(
        status.screenshot_location,
        "选择系统截图默认保存目录"
      );
      if (!picked) return;
      setScreenshotBusy(true);
      setTweaksError(null);
      const updated = await api.setScreenshotConfig({ location: picked });
      setStatus(updated);
    } catch (e) {
      setTweaksError(String(e));
    } finally {
      setScreenshotBusy(false);
    }
  };

  const handleResetScreenshotLocation = async () => {
    if (!status || screenshotBusy) return;
    setScreenshotBusy(true);
    setTweaksError(null);
    try {
      const updated = await api.setScreenshotConfig({ resetLocation: true });
      setStatus(updated);
    } catch (e) {
      setTweaksError(String(e));
    } finally {
      setScreenshotBusy(false);
    }
  };

  const handlePickAndFixApp = async () => {
    if (fixingPath || fixingAll) return;
    try {
      const selected = await api.pickAppBundleDialog();
      if (!selected) return;
      await fixSingleAppPath(selected);
    } catch (e) {
      setRepairNotice({
        type: "destructive",
        text: `选择应用失败: ${String(e)}`,
      });
    }
  };

  const handleFixAllQuarantined = async () => {
    if (quarantinedApps.length === 0 || fixingAll || fixingPath) return;
    setFixingAll(true);
    setRepairNotice(null);
    let fixedCount = 0;
    const failedItems: string[] = [];
    let needsPrivacyHint = false;

    for (const app of [...quarantinedApps]) {
      try {
        await api.removeAppQuarantine(app.app_path);
        fixedCount += 1;
        setQuarantinedApps((prev) =>
          prev.filter((item) => item.app_path !== app.app_path)
        );
      } catch (e) {
        const msg = String(e);
        if (msg.includes("隐私与安全性") || msg.includes("完全磁盘访问")) {
          needsPrivacyHint = true;
        }
        failedItems.push(`${app.app_name}: ${msg}`);
      }
    }

    setFixingAll(false);
    if (failedItems.length === 0) {
      setRepairNotice({
        type: "success",
        text: `已全部修复 ${fixedCount} 款应用的 Gatekeeper 隔离状态`,
      });
    } else {
      setRepairNotice({
        type: fixedCount > 0 ? "warning" : "destructive",
        text:
          fixedCount > 0
            ? `已修复 ${fixedCount} 款应用，${failedItems.length} 款失败：${failedItems[0]}`
            : failedItems[0],
        showPrivacyLink: needsPrivacyHint,
      });
    }
  };

  const handleDropApp = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverApp(false);
    if (fixingPath || fixingAll) return;

    const { paths, appNames } = extractFilePathsFromDrop(e);
    if (paths.length > 0) {
      await fixSingleAppPath(paths[0]);
      return;
    }

    if (appNames.length > 0) {
      for (const name of appNames) {
        try {
          const resolved = await api.resolveAppBundleByName(name);
          if (resolved) {
            await fixSingleAppPath(resolved);
            return;
          }
        } catch {
          // ignore
        }
      }
      setRepairNotice({
        type: "warning",
        text: `未在常见目录自动定位到「${appNames[0]}」，请点击上方区域直接选择该 .app 文件`,
      });
      return;
    }

    setRepairNotice({
      type: "warning",
      text: "请拖入扩展名为 .app 的 macOS 应用程序，或直接点击选择应用",
    });
  };

  const handleRunMaintenance = async (action: MaintenanceAction) => {
    if (busyMaintenance) return;
    setBusyMaintenance(action);
    setMaintenanceNotice(null);
    try {
      const res = await api.runMaintenanceAction(action);
      setMaintenanceNotice({
        type: res.ok ? "success" : "destructive",
        text: res.message,
      });
    } catch (e) {
      setMaintenanceNotice({
        type: "destructive",
        text: String(e),
      });
    } finally {
      setBusyMaintenance(null);
    }
  };

  const renderTweakRow = (item: TweakItemConfig) => {
    const Icon = item.icon;
    const enabled = Boolean(status?.[item.key]);
    const isBusy = busyKey === item.key;

    return (
      <div
        key={item.key}
        className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3.5"
      >
        <div className="flex min-w-0 items-start gap-2.5">
          <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
              <span>{item.title}</span>
              {item.note && (
                <Badge variant="outline" className="text-[10px] font-normal text-muted-foreground">
                  {item.note}
                </Badge>
              )}
            </div>
            <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              {item.desc}
            </div>
          </div>
        </div>
        <Button
          size="sm"
          variant={enabled ? "default" : "outline"}
          className="shrink-0"
          disabled={!status || isBusy}
          onClick={() => handleToggle(item)}
        >
          {isBusy && <Spinner className="h-3.5 w-3.5" />}
          {enabled ? item.onLabel || "已开启" : item.offLabel || "未开启"}
        </Button>
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col">
      {/* Top Bar with Centered Category Switcher (matches SettingsPage) */}
      <header data-tauri-drag-region className="page-header relative justify-between">
        <h2 className="text-base font-semibold tracking-tight">系统调优</h2>

        <div className="titlebar-no-drag absolute left-1/2 -translate-x-1/2 inline-flex items-center rounded-[10px] bg-foreground/[0.06] p-[3px]">
          {(
            [
              ["input", "键鼠与屏幕"],
              ["finder", "访达与截图"],
              ["repair", "应用修复与维护"],
              ["panes", "系统直达"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id);
                setTweaksError(null);
              }}
              className={cn(
                "rounded-[7px] px-3 py-1 text-xs font-medium whitespace-nowrap transition-all cursor-pointer",
                tab === id
                  ? "bg-card text-foreground shadow-lift"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-5">
        <div className="mx-auto max-w-4xl space-y-4">
          {tweaksError && (tab === "input" || tab === "finder") && (
            <Alert variant="destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <AlertDescription className="mt-0">{tweaksError}</AlertDescription>
            </Alert>
          )}

          {tab === "input" && (
            <Card>
              <CardHeader>
                <CardTitle>键鼠与屏幕体验</CardTitle>
                <CardDescription>
                  集中调整外接鼠标滚轮、键盘连击、触控板三指拖移、防休眠与刘海屏菜单栏间距
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {INPUT_TWEAKS.map(renderTweakRow)}
              </CardContent>
            </Card>
          )}

          {tab === "finder" && (
            <>
              <Card>
                <CardHeader>
                  <CardTitle>访达（Finder）与程序坞</CardTitle>
                  <CardDescription>
                    切换后会自动刷新访达或 Dock 使其立即生效
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {FINDER_DOCK_TWEAKS.map(renderTweakRow)}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>系统截图设置</CardTitle>
                  <CardDescription>
                    自定义系统原生截图（Cmd+Shift+3 / 4）的窗口阴影、图片格式与默认保存目录，改动后自动重载生效
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {renderTweakRow(SCREENSHOT_SHADOW_TWEAK)}

                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3.5">
                    <div className="flex items-start gap-2.5">
                      <Camera className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                      <div>
                        <div className="text-sm font-medium">截屏默认格式</div>
                        <div className="text-xs text-muted-foreground">
                          PNG 无损清晰；JPG / WebP 体积更小，适合快速分享到微信或网页
                        </div>
                      </div>
                    </div>
                    <div className="inline-flex shrink-0 items-center rounded-[10px] bg-foreground/[0.06] p-[3px]">
                      {SCREENSHOT_FORMATS.map((fmt) => {
                        const active = (status?.screenshot_format || "png") === fmt.id;
                        return (
                          <button
                            key={fmt.id}
                            type="button"
                            disabled={!status || screenshotBusy}
                            onClick={() => void handleScreenshotFormatChange(fmt.id)}
                            className={cn(
                              "min-w-12 rounded-[7px] px-2.5 py-1 text-xs font-medium transition-all cursor-pointer disabled:opacity-50",
                              active
                                ? "bg-card text-foreground shadow-lift"
                                : "text-muted-foreground hover:text-foreground"
                            )}
                          >
                            {fmt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3.5">
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      <FolderOpen className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium">截屏默认保存目录</div>
                        <div className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                          {status?.screenshot_location || "~/Desktop"}
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={!status?.screenshot_location}
                        onClick={() =>
                          status?.screenshot_location &&
                          void api.openFolderInFinder(status.screenshot_location)
                        }
                      >
                        打开目录
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!status || screenshotBusy}
                        onClick={() => void handlePickScreenshotLocation()}
                      >
                        {screenshotBusy && <Spinner className="h-3.5 w-3.5" />}
                        选择目录
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={!status || screenshotBusy}
                        onClick={() => void handleResetScreenshotLocation()}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        恢复默认桌面
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </>
          )}

          {tab === "repair" && (
            <>
              <Card>
                <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <span>Gatekeeper 一键修复</span>
                      <Badge variant={quarantinedApps.length > 0 ? "warning" : "success"}>
                        {quarantinedApps.length > 0
                          ? `发现 ${quarantinedApps.length} 款受隔离应用`
                          : "本机状态正常"}
                      </Badge>
                    </CardTitle>
                    <CardDescription className="mt-1">
                      清除 macOS 附加的 com.apple.quarantine 隔离属性（xattr -cr），解决第三方软件提示「已损坏，无法打开」
                    </CardDescription>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={scanningQuarantine || fixingAll}
                      onClick={() => void scanQuarantined()}
                    >
                      {scanningQuarantine ? (
                        <Spinner className="h-3.5 w-3.5" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      重新扫描
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={Boolean(fixingPath) || fixingAll}
                      onClick={() => void handlePickAndFixApp()}
                    >
                      <Upload className="h-3.5 w-3.5" />
                      选择 .app 修复
                    </Button>
                    {quarantinedApps.length > 0 && (
                      <Button
                        size="sm"
                        disabled={fixingAll || Boolean(fixingPath)}
                        onClick={() => void handleFixAllQuarantined()}
                      >
                        {fixingAll ? (
                          <Spinner className="h-3.5 w-3.5" />
                        ) : (
                          <Wrench className="h-3.5 w-3.5" />
                        )}
                        一键修复全部 ({quarantinedApps.length})
                      </Button>
                    )}
                  </div>
                </CardHeader>

                <CardContent className="space-y-3.5">
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => void handlePickAndFixApp()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        void handlePickAndFixApp();
                      }
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!dragOverApp) setDragOverApp(true);
                    }}
                    onDragLeave={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setDragOverApp(false);
                    }}
                    onDrop={(e) => void handleDropApp(e)}
                    className={cn(
                      "flex flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed px-4 py-5 text-center transition-all cursor-pointer",
                      dragOverApp
                        ? "border-primary bg-primary/8 ring-2 ring-primary/25"
                        : "border-border bg-muted/30 hover:border-primary/45 hover:bg-muted/50"
                    )}
                  >
                    <ShieldCheck className="h-6 w-6 text-primary" />
                    <div className="text-sm font-medium text-foreground">
                      将 .app 应用拖入此处，或点击直接选择文件解除隔离
                    </div>
                    <div className="text-xs text-muted-foreground">
                      自动校验路径安全并执行 xattr -cr；/Applications 下的系统级应用会按需拉起管理员授权
                    </div>
                  </div>

                  {repairNotice && (
                    <Alert variant={repairNotice.type}>
                      {repairNotice.type === "success" ? (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                      ) : (
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      )}
                      <div className="flex flex-1 flex-wrap items-center justify-between gap-2">
                        <AlertDescription className="mt-0">
                          {repairNotice.text}
                        </AlertDescription>
                        {repairNotice.showPrivacyLink && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            onClick={() => void api.openSystemPane("privacy")}
                          >
                            前往隐私与安全性
                            <ArrowUpRight className="h-3 w-3" />
                          </Button>
                        )}
                      </div>
                    </Alert>
                  )}

                  {scanningQuarantine && quarantinedApps.length === 0 ? (
                    <div className="flex items-center justify-center gap-2 rounded-lg border border-border bg-muted/25 py-8 text-xs text-muted-foreground">
                      <Spinner className="h-4 w-4" />
                      正在扫描 /Applications 与 ~/Applications 中的隔离标记...
                    </div>
                  ) : quarantinedApps.length === 0 ? (
                    <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/30 px-4 py-3.5 text-xs text-muted-foreground">
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                      <span>
                        未在 /Applications 与 ~/Applications 中发现带有 com.apple.quarantine 隔离标记的应用；如有刚解压的应用，可直接拖入上方区域修复。
                      </span>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {quarantinedApps.map((app) => {
                        const isFixing = fixingPath === app.app_path || fixingAll;
                        return (
                          <div
                            key={app.app_path}
                            className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3"
                          >
                            <div className="flex min-w-0 items-center gap-3">
                              <AppIcon
                                name={app.name}
                                nativeIcon={app.icon_data_url}
                                size="sm"
                              />
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="truncate text-sm font-medium text-foreground">
                                    {app.name}
                                  </span>
                                  {app.quarantine_info && (
                                    <Badge variant="warning" className="text-[10px]">
                                      <ShieldAlert className="h-2.5 w-2.5" />
                                      {app.quarantine_info}
                                    </Badge>
                                  )}
                                </div>
                                <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                                  {app.app_path}
                                </div>
                              </div>
                            </div>
                            <Button
                              size="sm"
                              variant="outline"
                              className="shrink-0"
                              disabled={isFixing || Boolean(fixingPath)}
                              onClick={() => void fixSingleAppPath(app.app_path)}
                            >
                              {isFixing && <Spinner className="h-3.5 w-3.5" />}
                              立即修复
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>快捷系统维护</CardTitle>
                  <CardDescription>
                    常用一次性系统维护命令，快速恢复网络解析、访达窗口与程序坞响应
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {maintenanceNotice && (
                    <Alert variant={maintenanceNotice.type}>
                      {maintenanceNotice.type === "success" ? (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                      ) : (
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      )}
                      <AlertDescription className="mt-0">
                        {maintenanceNotice.text}
                      </AlertDescription>
                    </Alert>
                  )}

                  {MAINTENANCE_ACTIONS.map((item) => {
                    const Icon = item.icon;
                    const isBusy = busyMaintenance === item.id;
                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3.5"
                      >
                        <div className="flex min-w-0 items-start gap-2.5">
                          <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                          <div className="min-w-0">
                            <div className="text-sm font-medium">{item.title}</div>
                            <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                              {item.desc}
                            </div>
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          className="shrink-0"
                          disabled={Boolean(busyMaintenance)}
                          onClick={() => void handleRunMaintenance(item.id)}
                        >
                          {isBusy && <Spinner className="h-3.5 w-3.5" />}
                          {item.buttonLabel}
                        </Button>
                      </div>
                    );
                  })}
                </CardContent>
              </Card>
            </>
          )}

          {tab === "panes" && (
            <Card>
              <CardHeader>
                <CardTitle>系统设置面板一键直达</CardTitle>
                <CardDescription>
                  无需在 macOS「系统设置」里层层翻找，点击直接唤起对应设置面板
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {SYSTEM_PANES.map((pane) => {
                  const Icon = pane.icon;
                  return (
                    <div
                      key={pane.id}
                      className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3.5"
                    >
                      <div className="flex items-start gap-2.5">
                        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                        <div>
                          <div className="text-sm font-medium">{pane.label}</div>
                          <div className="text-xs text-muted-foreground">
                            {pane.desc}
                          </div>
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="shrink-0"
                        onClick={() => api.openSystemPane(pane.id)}
                      >
                        打开
                        <ArrowUpRight className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
