import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Calendar as CalendarIcon,
  Clock,
  MapPin,
  RefreshCw,
  WifiOff,
} from "lucide-react";
import { api } from "@/api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type {
  CalendarAccountStatus,
  CalendarEventItem,
  GoogleAccountView,
} from "@/types";

interface MobileCalendarTabProps {
  syncVersion: number;
  onGoToDeviceTab: () => void;
}

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function localDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function eventDateKey(ev: CalendarEventItem): string {
  if (ev.all_day && /^\d{4}-\d{2}-\d{2}$/.test(ev.start_iso)) {
    return ev.start_iso;
  }
  const dt = new Date(ev.start_iso);
  if (Number.isNaN(dt.getTime())) {
    return ev.start_iso.slice(0, 10);
  }
  return localDateKey(dt);
}

function formatDayHeading(dayKey: string): string {
  const todayKey = localDateKey(new Date());
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowKey = localDateKey(tomorrow);

  const [y, m, d] = dayKey.split("-").map((v) => Number.parseInt(v, 10));
  const dt = new Date(y, (m || 1) - 1, d || 1);
  const weekday = WEEKDAYS[dt.getDay()] ?? "";
  const md = `${m}月${d}日 ${weekday}`;

  if (dayKey === todayKey) return `今天 · ${md}`;
  if (dayKey === tomorrowKey) return `明天 · ${md}`;
  return md;
}

function formatEventTime(ev: CalendarEventItem): string {
  if (ev.all_day) return "全天";
  const start = new Date(ev.start_iso);
  if (Number.isNaN(start.getTime())) return ev.start_iso;
  const startText = start.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  if (!ev.end_iso) return startText;
  const end = new Date(ev.end_iso);
  if (Number.isNaN(end.getTime())) return startText;
  const endText = end.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  return `${startText} - ${endText}`;
}

