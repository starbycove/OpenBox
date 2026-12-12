import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Compass,
  CornerDownLeft,
  Cpu,
  HardDrive,
  Download,
  FolderCog,
  KeyRound,
  Moon,
  Mouse,
  Package,
  PanelBottom,
  QrCode,
  RefreshCw,
  Rocket,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  Wrench,
  Zap,
} from "lucide-react";
import type { DiscoverMode } from "@/pages/DiscoverPage";
import { NAV_ORDER, navLabel, navShortcut } from "@/lib/nav";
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
  windowsShell?: boolean;
  shortcutMod?: string;
  shortcutOrder?: readonly NavTab[];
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
  windowsShell = false,
  shortcutMod = "⌘",
  shortcutOrder,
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
    const shortcutFor = (tab: NavTab) =>
      navShortcut(tab, shortcutMod, shortcutOrder ?? NAV_ORDER);

    const commands: CommandItem[] = [
      {
        id: "nav-starter",
        shortcut: shortcutFor("starter"),
        group: "页面跳转",
        label: navLabel("starter"),
        subtitle: "初始装机清单 · 一键批量安装",
        keywords: "starter xinji qihang batch install 新机启航",
        icon: Rocket,
        badge: activeTab === "starter" ? "当前" : undefined,
        run: () => onSelectTab("starter"),
      },
      {
        id: "nav-discover",
        shortcut: shortcutFor("discover"),
        group: "页面跳转",
        label: navLabel("discover"),
        subtitle: "浏览精选软件、Homebrew 与 GitHub Releases",
        keywords: "discover faxian yingyong software store 发现应用",
        icon: Compass,
        badge: activeTab === "discover" ? "当前" : undefined,
        run: () => onSelectTab("discover"),
      },
      {
        id: "nav-discover-cn",
        group: "页面跳转",
        label: "发现 · 银河系 · 国内",
        subtitle: "国内高频 macOS 精选应用",
        keywords: "cn yinhexi china domestic 国内 银河系",
        icon: Compass,
        run: () => goDiscover("cn"),
      },
      {
        id: "nav-discover-global",
        group: "页面跳转",
        label: "发现 · 河外星系 · 海外",
        subtitle: "海外开发与效率工具精选",
        keywords: "global hewaixingxi overseas 海外 河外星系",
        icon: Compass,
        run: () => goDiscover("global"),
      },
      {
        id: "nav-discover-brew",
        group: "页面跳转",
        label: "发现 · Homebrew",
        subtitle: "实时搜索 Cask / Formula 软件包",
        keywords: "homebrew brew cask formula search",
        icon: Compass,
        run: () => goDiscover("brew"),
      },
      {
        id: "nav-discover-github",
        group: "页面跳转",
        label: "发现 · GitHub",
        subtitle: "输入 owner/repo 直接下载安装 DMG / PKG",
        keywords: "github release dmg pkg",
        icon: Compass,
        run: () => goDiscover("github"),
      },
      {
        id: "nav-apps",
        shortcut: shortcutFor("apps"),
        group: "页面跳转",
        label: navLabel("apps"),
        subtitle: "查看本机软件、检测更新与卸载",
        keywords: "apps wode yingyong yizhuang installed upgrade uninstall 我的应用 已装应用",
        icon: Package,
        badge: activeTab === "apps" ? "当前" : undefined,
        run: () => onSelectTab("apps"),
      },
      {
        id: "nav-proxy",
        shortcut: shortcutFor("proxy"),
        group: "页面跳转",
        label: navLabel("proxy"),
        subtitle: "扫描局域网代理并配置下载加速通道",
        keywords: "proxy daili jiasu xiazai network clash surge 代理加速 局域网加速 下载加速",
        icon: Zap,
        badge: activeTab === "proxy" ? "当前" : undefined,
        run: () => onSelectTab("proxy"),
      },
      {
        id: "nav-lan",
        shortcut: shortcutFor("lan_server"),
        group: "页面跳转",
        label: navLabel("lan_server"),
        subtitle: "局域网极速传文件、二维码访问与留言板",
        keywords: "lan server kuaichuan wenjian gongxiang qrcode share upload 局域网快传 局域网服务 文件共享",
        icon: QrCode,
        badge: activeTab === "lan_server" ? "当前" : undefined,
        run: () => onSelectTab("lan_server"),
      },
      {
        id: "nav-google",
        shortcut: shortcutFor("google_accounts"),
        group: "页面跳转",
        label: navLabel("google_accounts"),
        subtitle: "Chrome 多账号工作区、2FA 动态码与快捷入口",
        keywords: "google accounts gmail drive calendar gemini totp 2fa chrome",
        icon: KeyRound,
        badge: activeTab === "google_accounts" ? "当前" : undefined,
        run: () => onSelectTab("google_accounts"),
      },
      {
        id: "nav-dock",
        shortcut: shortcutFor("dock"),
        group: "页面跳转",
        label: navLabel("dock"),
        subtitle: "自定义 Dock 图标分组、备份与一键应用",
        keywords: "dock zhengli tubiao layout backup Dock 整理 图标整理",
        icon: PanelBottom,
        badge: activeTab === "dock" ? "当前" : undefined,
        run: () => onSelectTab("dock"),
      },
      {
        id: "nav-tweaks",
        shortcut: shortcutFor("tweaks"),
        group: "页面跳转",
        label: navLabel("tweaks"),
        subtitle: "鼠标滚轮方向、键盘连击、三指拖移、防休眠与菜单栏间距",
        keywords: "tweaks xitong tiaoyou jianshu pingmu mouse keyboard trackpad 系统调优 键鼠与屏幕 防休眠",
        icon: Mouse,
        badge: activeTab === "tweaks" ? "当前" : undefined,
        run: () => onSelectTab("tweaks"),
      },
      {
        id: "nav-tweaks-finder",
        shortcut: shortcutFor("tweaks_finder"),
        group: "页面跳转",
        label: navLabel("tweaks_finder"),
        subtitle: "显示隐藏文件与扩展名、路径栏、.DS_Store、Dock 自动隐藏",
        keywords: "finder dock fangda chengxuwu hidden files ds_store 系统调优 访达与程序坞",
        icon: FolderCog,
        badge: activeTab === "tweaks_finder" ? "当前" : undefined,
        run: () => onSelectTab("tweaks_finder"),
      },
      {
        id: "nav-tweaks-repair",
        shortcut: shortcutFor("tweaks_repair"),
        group: "页面跳转",
        label: navLabel("tweaks_repair"),
        subtitle: "Gatekeeper 一键修复「已损坏，无法打开」的应用",
        keywords: "repair gatekeeper quarantine xattr yingyong xiufu 已损坏 系统调优 应用修复",
        icon: Wrench,
        badge: activeTab === "tweaks_repair" ? "当前" : undefined,
        run: () => onSelectTab("tweaks_repair"),
      },
      {
        id: "nav-disk",
        shortcut: shortcutFor("disk"),
        group: "页面跳转",
        label: navLabel("disk"),
        subtitle: "看清硬盘被谁占用、和基线对比哪里变多了，并给出清理建议",
        keywords: "disk yingpan zhanyong cipan kongjian storage cleanup cache baseline history jixian 硬盘占用 磁盘空间 清理 基线 扫描记录",
        icon: HardDrive,
        badge: activeTab === "disk" ? "当前" : undefined,
        run: () => onSelectTab("disk"),
      },
      {
        id: "nav-env",
        shortcut: shortcutFor("env"),
        group: "页面跳转",
        label: navLabel("env"),
        subtitle: "检测 Homebrew、镜像源、macOS 版本与目录",
        keywords: "env benji huanjing homebrew mirror 本机环境",
        icon: Cpu,
        badge: activeTab === "env" ? "当前" : undefined,
        run: () => onSelectTab("env"),
      },
      {
        id: "nav-settings",
        shortcut: shortcutFor("settings"),
        group: "页面跳转",
        label: navLabel("settings"),
        subtitle: "并发数、配置导入导出、iCloud 同步与检查更新",
        keywords: "settings pianhao shezhi icloud update 偏好设置 设置",
        icon: Settings,
        badge: activeTab === "settings" ? "当前" : undefined,
        run: () => onSelectTab("settings"),
      },
      {
        id: "nav-queue",
        shortcut: shortcutFor("queue"),
        group: "页面跳转",
        label: navLabel("queue"),
        subtitle: "管理安装、升级与卸载进度及日志",
        keywords: "queue anzhuang duilie renwu tasks logs 安装队列 任务队列",
        icon: Download,
        badge: activeTab === "queue" ? "当前" : undefined,
        run: () => onSelectTab("queue"),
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
    const visible = windowsShell
      ? commands.filter((item) =>
          [
            "nav-starter",
            "nav-discover",
            "nav-apps",
            "nav-proxy",
            "nav-lan",
            "nav-google",
            "nav-env",
            "nav-settings",
            "nav-queue",
            "act-theme-light",
            "act-theme-dark",
            "act-activity",
          ].includes(item.id)
        )
      : commands;
    return visible.map((item) => {
      if (!windowsShell) return item;
      if (item.id === "nav-starter") return { ...item, subtitle: "从新机启航映射到 winget 的精选软件" };
      if (item.id === "nav-discover") return { ...item, subtitle: "用 winget 搜索并安装软件" };
      if (item.id === "nav-apps") {
        return { ...item, label: "已安装", subtitle: "用 winget list 查看、升级或卸载" };
      }
      if (item.id === "nav-proxy") {
        return { ...item, subtitle: "只给应用内的 winget 下载加速，不改 Windows 系统代理" };
      }
      if (item.id === "nav-lan") {
        return { ...item, subtitle: "在这台 Windows 上启动局域网传文件" };
      }
      if (item.id === "nav-google") {
        return { ...item, subtitle: "Chrome 配置、2FA、Gmail 验证码和日历" };
      }
      if (item.id === "nav-settings") {
        return { ...item, subtitle: "登录自启、主题和安装并发" };
      }
      if (item.id === "nav-env") return { ...item, subtitle: "检测 winget、版本和软件源" };
      if (item.id === "nav-queue") return { ...item, subtitle: "查看安装进度、失败和重试" };
      if (item.id === "act-theme-light") return { ...item, subtitle: "明亮清爽的浅色界面" };
      return item;
    });
  }, [
    activeTab,
    onChangeTheme,
    onOpenActivity,
    onOpenFullDiskAccess,
    onRefreshScan,
    onSelectDiscoverMode,
    onSelectTab,
    shortcutMod,
    shortcutOrder,
    theme,
    windowsShell,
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
          <span>{shortcutMod}B 侧栏 · {shortcutMod}J 任务 · / 搜索</span>
        </div>
      </div>
    </div>
  );
}
