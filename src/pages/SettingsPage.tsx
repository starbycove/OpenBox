import { useEffect, useState } from "react";
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  CloudDownload,
  CloudUpload,
  Download,
  FileDown,
  FileUp,
  HardDrive,
  Layers,
  Moon,
  Power,
  RefreshCw,
  RotateCcw,
  Sun,
} from "lucide-react";
import { api } from "@/api";
import { TrayBubbleSettingsCard } from "@/components/TrayBubbleSettingsCard";
import { TrayClockSettingsCard } from "@/components/TrayClockSettingsCard";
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
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type {
  EnvStatus,
  LocalGoogleDrive,
  SelfUpdateProgressEvent,
  OpenBoxProfile,
  ThemeMode,
  UpdateCheckResult,
} from "@/types";

interface SettingsPageProps {
  env: EnvStatus | null;
  profile: OpenBoxProfile | null;
  updateInfo: UpdateCheckResult | null;
  selfUpdateState?: SelfUpdateProgressEvent | null;
  selfUpdating?: boolean;
  onSelfUpdate?: () => void;
  theme?: ThemeMode;
  onChangeTheme?: (theme: ThemeMode) => void;
  installConcurrency?: number;
  onChangeInstallConcurrency?: (value: number) => void;
  envLogs?: string[];
  installingBrew?: boolean;
  onRefreshEnv?: () => void;
  onCheckUpdate: () => Promise<UpdateCheckResult | null>;
  onInstallHomebrew?: (mirror: string) => void;
  onCancelHomebrew?: () => void;
  onChangeMirror?: (mirror: string) => Promise<void>;
  onProfileUpdated: (next: OpenBoxProfile) => void;
  platform?: "macos" | "windows";
}

type SettingsTab = "general" | "theme" | "sync";

const THEMES: {
  id: ThemeMode;
  name: string;
  subtitle: string;
  desc: string;
  icon: typeof Sun;
  preview: {
    bg: string;
    sidebar: string;
    card: string;
    border: string;
    primary: string;
    text: string;
    muted: string;
  };
}[] = [
  {
    id: "light",
    name: "浅色",
    subtitle: "清爽苹果风",
    desc: "高对比度纯白卡片配柔和浅灰底色，适合白天明亮办公环境。",
    icon: Sun,
    preview: {
      bg: "#f6f7f9",
      sidebar: "#ffffff",
      card: "#ffffff",
      border: "#e5e7eb",
      primary: "#2563eb",
      text: "#18181b",
      muted: "#d4d4d8",
    },
  },
  {
    id: "dark",
    name: "深色",
    subtitle: "夜间专注模式",
    desc: "深邃炭黑界面搭配柔和亮蓝点缀，夜间使用不刺眼。",
    icon: Moon,
    preview: {
      bg: "#121215",
      sidebar: "#16161a",
      card: "#1a1a1f",
      border: "#2b2b33",
      primary: "#3b82f6",
      text: "#f4f4f5",
      muted: "#32323d",
    },
  },
];