function formatCacheTime(iso: string | null): string {
  if (!iso) return "尚未缓存";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function MobileCalendarTab({
  syncVersion,
  onGoToDeviceTab,
}: MobileCalendarTabProps) {
  const [accounts, setAccounts] = useState<GoogleAccountView[]>([]);
  const [events, setEvents] = useState<CalendarEventItem[]>([]);
  const [statuses, setStatuses] = useState<CalendarAccountStatus[]>([]);
  const [cachedAt, setCachedAt] = useState<string | null>(null);
  const [proxyUsed, setProxyUsed] = useState<string>("直连");
  const [daysAhead, setDaysAhead] = useState<7 | 14>(7);
  const [selectedAccountId, setSelectedAccountId] = useState<string>("all");
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pullOffset, setPullOffset] = useState(0);
  const touchStartYRef = useRef<number | null>(null);

  const calendarAccounts = useMemo(
    () => accounts.filter((a) => a.has_calendar_ics),
    [accounts]
  );

  // Load synced accounts + offline calendar cache immediately (100% airplane-mode safe)
  const loadOfflineCache = useCallback(async () => {
    try {
      const [accList, cached] = await Promise.all([
        api.listGoogleAccounts(),
        api.getCachedGoogleCalendars(),
      ]);
      setAccounts(accList);
      setEvents(cached.events);
      setStatuses(cached.statuses);
      setCachedAt(cached.cached_at);
      setProxyUsed(cached.proxy_used);
    } catch {
      // ignore initial cache read error
    } finally {
      setInitialLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOfflineCache();
  }, [loadOfflineCache, syncVersion]);

  const handleRefresh = useCallback(
    async (targetDays: number = daysAhead) => {
      setRefreshing(true);
      setError(null);
      try {
        const res = await api.fetchGoogleCalendars(targetDays);
        setEvents(res.events);
        setStatuses(res.statuses);
        setProxyUsed(res.proxy_used);
        setCachedAt(new Date().toISOString());
      } catch (e) {
        setError(String(e));
      } finally {
        setRefreshing(false);
      }
    },
    [daysAhead]
  );

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (refreshing || calendarAccounts.length === 0) return;
    if (window.scrollY <= 0) {
      touchStartYRef.current = e.touches[0]?.clientY ?? null;
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (touchStartYRef.current === null || refreshing) return;
    const delta = (e.touches[0]?.clientY ?? 0) - touchStartYRef.current;
    if (delta > 0) {
      setPullOffset(Math.min(72, delta * 0.45));
    } else {
      setPullOffset(0);
    }
  };

  const handleTouchEnd = () => {
    if (touchStartYRef.current !== null && pullOffset >= 48 && !refreshing) {
      void handleRefresh(daysAhead);
    }
    touchStartYRef.current = null;
    setPullOffset(0);
  };

  // Filter events to "today .. today + daysAhead" and optional selected account
  const groupedDays = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const startKey = localDateKey(today);
    const endDate = new Date(today);
    endDate.setDate(endDate.getDate() + daysAhead);
    const endKey = localDateKey(endDate);

    const filtered = events.filter((ev) => {
      if (selectedAccountId !== "all" && ev.account_id !== selectedAccountId) {
        return false;
      }
      const key = eventDateKey(ev);
      return key >= startKey && key <= endKey;
    });

    const map = new Map<string, CalendarEventItem[]>();
    for (const ev of filtered) {
      const key = eventDateKey(ev);
      const list = map.get(key) ?? [];
      list.push(ev);
      map.set(key, list);
    }

    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([dayKey, items]) => ({
        dayKey,
        heading: formatDayHeading(dayKey),
        isToday: dayKey === startKey,
        items: [...items].sort((a, b) => {
          if (a.all_day !== b.all_day) return a.all_day ? -1 : 1;
          return a.start_iso.localeCompare(b.start_iso);
        }),
      }));
  }, [events, daysAhead, selectedAccountId]);

  if (initialLoading) {
    return (
      <div className="flex items-center justify-center py-12 text-xs text-muted-foreground">
        <Spinner className="mr-2 h-4 w-4" />
        正在加载离线日历缓存...
      </div>
    );
  }

  if (accounts.length === 0 || calendarAccounts.length === 0) {
    return (
      <Card>
        <CardHeader className="items-center text-center">
          <div className="mb-1 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
            <CalendarIcon className="h-6 w-6" />
          </div>
          <CardTitle className="text-sm">
            {accounts.length === 0
              ? "尚未同步 Google 账号"
              : "暂无已配置的日历 .ics 订阅"}
          </CardTitle>
          <CardDescription className="max-w-xs pt-1 text-xs leading-relaxed">
            {accounts.length === 0
              ? "在「设备」页完成配对与账号同步后，即可随身查看多账号 Google Calendar 聚合日程（支持离线缓存）。"
              : "在 Mac 版 OpenBox「Google 账号」中为账号填入 Google Calendar 私有 .ics 地址，再同步到手机即可查看日程。"}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex justify-center pt-0">
          <Button size="sm" className="h-9 text-xs" onClick={onGoToDeviceTab}>
            前往设备页同步
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div
      className="space-y-3"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      {pullOffset > 6 && (
        <div
          className="flex items-center justify-center text-[11px] text-muted-foreground transition-all"
          style={{ height: `${Math.round(pullOffset * 0.6)}px` }}
        >
          {pullOffset >= 48 ? "松开刷新多账号日历..." : "继续下拉刷新"}
        </div>
      )}

      {/* 顶部控制栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <span>今天 + 未来 {daysAhead} 天</span>
            <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
              缓存：{formatCacheTime(cachedAt)}
            </Badge>
          </div>
          <div className="truncate text-[10px] text-muted-foreground">
            通道：{proxyUsed} · 支持断网离线查看缓存日程
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="flex rounded-lg border border-border bg-muted/40 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => {
                setDaysAhead(7);
                void handleRefresh(7);
              }}
              className={cn(
                "rounded-md px-2 py-1 font-medium cursor-pointer",
                daysAhead === 7
                  ? "bg-card text-foreground shadow-2xs"
                  : "text-muted-foreground"
              )}
            >
              7天
            </button>
            <button
              type="button"
              onClick={() => {
                setDaysAhead(14);
                void handleRefresh(14);
              }}
              className={cn(
                "rounded-md px-2 py-1 font-medium cursor-pointer",
                daysAhead === 14
                  ? "bg-card text-foreground shadow-2xs"
                  : "text-muted-foreground"
              )}
            >
              14天
            </button>
          </div>

          <Button
            size="sm"
            variant="outline"
            className="h-8 px-2.5 text-xs"
            disabled={refreshing}
            onClick={() => void handleRefresh(daysAhead)}
          >
            {refreshing ? (
              <Spinner className="h-3.5 w-3.5" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            刷新
          </Button>
        </div>
      </div>

      {/* 账号筛选色标 */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setSelectedAccountId("all")}
          className={cn(
            "rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer",
            selectedAccountId === "all"
              ? "border-primary bg-primary/10 text-primary"
              : "border-border bg-card text-muted-foreground"
          )}
        >
          全部 ({calendarAccounts.length})
        </button>
        {calendarAccounts.map((acc) => {
          const active = selectedAccountId === acc.id;
          return (
            <button
              key={acc.id}
              type="button"
              onClick={() =>
                setSelectedAccountId((prev) => (prev === acc.id ? "all" : acc.id))
              }
              className={cn(
                "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                active
                  ? "border-primary bg-primary/10 text-foreground"
                  : "border-border bg-card text-muted-foreground"
              )}
            >
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: acc.color || "#2563eb" }}
              />
              <span className="max-w-[110px] truncate">{acc.label}</span>
            </button>
          );
        })}
      </div>

      {error && (
        <Alert variant="destructive">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <AlertDescription className="mt-0 space-y-1 text-xs">
            <div>刷新失败（当前继续显示离线缓存）：{error}</div>
            <button
              type="button"
              onClick={onGoToDeviceTab}
              className="underline underline-offset-2 cursor-pointer"
            >
              检查网络或局域网代理设置 →
            </button>
          </AlertDescription>
        </Alert>
      )}

      {/* 异常账号提示 */}
      {statuses.some((s) => s.error) && (
        <div className="flex flex-wrap gap-1.5">
          {statuses
            .filter((s) => s.error)
            .map((st) => (
              <Badge
                key={st.account_id}
                variant="destructive"
                className="gap-1 text-[10px]"
                title={st.error || undefined}
              >
                <WifiOff className="h-2.5 w-2.5" />
                {st.label} 拉取失败
              </Badge>
            ))}
        </div>
      )}

      {/* 按天聚合议程列表 */}
      {groupedDays.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border py-10 text-center text-xs text-muted-foreground">
          {cachedAt
            ? `今天及未来 ${daysAhead} 天暂无日程安排`
            : "尚未拉取远程日历，请点击右上角「刷新」加载最新 .ics 日程并缓存到本机"}
        </div>
      ) : (
        <div className="space-y-3.5">
          {groupedDays.map((group) => (
            <section key={group.dayKey} className="space-y-2">
              <div className="flex items-center justify-between px-1">
                <h3
                  className={cn(
                    "text-xs font-semibold",
                    group.isToday ? "text-primary" : "text-foreground"
                  )}
                >
                  {group.heading}
                </h3>
                <span className="text-[10px] text-muted-foreground tabular-nums">
                  {group.items.length} 项
                </span>
              </div>

              <div className="space-y-2">
                {group.items.map((ev) => (
                  <div
                    key={`${ev.account_id}-${ev.uid}-${ev.start_iso}`}
                    className="flex overflow-hidden rounded-xl border border-border bg-card shadow-2xs"
                  >
                    <div
                      className="w-1.5 shrink-0"
                      style={{ backgroundColor: ev.account_color || "#2563eb" }}
                    />
                    <div className="min-w-0 flex-1 space-y-1 p-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-xs font-semibold leading-snug text-foreground">
                          {ev.title}
                        </div>
                        <Badge
                          variant="secondary"
                          className="shrink-0 px-1.5 py-0 text-[10px]"
                        >
                          {ev.account_label}
                        </Badge>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                        <span className="inline-flex items-center gap-1 tabular-nums">
                          <Clock className="h-3 w-3 shrink-0" />
                          {formatEventTime(ev)}
                        </span>
                        {ev.location && (
                          <span className="inline-flex min-w-0 items-center gap-1">
                            <MapPin className="h-3 w-3 shrink-0" />
                            <span className="truncate">{ev.location}</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
