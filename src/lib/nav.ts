import {
  Compass,
  Cpu,
  KeyRound,
  Package,
  PanelBottom,
  QrCode,
  Rocket,
  SlidersHorizontal,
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
  proxy: "代理加速",
  lan_server: "局域网快传",
  google_accounts: "Google 账号",
  dock: "Dock 整理",
  tweaks: "系统调优",
  env: "本机环境",
  settings: "偏好设置",
  queue: "安装队列",
};

export function navLabel(tab: NavTab): string {
  return NAV_LABELS[tab];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    id: "software",
    label: "软件中心",
    items: [
      { id: "starter", label: NAV_LABELS.starter, icon: Rocket },
      { id: "discover", label: NAV_LABELS.discover, icon: Compass },
      { id: "apps", label: NAV_LABELS.apps, icon: Package },
    ],
  },
  {
    id: "network",
    label: "网络与账号",
    items: [
      { id: "proxy", label: NAV_LABELS.proxy, icon: Zap },
      { id: "lan_server", label: NAV_LABELS.lan_server, icon: QrCode },
      { id: "google_accounts", label: NAV_LABELS.google_accounts, icon: KeyRound },
    ],
  },
  {
    id: "system",
    label: "桌面与系统",
    items: [
      { id: "dock", label: NAV_LABELS.dock, icon: PanelBottom },
      { id: "tweaks", label: NAV_LABELS.tweaks, icon: SlidersHorizontal },
      { id: "env", label: NAV_LABELS.env, icon: Cpu },
    ],
  },
];

/** Flat nav order; the nine primary items map to ⌘1…⌘9. */
export const NAV_ORDER: NavTab[] = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.id));

export function navShortcut(tab: NavTab): string | null {
  if (tab === "settings") return "⌘,";
  const idx = NAV_ORDER.indexOf(tab);
  return idx >= 0 && idx < 9 ? `⌘${idx + 1}` : null;
}
