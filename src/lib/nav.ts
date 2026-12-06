import {
  Compass,
  Cpu,
  Download,
  KeyRound,
  LayoutGrid,
  Package,
  Server,
  Settings,
  SlidersHorizontal,
  Wifi,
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

export const NAV_GROUPS: NavGroup[] = [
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

/** Flat nav order; the first nine get ⌘1…⌘9. */
export const NAV_ORDER: NavTab[] = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.id));

export function navShortcut(tab: NavTab): string | null {
  if (tab === "settings") return "⌘,";
  const idx = NAV_ORDER.indexOf(tab);
  return idx >= 0 && idx < 9 ? `⌘${idx + 1}` : null;
}
