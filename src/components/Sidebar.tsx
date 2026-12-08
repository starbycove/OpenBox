import {
  Activity,
  ArrowUpRight,
  BookOpen,
  Download,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  Sun,
} from "lucide-react";
import { api } from "@/api";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { NAV_GROUPS, navLabel, navShortcut } from "@/lib/nav";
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
  activeTaskProgress?: number;
  installedCount: number;
  totalAppsCount: number;
  googleAccountCount?: number;
  googleUnreadCount?: number;
  theme: ThemeMode;
  onChangeTheme: (theme: ThemeMode) => void;
  onOpenCommandPalette?: () => void;
  onOpenActivity?: () => void;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
}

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
  activeTaskProgress = 0,
  installedCount,
  googleAccountCount = 0,
  googleUnreadCount = 0,
  theme,
  onChangeTheme,
  onOpenCommandPalette,
  onOpenActivity,
  collapsed = false,
  onToggleCollapsed,
}: SidebarProps) {
  const badgeFor = (id: NavTab): { text?: string; tone: "muted" | "accent" | "live" } | null => {
    if (id === "proxy" && proxyConfig?.enabled && proxyConfig.url) return { tone: "live" };
    if (id === "lan_server" && lanServerStatus?.running) return { tone: "live" };
    if (id === "apps" && installedCount > 0) return { text: String(installedCount), tone: "muted" };
    if (id === "google_accounts") {
      if (googleUnreadCount > 0) return { text: String(googleUnreadCount), tone: "accent" };
      if (googleAccountCount > 0) return { text: String(googleAccountCount), tone: "muted" };
    }
    return null;
  };

  const settingsActive = activeTab === "settings";
  const settingsLabel = navLabel("settings");
  const settingsShortcut = navShortcut("settings");

  return (
    <aside
      className={cn(
        "sidebar-vibrancy flex h-full shrink-0 flex-col border-r border-sidebar-border text-sidebar-foreground select-none transition-[width] duration-200 ease-out",
        collapsed ? "w-[76px]" : "w-[236px]"
      )}
    >
      {/* Title-bar strip: room for the macOS traffic lights, drags the window. */}
      <div data-tauri-drag-region className="h-[38px] shrink-0" />

      {/* Lightweight OpenBox brand bar */}
      {collapsed ? (
        <div
          data-tauri-drag-region
          title="OpenBox"
          className="flex shrink-0 items-center justify-center px-3 pb-2.5"
        >
          <img
            src="/app-icon-64.png"
            alt="OpenBox"
            draggable={false}
            className="pointer-events-none h-[22px] w-[22px] shrink-0 rounded-[5px] object-contain"
          />
        </div>
      ) : (
        <div
          data-tauri-drag-region
          className="flex shrink-0 items-center gap-2 px-3.5 pb-2.5"
        >
          <img
            src="/app-icon-64.png"
            alt="OpenBox"
            draggable={false}
            className="pointer-events-none h-[22px] w-[22px] shrink-0 rounded-[5px] object-contain"
          />
          <span className="pointer-events-none truncate text-[13.5px] font-semibold tracking-tight text-sidebar-foreground">
            OpenBox
          </span>
          <span className="pointer-events-none ml-auto shrink-0 font-mono text-[10.5px] text-sidebar-foreground/45">
            v{updateInfo?.current_version || __APP_VERSION__}
          </span>
        </div>
      )}

      {/* Search / command palette */}
      {onOpenCommandPalette && (
        <div className={cn("pb-3", collapsed ? "px-3" : "px-3")}>
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title="搜索与快速跳转 (⌘K)"
            className={cn(
              "group flex h-8 w-full items-center gap-2 rounded-lg border border-sidebar-border bg-card/70 text-[12.5px] text-muted-foreground shadow-soft transition-colors hover:bg-card hover:text-foreground cursor-pointer",
              collapsed ? "justify-center px-0" : "px-2.5"
            )}
          >
            <Search className="h-3.5 w-3.5 shrink-0" />
            {!collapsed && (
              <>
                <span className="flex-1 text-left">搜索或跳转…</span>
                <kbd className="rounded-[5px] border border-border bg-muted px-1.5 font-sans text-[10px] font-medium text-muted-foreground">
                  ⌘K
                </kbd>
              </>
            )}
          </button>
        </div>
      )}

      {/* Navigation */}
      <nav className="flex-1 space-y-4 overflow-x-hidden overflow-y-auto px-3 pb-3">
        {NAV_GROUPS.map((group, groupIdx) => (
          <div key={group.id}>
            {collapsed ? (
              groupIdx > 0 ? (
                <div className="mx-auto mb-1.5 h-px w-6 bg-sidebar-border" />
              ) : null
            ) : (
              <div className="mb-1 px-2.5 text-[11px] font-medium tracking-wide text-sidebar-foreground/55">
                {group.label}
              </div>
            )}
            <ul className="flex flex-col gap-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                const badge = badgeFor(item.id);
                const shortcut = navShortcut(item.id);
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => onSelectTab(item.id)}
                      aria-current={active ? "page" : undefined}
                      title={
                        collapsed
                          ? `${group.label} · ${item.label}${shortcut ? `  ${shortcut}` : ""}`
                          : undefined
                      }
                      className={cn(
                        "group/nav relative flex h-8 w-full items-center gap-2.5 rounded-lg text-[13px] font-medium transition-colors outline-none cursor-pointer",
                        collapsed ? "justify-center px-0" : "px-2.5",
                        active
                          ? "bg-sidebar-active text-foreground shadow-soft"
                          : "text-sidebar-foreground/70 hover:bg-foreground/[0.05] hover:text-sidebar-foreground"
                      )}
                    >
                      <Icon
                        className={cn(
                          "h-[17px] w-[17px] shrink-0 transition-colors",
                          active ? "text-primary" : "text-sidebar-foreground/55 group-hover/nav:text-sidebar-foreground/80"
                        )}
                        strokeWidth={active ? 2.2 : 1.9}
                      />
                      {!collapsed && <span className="flex-1 truncate text-left">{item.label}</span>}

                      {/* Badge stays visible on hover without flickering */}
                      {badge && !collapsed && (
                        <span className="ml-auto shrink-0">
                          <NavBadge {...badge} />
                        </span>
                      )}
                      {badge && collapsed && (
                        <span
                          className={cn(
                            "absolute top-1 right-2 h-2 w-2 rounded-full ring-2 ring-sidebar",
                            badge.tone === "accent" ? "bg-primary" : badge.tone === "live" ? "bg-emerald-500" : "hidden"
                          )}
                        />
                      )}
                      {!badge && shortcut && !collapsed && (
                        <kbd className="ml-auto hidden shrink-0 font-sans text-[10.5px] font-medium text-muted-foreground/80 group-hover/nav:inline">
                          {shortcut}
                        </kbd>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* Update card */}
      {updateInfo?.has_update && (
        <div className="px-3 pb-2">
          {selfUpdating ? (
            <div className="space-y-1.5 rounded-xl border border-primary/25 bg-primary/8 px-3 py-2 text-xs text-primary" title={selfUpdateState?.message}>
              <div className="flex items-center justify-between font-medium">
                <span>{collapsed ? "更新中" : `正在更新 v${updateInfo.latest_version}`}</span>
                {!collapsed && <span className="tabular-nums">{selfUpdateState?.progress ?? 0}%</span>}
              </div>
              <Progress value={selfUpdateState?.progress ?? 0} className="h-1" />
            </div>
          ) : (
            <button
              type="button"
              title={`新版本 v${updateInfo.latest_version}`}
              onClick={() =>
                updateInfo.download_url && onSelfUpdate
                  ? onSelfUpdate()
                  : api.openExternal(updateInfo.release_url)
              }
              className={cn(
                "flex h-8 w-full items-center gap-2 rounded-lg bg-primary text-xs font-medium text-primary-foreground shadow-lift transition-colors hover:bg-primary/90 cursor-pointer",
                collapsed ? "justify-center" : "justify-between px-3"
              )}
            >
              {!collapsed && (
                <span>
                  {updateInfo.download_url ? "更新到" : "新版"} v{updateInfo.latest_version}
                </span>
              )}
              {updateInfo.download_url ? <Download className="h-3.5 w-3.5" /> : <ArrowUpRight className="h-3.5 w-3.5" />}
            </button>
          )}
        </div>
      )}

      {/* Footer: settings · live tasks · theme · collapse */}
      <div className="space-y-2 border-t border-sidebar-border px-3 py-2.5">
        <div className="flex flex-col gap-0.5">
          <button
            type="button"
            onClick={() => onSelectTab("settings")}
            aria-current={settingsActive ? "page" : undefined}
            title={
              collapsed
                ? `${settingsLabel}${settingsShortcut ? `  ${settingsShortcut}` : ""}`
                : undefined
            }
            className={cn(
              "group/nav relative flex h-8 w-full items-center gap-2.5 rounded-lg text-[13px] font-medium transition-colors outline-none cursor-pointer",
              collapsed ? "justify-center px-0" : "px-2.5",
              settingsActive
                ? "bg-sidebar-active text-foreground shadow-soft"
                : "text-sidebar-foreground/70 hover:bg-foreground/[0.05] hover:text-sidebar-foreground"
            )}
          >
            <Settings
              className={cn(
                "h-[17px] w-[17px] shrink-0 transition-colors",
                settingsActive
                  ? "text-primary"
                  : "text-sidebar-foreground/55 group-hover/nav:text-sidebar-foreground/80"
              )}
              strokeWidth={settingsActive ? 2.2 : 1.9}
            />
            {!collapsed && (
              <>
                <span className="flex-1 truncate text-left">{settingsLabel}</span>
                {settingsShortcut && (
                  <kbd className="ml-auto shrink-0 font-sans text-[10.5px] font-medium text-muted-foreground/75">
                    {settingsShortcut}
                  </kbd>
                )}
              </>
            )}
          </button>

          {onOpenActivity && (
            <button
              type="button"
              onClick={onOpenActivity}
              title={collapsed ? "实时任务  ⌘J" : "实时任务 (⌘J)"}
              className={cn(
                "relative flex h-8 w-full items-center gap-2.5 overflow-hidden rounded-lg text-[13px] font-medium transition-colors cursor-pointer",
                collapsed ? "justify-center px-0" : "px-2.5",
                activeTaskCount > 0
                  ? "bg-primary/10 text-primary hover:bg-primary/15"
                  : "text-sidebar-foreground/70 hover:bg-foreground/[0.05] hover:text-sidebar-foreground"
              )}
            >
              {activeTaskCount > 0 ? (
                <Spinner className="h-[17px] w-[17px] shrink-0" />
              ) : (
                <Activity className="h-[17px] w-[17px] shrink-0 text-sidebar-foreground/55" strokeWidth={1.9} />
              )}
              {!collapsed && (
                <>
                  <span className="flex-1 truncate text-left">
                    {activeTaskCount > 0 ? `${activeTaskCount} 个任务进行中` : "实时任务"}
                  </span>
                  <kbd className="ml-auto shrink-0 font-sans text-[10.5px] text-muted-foreground/75">⌘J</kbd>
                </>
              )}
              {activeTaskCount > 0 && (
                <span
                  className="absolute bottom-0 left-0 h-0.5 bg-primary transition-[width] duration-500"
                  style={{ width: `${Math.max(4, Math.min(100, activeTaskProgress))}%` }}
                />
              )}
            </button>
          )}
        </div>

        <div className={cn("flex items-center gap-1.5", collapsed && "flex-col")}>
          <ThemeSwitch theme={theme} onChangeTheme={onChangeTheme} collapsed={collapsed} />
          {onToggleCollapsed && (
            <button
              type="button"
              onClick={onToggleCollapsed}
              title={collapsed ? "展开侧栏 (⌘B)" : "收起侧栏 (⌘B)"}
              aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground cursor-pointer"
            >
              {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}

function NavBadge({ text, tone }: { text?: string; tone: "muted" | "accent" | "live" }) {
  if (tone === "live") {
    return (
      <span className="relative flex h-2 w-2">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
      </span>
    );
  }
  return (
    <span
      className={cn(
        "flex h-[18px] min-w-[20px] items-center justify-center rounded-full px-1.5 text-[10.5px] font-semibold tabular-nums",
        tone === "accent" ? "bg-primary text-primary-foreground" : "bg-foreground/[0.07] text-muted-foreground"
      )}
    >
      {text}
    </span>
  );
}

const THEMES: { mode: ThemeMode; label: string; icon: typeof Sun }[] = [
  { mode: "light", label: "浅色", icon: Sun },
  { mode: "dark", label: "深色", icon: Moon },
  { mode: "warm", label: "暖白", icon: BookOpen },
];

function ThemeSwitch({
  theme,
  onChangeTheme,
  collapsed,
}: {
  theme: ThemeMode;
  onChangeTheme: (theme: ThemeMode) => void;
  collapsed: boolean;
}) {
  if (collapsed) {
    const idx = Math.max(0, THEMES.findIndex((t) => t.mode === theme));
    const current = THEMES[idx];
    const next = THEMES[(idx + 1) % THEMES.length];
    const Icon = current.icon;
    return (
      <button
        type="button"
        onClick={() => onChangeTheme(next.mode)}
        title={`外观：${current.label}（点击切换为${next.label}）`}
        className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground cursor-pointer"
      >
        <Icon className="h-3.5 w-3.5" />
      </button>
    );
  }
  return (
    <div role="radiogroup" aria-label="外观主题" className="flex flex-1 items-center rounded-lg bg-foreground/[0.05] p-0.5">
      {THEMES.map((t) => {
        const Icon = t.icon;
        const active = theme === t.mode;
        return (
          <button
            key={t.mode}
            type="button"
            role="radio"
            aria-checked={active}
            title={t.label}
            onClick={() => onChangeTheme(t.mode)}
            className={cn(
              "flex h-6 flex-1 items-center justify-center rounded-md transition-all cursor-pointer",
              active ? "bg-sidebar-active text-foreground shadow-soft" : "text-muted-foreground hover:text-foreground"
            )}
          >
            <Icon className="h-3.5 w-3.5" />
          </button>
        );
      })}
    </div>
  );
}
