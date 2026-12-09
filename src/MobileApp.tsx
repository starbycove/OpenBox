import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeftRight,
  Calendar,
  KeyRound,
  Moon,
  Smartphone,
  Sun,
  Wifi,
  WifiOff,
} from "lucide-react";
import { api } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  THEME_STORAGE_KEY,
  applyThemeToDom,
  readStoredTheme,
} from "@/lib/theme";
import { cn } from "@/lib/utils";
import { MobileDeviceTab } from "@/pages/mobile/MobileDeviceTab";
import { MobileTransferTab } from "@/pages/mobile/MobileTransferTab";
import type { MobileMacStatus, PairedMacView, ThemeMode } from "@/types";

type MobileTab = "transfer" | "codes" | "calendar" | "device";

const TAB_ITEMS: Array<{
  id: MobileTab;
  label: string;
  icon: typeof ArrowLeftRight;
}> = [
  { id: "transfer", label: "快传", icon: ArrowLeftRight },
  { id: "codes", label: "验证码", icon: KeyRound },
  { id: "calendar", label: "日历", icon: Calendar },
  { id: "device", label: "设备", icon: Smartphone },
];

export function MobileApp() {
  const [activeTab, setActiveTab] = useState<MobileTab>("transfer");
  const [theme, setTheme] = useState<ThemeMode>(() => readStoredTheme());
  const [pairedMac, setPairedMac] = useState<PairedMacView | null>(null);
  const [macStatus, setMacStatus] = useState<MobileMacStatus | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(false);

  useEffect(() => {
    applyThemeToDom(theme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const refreshMacState = useCallback(async () => {
    setCheckingStatus(true);
    try {
      const mac = await api.mobileGetPairedMac();
      setPairedMac(mac);
      if (mac) {
        const status = await api.mobileCheckMacStatus();
        setMacStatus(status);
      } else {
        setMacStatus(null);
      }
    } catch {
      // ignore initial check errors
    } finally {
      setCheckingStatus(false);
    }
  }, []);

  useEffect(() => {
    void refreshMacState();
  }, [refreshMacState]);

  const handlePaired = (mac: PairedMacView) => {
    setPairedMac(mac);
    void refreshMacState();
  };

  const handleUnpaired = () => {
    setPairedMac(null);
    setMacStatus(null);
  };

  const handleAuthRevoked = useCallback(() => {
    setMacStatus((prev) =>
      prev
        ? { ...prev, revoked: true, reachable: true }
        : {
            paired: true,
            reachable: true,
            revoked: true,
            mac_name: pairedMac?.mac_name ?? null,
            mac_fingerprint: pairedMac?.mac_fingerprint ?? null,
            allow_upload: false,
            show_hidden: false,
            root_name: null,
            error: "设备授权已被撤销",
          }
    );
  }, [pairedMac?.mac_fingerprint, pairedMac?.mac_name]);

  const currentTabTitle =
    TAB_ITEMS.find((t) => t.id === activeTab)?.label ?? "OpenBox";

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      {/* 顶部栏 */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border bg-card/85 px-4 backdrop-blur-md">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary text-xs font-bold text-primary-foreground">
            OB
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold tracking-tight">
              OpenBox · {currentTabTitle}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {pairedMac && (
            <button
              type="button"
              onClick={() => setActiveTab("device")}
              className="cursor-pointer"
            >
              {macStatus?.revoked ? (
                <Badge variant="destructive" className="text-[10px]">
                  已撤销
                </Badge>
              ) : macStatus?.reachable ? (
                <Badge variant="success" className="gap-1 text-[10px]">
                  <Wifi className="h-2.5 w-2.5" />
                  {pairedMac.mac_name}
                </Badge>
              ) : (
                <Badge variant="outline" className="gap-1 text-[10px]">
                  <WifiOff className="h-2.5 w-2.5" />
                  离线
                </Badge>
              )}
            </button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-8 w-8 p-0"
            aria-label="切换明暗主题"
            onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
          >
            {theme === "dark" ? (
              <Sun className="h-4 w-4" />
            ) : (
              <Moon className="h-4 w-4" />
            )}
          </Button>
        </div>
      </header>

      {/* 主内容滚动区 */}
      <main className="flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-xl pb-4">
          {activeTab === "transfer" && (
            <MobileTransferTab
              pairedMac={pairedMac}
              macStatus={macStatus}
              onGoToDeviceTab={() => setActiveTab("device")}
              onAuthRevoked={handleAuthRevoked}
            />
          )}

          {activeTab === "codes" && (
            <M2PlaceholderCard
              icon={<KeyRound className="h-6 w-6" />}
              title="2FA 与 Gmail 验证码"
              badge="待 M2 同步接入"
              description="将在 M2 阶段支持通过纯局域网端到端加密同步 Mac 上的 Google 2FA 动态码与 Gmail 验证码，全程零云端明文，随身离线可用。"
              actionLabel={pairedMac ? "查看已配对 Mac" : "先完成 Mac 配对"}
              onAction={() => setActiveTab("device")}
            />
          )}

          {activeTab === "calendar" && (
            <M2PlaceholderCard
              icon={<Calendar className="h-6 w-6" />}
              title="多账号日程与日历"
              badge="待 M2 同步接入"
              description="将在 M2 阶段支持从 Mac 单向加密同步多个 Google 账号的日历订阅，在手机端按日期聚合查看近期日程。"
              actionLabel={pairedMac ? "查看已配对 Mac" : "先完成 Mac 配对"}
              onAction={() => setActiveTab("device")}
            />
          )}

          {activeTab === "device" && (
            <MobileDeviceTab
              pairedMac={pairedMac}
              macStatus={macStatus}
              checkingStatus={checkingStatus}
              onPaired={handlePaired}
              onUnpaired={handleUnpaired}
              onRefreshStatus={() => void refreshMacState()}
            />
          )}
        </div>
      </main>

      {/* 底部 4 Tab 导航栏 */}
      <nav
        aria-label="底部导航"
        className="grid shrink-0 grid-cols-4 border-t border-border bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md"
      >
        {TAB_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={cn(
                "flex flex-col items-center justify-center gap-1 py-2.5 text-[11px] font-medium transition-colors cursor-pointer",
                active
                  ? "text-primary"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Icon className={cn("h-4.5 w-4.5", active && "stroke-[2.25]")} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}

function M2PlaceholderCard({
  icon,
  title,
  badge,
  description,
  actionLabel,
  onAction,
}: {
  icon: React.ReactNode;
  title: string;
  badge: string;
  description: string;
  actionLabel: string;
  onAction: () => void;
}) {
  return (
    <Card>
      <CardHeader className="items-center text-center">
        <div className="mb-1 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
          {icon}
        </div>
        <div className="flex items-center gap-2">
          <CardTitle className="text-sm">{title}</CardTitle>
          <Badge variant="secondary" className="text-[10px]">
            {badge}
          </Badge>
        </div>
        <CardDescription className="max-w-xs pt-1 text-xs leading-relaxed">
          {description}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex justify-center pt-0">
        <Button size="sm" variant="outline" className="h-8 text-xs" onClick={onAction}>
          {actionLabel}
        </Button>
      </CardContent>
    </Card>
  );
}
