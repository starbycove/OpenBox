import {
  ArrowUpRight,
  BookOpen,
  Compass,
  Cpu,
  Download,
  KeyRound,
  LayoutGrid,
  Moon,
  Package,
  Search,
  Server,
  Settings,
  SlidersHorizontal,
  Sun,
  Wifi,
} from "lucide-react";
import { api } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import type {
  EnvStatus,
  LanServerStatus,
  NavTab,
  ProxyConfig,
  SelfUpdateProgressEvent,
  ThemeMode,
  UpdateCheckResult,
} from "@/types";

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  env: EnvStatus | null;
  proxyConfig?: ProxyConfig | null;
  lanServerStatus?: LanServerStatus | null;
  updateInfo: UpdateCheckResult | null;
  selfUpdateState?: SelfUpdateProgressEvent | null;
  selfUpdating?: boolean;
  onSelfUpdate?: () => void;
  activeTaskCount: number;
  installedCount: number;
  totalAppsCount: number;
  googleAccountCount?: number;
  googleUnreadCount?: number;
  theme: ThemeMode;
  onChangeTheme: (theme: ThemeMode) => void;
  onOpenCommandPalette?: () => void;
}

interface NavGroupConfig {
  id: string;
  label: string;
  items: { id: NavTab; label: string; icon: typeof Package }[];
}

const NAV_GROUPS: NavGroupConfig[] = [
  {
    id: "apps",
    label: "软件中心",
    items: [
      { id: "discover", label: "发现应用", icon: Compass },
      { id: "apps", label: "已装应用", icon: Package },
      { id: "queue", label: "任务队列", icon: Download },
    ],
  },
  {
    id: "tools",
    label: "效率工具",
    items: [
      { id: "google_accounts", label: "Google 账号", icon: KeyRound },
      { id: "dock", label: "Dock 整理", icon: LayoutGrid },
      { id: "proxy", label: "下载加速", icon: Wifi },
      { id: "lan_server", label: "文件共享", icon: Server },
    ],
  },
  {
    id: "system",
    label: "系统与环境",
    items: [
      { id: "env", label: "本机环境", icon: Cpu },
      { id: "tweaks", label: "快捷调优", icon: SlidersHorizontal },
      { id: "settings", label: "偏好设置", icon: Settings },
    ],
  },
];

