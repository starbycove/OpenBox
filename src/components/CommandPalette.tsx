import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  BookOpen,
  Compass,
  CornerDownLeft,
  Cpu,
  Download,
  KeyRound,
  LayoutGrid,
  Moon,
  Package,
  RefreshCw,
  Rocket,
  Search,
  Server,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Wifi,
} from "lucide-react";
import type { DiscoverMode } from "@/pages/DiscoverPage";
import { navShortcut } from "@/lib/nav";
import { cn } from "@/lib/utils";
import type { NavTab, ThemeMode } from "@/types";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  onSelectDiscoverMode: (mode: DiscoverMode) => void;
  theme: ThemeMode;
  onChangeTheme: (theme: ThemeMode) => void;
  onRefreshScan: () => void;
  onOpenActivity: () => void;
  onOpenFullDiskAccess: () => void;
}

interface CommandItem {
  id: string;
  group: "页面跳转" | "快捷操作";
  label: string;
  subtitle: string;
  keywords: string;
  icon: typeof Compass;
  badge?: string;
  shortcut?: string | null;
  run: () => void;
}

/**
 * Raycast-style global command palette triggered via Cmd+K / Ctrl+K.
 */
export function CommandPalette({
  open,
  onClose,
  activeTab,
  onSelectTab,
  onSelectDiscoverMode,
  theme,
  onChangeTheme,
  onRefreshScan,
  onOpenActivity,
  onOpenFullDiskAccess,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const items = useMemo<CommandItem[]>(() => {
    const goDiscover = (mode: DiscoverMode) => {
      onSelectDiscoverMode(mode);
      onSelectTab("discover");
    };

    return [
      {
        id: "nav-discover",
        shortcut: navShortcut("discover"),
        group: "页面跳转",
        label: "发现应用",
        subtitle: "浏览精选软件、Homebrew 与 GitHub Releases",
        keywords: "discover faxian yingyong software store",
        icon: Compass,
        badge: activeTab === "discover" ? "当前" : undefined,
        run: () => onSelectTab("discover"),
      },
      {
        id: "nav-starter",
        group: "页面跳转",
        label: "新机启航",
        subtitle: "初始装机清单 · 一键批量安装",
        keywords: "starter xinji qihang batch install",
        icon: Rocket,
        run: () => goDiscover("starter"),
      },
      {
        id: "nav-discover-cn",
        group: "页面跳转",
        label: "发现 · 银河系（国区常用）",
        subtitle: "国区高频 macOS 精选应用",
        keywords: "cn yinhexi china domestic",
        icon: Compass,
        run: () => goDiscover("cn"),
      },
      {
        id: "nav-discover-global",
        group: "页面跳转",
        label: "发现 · 河外星系（外区常用）",
        subtitle: "海外开发与效率工具精选",
        keywords: "global hewaixingxi overseas",
        icon: Compass,
        run: () => goDiscover("global"),
      },
      {
        id: "nav-discover-brew",
        group: "页面跳转",
        label: "发现 · Homebrew 全量库",
        subtitle: "实时搜索 Cask / Formula 软件包",
        keywords: "homebrew brew cask formula search",
        icon: Compass,
        run: () => goDiscover("brew"),
      },
      {
        id: "nav-discover-github",
        group: "页面跳转",
        label: "发现 · GitHub Releases",
        subtitle: "输入 owner/repo 直接下载安装 DMG / PKG",
        keywords: "github release dmg pkg",
        icon: Compass,
        run: () => goDiscover("github"),
      },
      {
        id: "nav-apps",
        shortcut: navShortcut("apps"),
        group: "页面跳转",
        label: "已装应用",
        subtitle: "查看本机软件、检测更新与卸载",
        keywords: "apps yizhuang installed upgrade uninstall",
        icon: Package,
        badge: activeTab === "apps" ? "当前" : undefined,
        run: () => onSelectTab("apps"),
      },
      {
        id: "nav-queue",
        shortcut: navShortcut("queue"),
        group: "页面跳转",
        label: "任务队列",
        subtitle: "管理安装、升级与卸载进度及日志",
        keywords: "queue renwu duilie tasks logs",
        icon: Download,
        badge: activeTab === "queue" ? "当前" : undefined,
        run: () => onSelectTab("queue"),
      },
      {
        id: "nav-google",
        shortcut: navShortcut("google_accounts"),
        group: "页面跳转",
        label: "Google 账号",
        subtitle: "Chrome 多账号工作区、2FA 动态码与快捷入口",
        keywords: "google accounts gmail drive calendar gemini totp 2fa chrome",
        icon: KeyRound,
        badge: activeTab === "google_accounts" ? "当前" : undefined,
        run: () => onSelectTab("google_accounts"),
      },
      {
        id: "nav-dock",
        shortcut: navShortcut("dock"),
        group: "页面跳转",
        label: "Dock 整理",
        subtitle: "自定义 Dock 图标分组、备份与一键应用",
        keywords: "dock zhengli layout backup",
        icon: LayoutGrid,
        badge: activeTab === "dock" ? "当前" : undefined,
        run: () => onSelectTab("dock"),
      },
      {
        id: "nav-proxy",
        shortcut: navShortcut("proxy"),
        group: "页面跳转",
        label: "下载加速",
        subtitle: "扫描局域网代理并配置下载加速通道",
        keywords: "proxy xiazai jiasu network clash surge",
        icon: Wifi,
        badge: activeTab === "proxy" ? "当前" : undefined,
        run: () => onSelectTab("proxy"),
      },
      {
        id: "nav-lan",
        shortcut: navShortcut("lan_server"),
        group: "页面跳转",
        label: "文件共享",
        subtitle: "局域网极速传文件、二维码访问与留言板",
        keywords: "lan server wenjian gongxiang share upload",
        icon: Server,
        badge: activeTab === "lan_server" ? "当前" : undefined,
        run: () => onSelectTab("lan_server"),
      },
      {
        id: "nav-env",
        shortcut: navShortcut("env"),
        group: "页面跳转",
        label: "本机环境",
        subtitle: "检测 Homebrew、镜像源、macOS 版本与目录",
        keywords: "env benji huanjing homebrew mirror",
        icon: Cpu,
        badge: activeTab === "env" ? "当前" : undefined,
        run: () => onSelectTab("env"),
      },
      {
        id: "nav-tweaks",
        shortcut: navShortcut("tweaks"),
        group: "页面跳转",
        label: "快捷调优",
        subtitle: "macOS 系统手感、Finder 与 Dock 实用开关",
        keywords: "tweaks kuaijie tiaoyou macos finder dock",
        icon: SlidersHorizontal,
        badge: activeTab === "tweaks" ? "当前" : undefined,
        run: () => onSelectTab("tweaks"),
      },
      {
        id: "nav-settings",
        shortcut: navShortcut("settings"),
        group: "页面跳转",
        label: "偏好设置",
        subtitle: "并发数、配置导入导出、iCloud 同步与检查更新",
        keywords: "settings pianhao shezhi icloud update",
        icon: Settings,
        badge: activeTab === "settings" ? "当前" : undefined,
        run: () => onSelectTab("settings"),
      },
      {
        id: "act-theme-light",
        group: "快捷操作",
        label: "切换为浅色主题",
        subtitle: "明亮清爽的 macOS 默认浅色界面",
        keywords: "theme light qianse appearance",
        icon: Sun,
        badge: theme === "light" ? "已启用" : undefined,
        run: () => onChangeTheme("light"),
      },
      {
        id: "act-theme-dark",
        group: "快捷操作",
        label: "切换为深色主题",
        subtitle: "夜间护眼深邃暗色外观",
        keywords: "theme dark shense night appearance",
        icon: Moon,
        badge: theme === "dark" ? "已启用" : undefined,
        run: () => onChangeTheme("dark"),
      },
      {
        id: "act-theme-warm",
        group: "快捷操作",
        label: "切换为暖白主题",
        subtitle: "纸张质感柔和暖白护眼外观",
        keywords: "theme warm nuanbai paper appearance",
        icon: BookOpen,
        badge: theme === "warm" ? "已启用" : undefined,
        run: () => onChangeTheme("warm"),
      },
      {
        id: "act-rescan",
        group: "快捷操作",
        label: "重新扫描本机应用",
        subtitle: "刷新本地已安装软件及 Brew 更新状态",
        keywords: "scan refresh rescan saomiao shuaxin",
        icon: RefreshCw,
        run: onRefreshScan,
      },
      {
        id: "act-activity",
        group: "快捷操作",
        label: "打开实时任务抽屉",
        subtitle: "查看当前运行与排队的安装任务",
        keywords: "activity tasks drawer shishi renwu",
        icon: Activity,
        run: onOpenActivity,
      },
      {
        id: "act-fda",
        group: "快捷操作",
        label: "打开 macOS 完全磁盘访问权限",
        subtitle: "修复扫描 Chrome 资料时的权限拦截提示",
        keywords: "full disk access permission chrome privacy tcc",
        icon: ShieldCheck,
        run: onOpenFullDiskAccess,
      },
    ];
  }, [
    activeTab,
    onChangeTheme,
    onOpenActivity,
    onOpenFullDiskAccess,
    onRefreshScan,
    onSelectDiscoverMode,
    onSelectTab,
    theme,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    const terms = q.split(/\s+/).filter(Boolean);
    return items.filter((item) => {
      const hay = `${item.label} ${item.subtitle} ${item.keywords} ${item.group}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [items, query]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setSelectedIndex(0);
      const timer = window.setTimeout(() => inputRef.current?.focus(), 10);
      return () => window.clearTimeout(timer);
    }
  }, [open]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    const el = itemRefs.current[selectedIndex];
    el?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  if (!open) return null;

  const executeItem = (item: CommandItem | undefined) => {
    if (!item) return;
    item.run();
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filtered.length > 0) {
        setSelectedIndex((prev) => (prev + 1) % filtered.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filtered.length > 0) {
        setSelectedIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      executeItem(filtered[selectedIndex]);
    }
  };

  let lastGroup: string | null = null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/20 px-4 pt-[13vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={handleKeyDown}
    >
      <div className="animate-sb-scale-in shadow-float w-full max-w-xl overflow-hidden rounded-2xl bg-popover/95 backdrop-blur-xl">
        {/* Search Input */}
        <div className="flex items-center gap-2.5 border-b border-border/80 px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索页面、功能或快捷操作..."
            className="w-full bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          <kbd className="shrink-0 rounded-md border border-border bg-muted/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
            ESC
          </kbd>
        </div>

        {/* Results */}
        <div className="max-h-[340px] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted-foreground">
              没有匹配「{query}」的功能或操作
            </div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const isSelected = idx === selectedIndex;
              const showGroup = item.group !== lastGroup;
              lastGroup = item.group;

              return (
                <div key={item.id}>
                  {showGroup && (
                    <div className="px-2.5 pt-2 pb-1 text-[10.5px] font-medium tracking-wide text-muted-foreground/75">
                      {item.group}
                    </div>
                  )}
                  <button
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => executeItem(item)}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors cursor-pointer",
                      isSelected
                        ? "bg-primary/12 text-foreground"
                        : "text-foreground/85 hover:bg-muted/60"
                    )}
                  >
                    <div
                      className={cn(
                        "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border",
                        isSelected
                          ? "border-primary/25 bg-primary/15 text-primary"
                          : "border-border/80 bg-muted/45 text-muted-foreground"
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-medium">
                          {item.label}
                        </span>
                        {item.badge && (
                          <span className="rounded-full bg-primary/12 px-1.5 py-0.2 text-[10px] font-medium text-primary">
                            {item.badge}
                          </span>
                        )}
                      </div>
                      <div className="truncate text-[11px] text-muted-foreground">
                        {item.subtitle}
                      </div>
                    </div>
                    {item.shortcut && (
                      <kbd className="shrink-0 font-sans text-[11px] text-muted-foreground">
                        {item.shortcut}
                      </kbd>
                    )}
                    {isSelected && (
                      <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-primary/80" />
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Footer Hints */}
        <div className="flex items-center justify-between border-t border-border/80 bg-muted/25 px-4 py-2 text-[10.5px] text-muted-foreground">
          <span>↑↓ 选择 · ↵ 确认 · Esc 关闭</span>
          <span>⌘B 侧栏 · ⌘J 任务 · / 搜索</span>
        </div>
      </div>
    </div>
  );
}