export function SettingsPage({
  env,
  profile,
  updateInfo,
  selfUpdateState,
  selfUpdating = false,
  onSelfUpdate,
  theme = "light",
  onChangeTheme,
  installConcurrency = 5,
  onChangeInstallConcurrency,
  onCheckUpdate,
  onProfileUpdated,
  platform = "macos",
}: SettingsPageProps) {
  const isWindows = platform === "windows";
  const [tab, setTab] = useState<SettingsTab>("general");
  const [notice, setNotice] = useState<{
    type: "success" | "destructive";
    text: string;
  } | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [autostart, setAutostart] = useState(false);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [googleDrives, setGoogleDrives] = useState<LocalGoogleDrive[]>([]);

  useEffect(() => {
    api.getAutostartEnabled().then(setAutostart).catch(() => {});
    if (!isWindows) {
      api.scanGoogleDrives().then(setGoogleDrives).catch(() => {});
    }
  }, [isWindows]);

  const handleToggleAutostart = async () => {
    setAutostartBusy(true);
    try {
      const next = await api.setAutostartEnabled(!autostart);
      setAutostart(next);
    } catch {
      // ignore
    } finally {
      setAutostartBusy(false);
    }
  };

  const handleManualCheckUpdate = async () => {
    setCheckingUpdate(true);
    setNotice(null);
    try {
      const res = await onCheckUpdate();
      if (res) {
        setNotice({
          type: "success",
          text: res.has_update
            ? `发现新版本 v${res.latest_version}（当前 v${res.current_version}）`
            : `当前已是最新版本 v${res.current_version}`,
        });
      }
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleExport = async () => {
    if (!profile) return;
    try {
      const path = await api.exportProfileDialog(profile);
      if (path) {
        setNotice({ type: "success", text: `配置已导出到: ${path}` });
      }
    } catch (e) {
      setNotice({ type: "destructive", text: `导出失败: ${String(e)}` });
    }
  };

  const handleImport = async () => {
    try {
      const next = await api.importProfileDialog();
      if (next) {
        onProfileUpdated(next);
        setNotice({
          type: "success",
          text: `已成功导入配置（共 ${next.apps.length} 项软件）`,
        });
      }
    } catch (e) {
      setNotice({ type: "destructive", text: `导入失败: ${String(e)}` });
    }
  };

  const handleIcloudSync = async (direction: "push" | "pull") => {
    setSyncBusy(true);
    setNotice(null);
    try {
      const next = await api.syncProfileIcloud(
        direction,
        direction === "push" && profile ? profile : undefined
      );
      onProfileUpdated(next);
      setNotice({
        type: "success",
        text:
          direction === "push"
            ? "已将当前软件清单上传至 iCloud Drive！"
            : `已从 iCloud Drive 恢复软件清单（共 ${next.apps.length} 项）！`,
      });
    } catch (e) {
      setNotice({ type: "destructive", text: String(e) });
    } finally {
      setSyncBusy(false);
    }
  };

  const handleGoogleDriveSync = async (
    drive: LocalGoogleDrive,
    direction: "push" | "pull"
  ) => {
    setSyncBusy(true);
    setNotice(null);
    try {
      const next = await api.syncProfileGoogleDrive(
        drive.my_drive_path,
        direction,
        direction === "push" && profile ? profile : undefined
      );
      onProfileUpdated(next);
      const refreshed = await api.scanGoogleDrives().catch(() => googleDrives);
      setGoogleDrives(refreshed);
      setNotice({
        type: "success",
        text:
          direction === "push"
            ? `已将软件清单上传至 ${drive.email} 的 Google Drive！`
            : `已从 ${drive.email} 的 Google Drive 恢复清单（共 ${next.apps.length} 项）！`,
      });
    } catch (e) {
      setNotice({ type: "destructive", text: String(e) });
    } finally {
      setSyncBusy(false);
    }
  };

  const handleReset = async () => {
    setSyncBusy(true);
    setNotice(null);
    try {
      const def = await api.resetDefaultProfile();
      onProfileUpdated(def);
      setNotice({ type: "success", text: "已重置为默认软件清单" });
    } catch (e) {
      setNotice({ type: "destructive", text: String(e) });
    } finally {
      setSyncBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      {/* Top Bar with Centered Category Switcher */}
      <header data-tauri-drag-region className="page-header relative justify-between">
        <h2 className="text-base font-semibold tracking-tight">设置</h2>

        <div className="absolute left-1/2 -translate-x-1/2 inline-flex items-center rounded-[10px] bg-foreground/[0.06] p-[3px]">
          {(
            isWindows
              ? ([
                  ["general", "常规"],
                  ["theme", "主题"],
                ] as const)
              : ([
                  ["general", "常规"],
                  ["theme", "主题"],
                  ["sync", "数据与同步"],
                ] as const)
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id);
                setNotice(null);
              }}
              className={cn(
                "rounded-[7px] px-3 py-1 text-xs font-medium transition-all cursor-pointer",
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
          {notice && (
            <Alert variant={notice.type}>
              {notice.type === "success" ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              ) : (
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              )}
              <AlertDescription className="mt-0">{notice.text}</AlertDescription>
            </Alert>
          )}

          {/* 1. 常规 */}
          {tab === "general" && (
            <div className="space-y-4">
              <Card>
                <CardHeader>
                  <CardTitle>应用偏好与版本更新</CardTitle>
                  <CardDescription>
                    {isWindows
                      ? "登录 Windows 时自动启动，并设置安装队列的并发数"
                      : "管理开机自启动常驻菜单栏，以及检查 OpenBox 最新版本"}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3.5">
                    <div className="flex items-start gap-2.5">
                      <Power className="mt-0.5 h-4 w-4 text-muted-foreground" />
                      <div>
                        <div className="text-sm font-medium">
                          {isWindows ? "登录 Windows 时自动启动" : "登录 Mac 时自动启动"}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {isWindows
                            ? "开启后登录 Windows 会在系统托盘放好 OpenBox，可从快捷面板开关局域网和安装并发"
                            : "开启后重启电脑会自动在右上角菜单栏就位，随时通过快捷面板复制验证码与控制常用开关"}
                        </div>
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant={autostart ? "default" : "outline"}
                      disabled={autostartBusy}
                      onClick={handleToggleAutostart}
                    >
                      {autostart ? "已开启" : "未开启"}
                    </Button>
                  </div>

                  <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3.5">
                    <div className="flex items-start gap-2.5">
                      <Layers className="mt-0.5 h-4 w-4 text-muted-foreground" />
                      <div>
                        <div className="flex items-center gap-2 text-sm font-medium">
                          <span>安装并发任务数</span>
                          <Badge variant="outline">默认 5 路 · 最高 5 路</Badge>
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {isWindows
                            ? "控制安装队列同时进行的 winget 任务数。需要管理员权限时仍一次只弹一个 UAC"
                            : "控制安装队列同时下载与安装的软件数量；需要管理员授权或 PKG 安装时自动排队避免冲突"}
                        </div>
                      </div>
                    </div>
                    <div className="inline-flex shrink-0 items-center rounded-[10px] bg-foreground/[0.06] p-[3px]">
                      {[1, 2, 3, 4, 5].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => onChangeInstallConcurrency?.(n)}
                          className={cn(
                            "min-w-7 rounded-[7px] px-2 py-1 text-xs font-medium transition-all cursor-pointer",
                            installConcurrency === n
                              ? "bg-card text-foreground shadow-lift"
                              : "text-muted-foreground hover:text-foreground"
                          )}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                  </div>

                  {!isWindows && (
                  <div className="space-y-3 rounded-lg border border-border bg-muted/40 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                          <span>OpenBox 当前版本</span>
                          <Badge variant="secondary" className="font-mono">
                            v{updateInfo?.current_version || "0.0.8"}
                          </Badge>
                          {updateInfo?.has_update && (
                            <Badge variant="info">
                              有新版 v{updateInfo.latest_version}
                              {updateInfo.asset_size
                                ? ` · ${(updateInfo.asset_size / (1024 * 1024)).toFixed(1)} MB`
                                : ""}
                            </Badge>
                          )}
                        </div>
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          {updateInfo?.has_update && updateInfo.download_url
                            ? "点击「一键更新」将自动下载校验安装包、解除隔离并重启应用"
                            : "点击检查 GitHub Releases 最新正式版安装包"}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {updateInfo?.has_update && (
                          <>
                            {updateInfo.download_url && onSelfUpdate && (
                              <Button
                                size="sm"
                                disabled={selfUpdating}
                                onClick={onSelfUpdate}
                              >
                                {selfUpdating ? (
                                  <Spinner className="h-3.5 w-3.5" />
                                ) : (
                                  <Download className="h-3.5 w-3.5" />
                                )}
                                {selfUpdating ? "更新中..." : "一键更新"}
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => api.openExternal(updateInfo.release_url)}
                            >
                              手动下载
                              <ArrowUpRight className="h-3.5 w-3.5" />
                            </Button>
                          </>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={checkingUpdate || selfUpdating}
                          onClick={handleManualCheckUpdate}
                        >
                          {checkingUpdate ? (
                            <Spinner className="h-3.5 w-3.5" />
                          ) : (
                            <RefreshCw className="h-3.5 w-3.5" />
                          )}
                          检查更新
                        </Button>
                      </div>
                    </div>

                    {selfUpdateState && (
                      <div className="space-y-1.5 border-t border-border/70 pt-2.5">
                        <div className="flex items-center justify-between text-xs">
                          <span
                            className={cn(
                              "font-medium",
                              selfUpdateState.stage === "error"
                                ? "text-destructive"
                                : selfUpdateState.done && selfUpdateState.success
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-foreground"
                            )}
                          >
                            {selfUpdateState.message}
                          </span>
                          {selfUpdateState.stage !== "error" && (
                            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                              {selfUpdateState.progress}%
                            </span>
                          )}
                        </div>
                        {selfUpdateState.stage !== "error" && (
                          <Progress value={selfUpdateState.progress} className="h-1.5" />
                        )}
                      </div>
                    )}
                  </div>
                  )}
                </CardContent>
              </Card>

              {!isWindows && <TrayClockSettingsCard theme={theme} />}

              {!isWindows && <TrayBubbleSettingsCard theme={theme} />}
            </div>
          )}

          {/* 2. 主题 */}
          {tab === "theme" && (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-foreground">界面配色方案</h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  {isWindows
                    ? "切换后实时生效并自动保存，同时同步到系统托盘快捷面板。"
                    : "切换后实时生效并自动保存，同时同步到顶部菜单栏快捷面板。"}
                </p>
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {THEMES.map((item) => {
                  const Icon = item.icon;
                  const active = theme === item.id;
                  const p = item.preview;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onChangeTheme?.(item.id)}
                      className={cn(
                        "group flex flex-col overflow-hidden rounded-xl border text-left transition-all cursor-pointer",
                        active
                          ? "border-primary ring-2 ring-primary/20 bg-card shadow-sm"
                          : "border-border bg-card hover:border-primary/45"
                      )}
                    >
                      <div
                        className="h-32 w-full p-3"
                        style={{ backgroundColor: p.bg }}
                      >
                        <div
                          className="flex h-full w-full overflow-hidden rounded-lg border"
                          style={{ borderColor: p.border }}
                        >
                          <div
                            className="flex w-12 flex-col gap-1.5 border-r p-2"
                            style={{
                              backgroundColor: p.sidebar,
                              borderColor: p.border,
                            }}
                          >
                            <div className="flex gap-1">
                              <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
                              <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                            </div>
                            <div
                              className="mt-1.5 h-2 w-full rounded-sm"
                              style={{ backgroundColor: p.primary }}
                            />
                            <div
                              className="h-1.5 w-7 rounded-sm"
                              style={{ backgroundColor: p.muted }}
                            />
                          </div>
                          <div className="flex flex-1 flex-col gap-2 p-2">
                            <div className="flex items-center justify-between">
                              <div
                                className="h-2 w-12 rounded-sm"
                                style={{ backgroundColor: p.text, opacity: 0.75 }}
                              />
                              <div
                                className="h-3 w-8 rounded-full"
                                style={{ backgroundColor: p.primary }}
                              />
                            </div>
                            <div className="grid flex-1 grid-cols-2 gap-1.5">
                              <div
                                className="rounded-md border p-1.5"
                                style={{
                                  backgroundColor: p.card,
                                  borderColor: p.border,
                                }}
                              >
                                <div
                                  className="h-2 w-8 rounded-sm"
                                  style={{ backgroundColor: p.muted }}
                                />
                              </div>
                              <div
                                className="rounded-md border p-1.5"
                                style={{
                                  backgroundColor: p.card,
                                  borderColor: p.border,
                                }}
                              >
                                <div
                                  className="h-2 w-8 rounded-sm"
                                  style={{ backgroundColor: p.muted }}
                                />
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                      <div className="p-3.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <Icon className="h-3.5 w-3.5 text-primary" />
                            <span className="text-sm font-semibold text-foreground">
                              {item.name}
                            </span>
                            <span className="text-[11px] text-muted-foreground">
                              · {item.subtitle}
                            </span>
                          </div>
                          {active && (
                            <Badge variant="info" className="gap-0.5 text-[10px]">
                              <Check className="h-2.5 w-2.5" />
                              使用中
                            </Badge>
                          )}
                        </div>
                        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                          {item.desc}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 3. 数据与同步 */}
          {tab === "sync" && (
            <Card>
              <CardHeader>
                <CardTitle>配置导入导出与 iCloud 同步</CardTitle>
                <CardDescription>
                  换新 Mac 时一键恢复全部软件清单、分组与 Dock 布局
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="outline" onClick={handleExport}>
                    <FileDown className="h-3.5 w-3.5" />
                    导出 JSON 配置
                  </Button>
                  <Button size="sm" variant="outline" onClick={handleImport}>
                    <FileUp className="h-3.5 w-3.5" />
                    导入 JSON 配置
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={syncBusy}
                    onClick={handleReset}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    恢复默认清单
                  </Button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3.5">
                  <div>
                    <div className="flex items-center gap-2 text-sm font-medium">
                      <span>iCloud Drive 云端同步</span>
                      <Badge
                        variant={env?.icloud_available ? "success" : "secondary"}
                      >
                        {env?.icloud_available
                          ? "已检测到 iCloud"
                          : "未开启 iCloud Drive"}
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      无需登录额外账号，直接通过 macOS 原生 iCloud Drive 在多台 Mac 间同步清单
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!env?.icloud_available || syncBusy}
                      onClick={() => handleIcloudSync("pull")}
                    >
                      <CloudDownload className="h-3.5 w-3.5" />
                      从 iCloud 拉取
                    </Button>
                    <Button
                      size="sm"
                      disabled={!env?.icloud_available || syncBusy}
                      onClick={() => handleIcloudSync("push")}
                    >
                      <CloudUpload className="h-3.5 w-3.5" />
                      上传到 iCloud
                    </Button>
                  </div>
                </div>

                {/* Google Drive 本机挂载同步 */}
                <div className="space-y-3 rounded-lg border border-border bg-muted/40 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 text-sm font-medium">
                        <HardDrive className="h-4 w-4 text-primary" />
                        <span>Google Drive 本机同步</span>
                        <Badge
                          variant={
                            googleDrives.length > 0 ? "success" : "secondary"
                          }
                        >
                          {googleDrives.length > 0
                            ? `已检测到 ${googleDrives.length} 个挂载目录`
                            : "未检测到 Google Drive 挂载"}
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        通过本机 Google Drive 桌面端目录（~/Library/CloudStorage/GoogleDrive-*）同步软件清单，不含敏感账号密钥
                      </p>
                    </div>
                  </div>
                  {googleDrives.map((drive) => (
                    <div
                      key={drive.my_drive_path}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-foreground">
                          {drive.email}
                        </div>
                        <div className="truncate text-[11px] text-muted-foreground">
                          {drive.openbox_profile_exists
                            ? "云端已有 OpenBox/profile.json"
                            : "尚无 OpenBox 备份"}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!drive.openbox_profile_exists || syncBusy}
                          onClick={() => handleGoogleDriveSync(drive, "pull")}
                        >
                          <CloudDownload className="h-3.5 w-3.5" />
                          拉取
                        </Button>
                        <Button
                          size="sm"
                          disabled={syncBusy || !profile}
                          onClick={() => handleGoogleDriveSync(drive, "push")}
                        >
                          <CloudUpload className="h-3.5 w-3.5" />
                          上传
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
