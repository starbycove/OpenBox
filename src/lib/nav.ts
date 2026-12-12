import {
  Compass,
  Cpu,
  HardDrive,
  FolderCog,
  KeyRound,
  ListOrdered,
  Package,
  PanelBottom,
  QrCode,
  Mouse,
  Rocket,
  Wrench,
  Zap,
} from "lucide-react";
import type { NavTab } from "@/types";

export interface NavItem {
  id: NavTab;
  label: string;
  icon: typeof Package;
}

export interface NavGroup {
  id: string;
  label: string;
  items: NavItem[];
}

export const NAV_LABELS: Record<NavTab, string> = {
  starter: "新机启航",
  discover: "发现应用",
  apps: "我的应用",
  proxy: "局域网加速",
  lan_server: "局域网服务",
  google_accounts: "Google 账号",
  dock: "Dock 整理",
  tweaks: "键鼠与屏幕",
  tweaks_finder: "访达与程序坞",
  tweaks_repair: "应用修复",
  disk: "硬盘占用",
  env: "本机环境",
  settings: "设置",
  queue: "安装队列",
};

export function navLabel(tab: NavTab): string {
  return NAV_LABELS[tab];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    id: "account",
    label: "账号管理",
    items: [{ id: "google_accounts", label: NAV_LABELS.google_accounts, icon: KeyRound }],
  },
  {
    id: "software",
    label: "软件中心",
    items: [
      { id: "starter", label: NAV_LABELS.starter, icon: Rocket },
      { id: "discover", label: NAV_LABELS.discover, icon: Compass },
      { id: "apps", label: NAV_LABELS.apps, icon: Package },
      { id: "dock", label: NAV_LABELS.dock, icon: PanelBottom },
    ],
  },
  {
    id: "lan",
    label: "局域网",
    items: [
      { id: "proxy", label: NAV_LABELS.proxy, icon: Zap },
      { id: "lan_server", label: NAV_LABELS.lan_server, icon: QrCode },
    ],
  },
  {
    id: "tools",
    label: "工具",
    items: [
      { id: "env", label: NAV_LABELS.env, icon: Cpu },
      { id: "tweaks", label: NAV_LABELS.tweaks, icon: Mouse },
      { id: "tweaks_finder", label: NAV_LABELS.tweaks_finder, icon: FolderCog },
      { id: "tweaks_repair", label: NAV_LABELS.tweaks_repair, icon: Wrench },
      { id: "disk", label: NAV_LABELS.disk, icon: HardDrive },
    ],
  },
];

/** Flat nav order; the nine primary items map to ⌘1…⌘9. */
export const NAV_ORDER: NavTab[] = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.id));

/** Windows shell: winget software center, LAN, and the shared settings footer. */
export const WINDOWS_NAV_GROUPS: NavGroup[] = [
  {
    id: "account",
    label: "账号管理",
    items: [{ id: "google_accounts", label: NAV_LABELS.google_accounts, icon: KeyRound }],
  },
  {
    id: "software",
    label: "软件中心",
    items: [
      { id: "starter", label: NAV_LABELS.starter, icon: Rocket },
      { id: "discover", label: NAV_LABELS.discover, icon: Compass },
      { id: "apps", label: "已安装", icon: Package },
      { id: "queue", label: NAV_LABELS.queue, icon: ListOrdered },
      { id: "env", label: NAV_LABELS.env, icon: Cpu },
    ],
  },
  {
    id: "lan",
    label: "局域网",
    items: [
      { id: "proxy", label: NAV_LABELS.proxy, icon: Zap },
      { id: "lan_server", label: NAV_LABELS.lan_server, icon: QrCode },
    ],
  },
];

export const WINDOWS_NAV_ORDER: NavTab[] = WINDOWS_NAV_GROUPS.flatMap((g) =>
  g.items.map((i) => i.id)
);

export function navShortcut(
  tab: NavTab,
  mod = "⌘",
  order: readonly NavTab[] = NAV_ORDER
): string | null {
  if (tab === "settings") return `${mod},`;
  const idx = order.indexOf(tab);
  if (idx >= 0 && idx < 9) return `${mod}${idx + 1}`;
  if (tab === "queue") return `${mod}J`;
  return null;
}
