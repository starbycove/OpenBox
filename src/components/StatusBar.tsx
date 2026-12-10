import { navLabel } from "@/lib/nav";
import { cn } from "@/lib/utils";
import type {
  EnvStatus,
  LanServerStatus,
  NavTab,
  ProxyConfig,
  UpdateCheckResult,
  WingetStatus,
} from "@/types";

interface StatusBarProps {
  activeTab: NavTab;
  env: EnvStatus | null;
  proxyConfig?: ProxyConfig | null;
  lanServerStatus?: LanServerStatus | null;
  updateInfo: UpdateCheckResult | null;
  activeTaskCount?: number;
  installedCount: number;
  totalAppsCount: number;
  onSelectTab: (tab: NavTab) => void;
  onOpenActivity?: () => void;
  platform?: string | null;
  winget?: WingetStatus | null;
}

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
  installedCount,
  onSelectTab,
  platform,
  winget,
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
    <footer className="flex h-7 shrink-0 items-center justify-between gap-3 border-t border-sidebar-border bg-background px-[22px] text-[11px] text-muted-foreground select-none">
      {/* Left: Breadcrumb */}
      <div className="flex shrink-0 items-center gap-1">
        <span className="font-medium text-foreground/80">{navLabel(activeTab)}</span>
      </div>

      {/* Center: Responsive Environment & Status Telemetry */}
      <div className="flex min-w-0 items-center justify-center gap-2 overflow-hidden whitespace-nowrap">
        {platform === "windows" ? (
          <>
            <button
              type="button"
              onClick={() => onSelectTab("env")}
              className="flex items-center gap-1 hover:text-foreground cursor-pointer"
            >
              <span
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  winget?.installed && winget.sources_available ? "bg-emerald-500" : "bg-amber-500"
                )}
              />
              <span>
                {winget?.installed
                  ? winget.sources_available
                    ? "winget 就绪"
                    : "winget 源不可用"
                  : "未装 winget"}
              </span>
            </button>
            <span className="hidden opacity-35 md:inline">·</span>
            <button
              type="button"
              onClick={() => onSelectTab("env")}
              className="hidden hover:text-foreground md:inline cursor-pointer"
            >
              {winget?.version ? `v${winget.version}` : "winget"}
            </button>
            <span className="opacity-35">·</span>
            <button
              type="button"
              onClick={() => onSelectTab("queue")}
              className="hover:text-foreground cursor-pointer"
            >
              安装队列
            </button>
            {proxyConfig?.enabled && proxyConfig.url && (
              <>
                <span className="opacity-35">·</span>
                <button
                  type="button"
                  onClick={() => onSelectTab("proxy")}
                  title={`应用内下载加速：${proxyConfig.url}`}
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
                  title={`局域网服务运行中：${lanServerStatus.primary_url || `:${lanServerStatus.port}`}`}
                  className="flex items-center gap-1 text-emerald-600 hover:underline dark:text-emerald-400 cursor-pointer"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  <span>服务 :{lanServerStatus.port}</span>
                </button>
              </>
            )}
          </>
        ) : (
        <>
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
              title={`当前局域网加速通道：${proxyConfig.url}`}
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
              title={`局域网服务运行中：${lanServerStatus.primary_url || `:${lanServerStatus.port}`}`}
              className="flex items-center gap-1 text-emerald-600 hover:underline dark:text-emerald-400 cursor-pointer"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              <span>服务 :{lanServerStatus.port}</span>
            </button>
          </>
        )}
        </>
        )}
      </div>

      {/* Right: Version */}
      <div className="flex shrink-0 items-center gap-2.5">
        <span className="font-mono text-[10.5px] opacity-75">
          v{updateInfo?.current_version || __APP_VERSION__}
        </span>
      </div>
    </footer>
  );
}