export function Sidebar({
  activeTab,
  onSelectTab,
  proxyConfig,
  lanServerStatus,
  updateInfo,
  selfUpdateState,
  selfUpdating = false,
  onSelfUpdate,
  activeTaskCount,
  installedCount,
  googleAccountCount = 0,
  googleUnreadCount = 0,
  theme,
  onChangeTheme,
  onOpenCommandPalette,
}: SidebarProps) {
  return (
    <aside className="flex h-full w-[228px] shrink-0 flex-col border-r border-sidebar-border/90 bg-sidebar text-sidebar-foreground select-none">
      {/* Brand */}
      <div className="flex items-center gap-2.5 px-4 pt-4 pb-2.5">
        <img
          src="/app-icon.png"
          alt="Open Box"
          draggable={false}
          className="h-9 w-9 shrink-0 rounded-xl object-contain shadow-2xs"
        />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-semibold tracking-tight">
            Open Box
          </h1>
          <p className="truncate text-[11px] text-muted-foreground">
            macOS 软件中心
          </p>
        </div>
        <ThemeCycleButton theme={theme} onChangeTheme={onChangeTheme} />
      </div>

      {/* Global Command Palette Trigger */}
      {onOpenCommandPalette && (
        <div className="px-3 pb-2">
          <button
            type="button"
            onClick={onOpenCommandPalette}
            className="flex w-full items-center justify-between rounded-xl border border-border/80 bg-muted/45 px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:border-border hover:bg-muted/80 hover:text-foreground cursor-pointer"
          >
            <span className="flex items-center gap-1.5">
              <Search className="h-3.5 w-3.5" />
              <span>快速跳转...</span>
            </span>
            <kbd className="rounded border border-border/80 bg-card px-1.5 py-0.2 font-mono text-[10px] text-muted-foreground">
              ⌘K
            </kbd>
          </button>
        </div>
      )}

      {/* Flat macOS-style Navigation Groups */}
      <nav className="flex-1 space-y-1.5 overflow-y-auto py-1.5">
        {NAV_GROUPS.map((group) => (
          <SidebarGroup key={group.id}>
            <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <SidebarMenuItem key={item.id}>
                      <SidebarMenuButton
                        isActive={active}
                        onClick={() => onSelectTab(item.id)}
                      >
                        <Icon
                          className={cn(
                            "h-4 w-4 shrink-0",
                            active ? "text-primary" : "text-muted-foreground"
                          )}
                        />
                        <span className="flex-1 text-left">{item.label}</span>
                        {item.id === "proxy" &&
                          proxyConfig?.enabled &&
                          proxyConfig.url && (
                            <span
                              title={`已启用局域网加速 ${proxyConfig.url}`}
                              className="h-2 w-2 rounded-full bg-emerald-500"
                            />
                          )}
                        {item.id === "lan_server" &&
                          lanServerStatus?.running && (
                            <span
                              title={`局域网服务运行中 :${lanServerStatus.port}`}
                              className="h-2 w-2 rounded-full bg-emerald-500"
                            />
                          )}
                        {item.id === "apps" && installedCount > 0 && (
                          <SidebarMenuBadge>{installedCount}</SidebarMenuBadge>
                        )}
                        {item.id === "google_accounts" &&
                          (googleUnreadCount > 0 ? (
                            <Badge variant="info">{googleUnreadCount}</Badge>
                          ) : googleAccountCount > 0 ? (
                            <SidebarMenuBadge>{googleAccountCount}</SidebarMenuBadge>
                          ) : null)}
                        {item.id === "queue" && activeTaskCount > 0 && (
                          <Badge variant="info">{activeTaskCount}</Badge>
                        )}
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </nav>

      {/* Footer: only shown when a new version is available */}
      {updateInfo?.has_update && (
        <div className="border-t border-sidebar-border/90 p-3">
          {selfUpdating ? (
            <div className="space-y-1.5 rounded-lg border border-primary/25 bg-primary/8 px-3 py-2 text-xs text-primary">
              <div className="flex items-center justify-between font-medium">
                <span>正在更新 v{updateInfo.latest_version}</span>
                <span className="tabular-nums">{selfUpdateState?.progress ?? 0}%</span>
              </div>
              <Progress value={selfUpdateState?.progress ?? 0} className="h-1" />
              <div className="truncate text-[10.5px] opacity-85">
                {selfUpdateState?.message || "正在准备更新..."}
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() =>
                updateInfo.download_url && onSelfUpdate
                  ? onSelfUpdate()
                  : api.openExternal(updateInfo.release_url)
              }
              className="flex w-full items-center justify-between rounded-lg border border-primary/25 bg-primary/8 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/12 cursor-pointer"
            >
              <span>
                {updateInfo.download_url
                  ? `一键更新 v${updateInfo.latest_version}`
                  : `发现新版 v${updateInfo.latest_version}`}
              </span>
              {updateInfo.download_url ? (
                <Download className="h-3.5 w-3.5" />
              ) : (
                <ArrowUpRight className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </div>
      )}
    </aside>
  );
}

const THEME_SEQUENCE: { mode: ThemeMode; label: string; icon: typeof Sun }[] = [
  { mode: "light", label: "浅色", icon: Sun },
  { mode: "dark", label: "深色", icon: Moon },
  { mode: "warm", label: "暖白", icon: BookOpen },
];

function ThemeCycleButton({
  theme,
  onChangeTheme,
}: {
  theme: ThemeMode;
  onChangeTheme: (theme: ThemeMode) => void;
}) {
  const idx = Math.max(
    0,
    THEME_SEQUENCE.findIndex((t) => t.mode === theme)
  );
  const current = THEME_SEQUENCE[idx];
  const next = THEME_SEQUENCE[(idx + 1) % THEME_SEQUENCE.length];
  const Icon = current.icon;
  return (
    <button
      type="button"
      onClick={() => onChangeTheme(next.mode)}
      title={`外观：${current.label} · 点击切换为${next.label}`}
      aria-label={`切换外观主题，当前${current.label}`}
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground cursor-pointer"
    >
      <Icon className="h-3.5 w-3.5" />
    </button>
  );
}
