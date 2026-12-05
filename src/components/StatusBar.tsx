import { Activity, ChevronRight } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type {
  EnvStatus,
  LanServerStatus,
  NavTab,
  ProxyConfig,
  UpdateCheckResult,
} from "@/types";

interface StatusBarProps {
  activeTab: NavTab;
  env: EnvStatus | null;
  proxyConfig?: ProxyConfig | null;
  lanServerStatus?: LanServerStatus | null;
  updateInfo: UpdateCheckResult | null;
  activeTaskCount: number;
  installedCount: number;
  totalAppsCount: number;
  onSelectTab: (tab: NavTab) => void;
  onOpenActivity: () => void;
}

const TAB_LABELS: Record<NavTab, string> = {
  env: "本机环境",
  proxy: "下载加速",
  lan_server: "文件共享",
  discover: "发现应用",
  apps: "已装应用",
  dock: "Dock 整理",
  google_accounts: "Google 账号",
  tweaks: "快捷调优",
  theme: "主题",
  settings: "偏好设置",
  queue: "任务队列",
};

const MIRROR_LABELS: Record<string, string> = {
  tsinghua: "清华源",
  ustc: "中科大源",
  aliyun: "阿里云源",
  official: "官方源",
};

export function StatusBar({
  activeTab,
  env,
  proxyConfig,
  lanServerStatus,
  updateInfo,
  activeTaskCount,
  installedCount,
  onSelectTab,
  onOpenActivity,
}: StatusBarProps) {
  const mirrorLabel =
    MIRROR_LABELS[env?.mirror_preset || "tsinghua"] || "清华源";
  const archLabel =
    env?.arch === "aarch64"
      ? "Apple Silicon (arm64)"
      : env?.arch === "x86_64"
      ? "Intel (x86_64)"
      : env?.arch || "macOS";

  return (
    <footer className="flex h-8 shrink-0 items-center justify-between gap-3 border-t border-sidebar-border/90 bg-sidebar/95 px-3.5 text-[11px] text-muted-foreground backdrop-blur-md select-none">
      {/* Left: Breadcrumb */}
      <div className="flex shrink-0 items-center gap-1">
        <span className="font-medium text-foreground/85">Open Box</span>
        <ChevronRight className="h-3 w-3 opacity-50" />
        <span className="text-foreground/75">{TAB_LABELS[activeTab]}</span>
      </div>

      {/* Center: Responsive Environment & Status Telemetry */}
      <div className="flex min-w-0 items-center justify-center gap-2 overflow-hidden whitespace-nowrap">
        <button
          type="button"
          onClick={() => onSelectTab("env")}
          className="flex items-center gap-1 hover:text-foreground cursor-pointer"
        >
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              env?.brew_installed ? "bg-emerald-500" : "bg-amber-500"
            )}
          />
          <span>{env?.brew_installed ? "Brew 就绪" : "未装 Brew"}</span>
        </button>

        <span className="hidden opacity-35 md:inline">·</span>

        <button
          type="button"
          onClick={() => onSelectTab("env")}
          className="hidden hover:text-foreground md:inline cursor-pointer"
        >
          {archLabel}
        </button>

        <span className="hidden opacity-35 lg:inline">·</span>

        <span className="hidden lg:inline">macOS {env?.macos_version || "—"}</span>

        <span className="opacity-35">·</span>

        <button
          type="button"
          onClick={() => onSelectTab("apps")}
          className="tabular-nums hover:text-foreground cursor-pointer"
        >
          本机已装 {installedCount}
        </button>

        <span className="opacity-35">·</span>

        <button
          type="button"
          onClick={() => onSelectTab("env")}
          className="hover:text-foreground cursor-pointer"
        >
          {mirrorLabel}
        </button>

        {proxyConfig?.enabled && proxyConfig.url && (
          <>
            <span className="opacity-35">·</span>
            <button
              type="button"
              onClick={() => onSelectTab("proxy")}
              title={`当前下载加速通道：${proxyConfig.url}`}
              className="flex items-center gap-1 text-emerald-600 hover:underline dark:text-emerald-400 cursor-pointer"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              <span className="max-w-[140px] truncate">
                加速 {proxyConfig.url.replace(/^https?:\/\/|^socks5:\/\//, "")}
              </span>
            </button>
          </>
        )}

        {lanServerStatus?.running && (
          <>
            <span className="opacity-35">·</span>
            <button
              type="button"
              onClick={() => onSelectTab("lan_server")}
              title={`局域网文件服务运行中：${lanServerStatus.primary_url || `:${lanServerStatus.port}`}`}
              className="flex items-center gap-1 text-emerald-600 hover:underline dark:text-emerald-400 cursor-pointer"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              <span>服务 :{lanServerStatus.port}</span>
            </button>
          </>
        )}
      </div>

      {/* Right: Activity Drawer Pill + Version */}
      <div className="flex shrink-0 items-center gap-2.5">
        <button
          type="button"
          onClick={onOpenActivity}
          title="打开实时任务面板"
          className={cn(
            "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition-colors cursor-pointer",
            activeTaskCount > 0
              ? "border-primary/30 bg-primary/10 text-primary hover:bg-primary/15"
              : "border-border/80 bg-card/70 text-muted-foreground hover:text-foreground"
          )}
        >
          {activeTaskCount > 0 ? (
            <>
              <Spinner className="h-2.5 w-2.5" />
              <span>实时任务 ({activeTaskCount})</span>
            </>
          ) : (
            <>
              <Activity className="h-3 w-3" />
              <span>实时任务</span>
            </>
          )}
        </button>

        <span className="font-mono text-[10.5px] opacity-75">
          v{updateInfo?.current_version || __APP_VERSION__}
        </span>
      </div>
    </footer>
  );
}
