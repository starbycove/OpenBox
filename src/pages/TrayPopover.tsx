import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import {
  AlertCircle,
  ArrowUpRight,
  Chrome,
  Coffee,
  Moon,
  Mouse,
  Power,
  QrCode,
  Settings,
  Volume2,
  VolumeX,
  Zap,
} from "lucide-react";
import { api } from "@/api";
import {
  TrayBubbleRing,
  type BubbleLaunchItem,
  type BubbleLaunchService,
} from "@/components/TrayBubbleRing";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { buildGoogleServiceUrl } from "@/lib/googleServices";
import { resolveQuickSites } from "@/lib/quickSites";
import {
  THEME_CHANGED_EVENT,
  THEME_STORAGE_KEY,
  applyThemeToDom,
  isThemeMode,
  readStoredTheme,
} from "@/lib/theme";
import { primeBubbleAudio } from "@/lib/trayBubbleAudio";
import {
  DEFAULT_TRAY_BUBBLE_SETTINGS,
  TRAY_BUBBLE_SETTINGS_CHANGED_EVENT,
  TRAY_BUBBLE_STORAGE_KEY,
  sanitizeTrayBubbleSettings,
} from "@/lib/trayBubbleConfig";
import {
  TRAY_CARD_WIDTH,
  TRAY_STAGE_SIDE_PADDING,
  TRAY_STAGE_TOP_PADDING,
  computeSafeZoneRect,
  computeTrayBubbleLayout,
  type TrayRect,
} from "@/lib/trayBubbleLayout";
import { cn } from "@/lib/utils";
import type {
  GoogleAccountView,
  LanServerStatus,
  MacTweaksStatus,
  NavTab,
  ProxyConfig,
  ThemeMode,
  QuickSite,
  TrayBubbleSettings,
  TrayTaskSummary,
} from "@/types";

const ACCOUNT_SWITCH_DWELL_MS = 140;
const SAFE_ZONE_COLLAPSE_MS = 260;

function shortProxyLabel(url: string | null | undefined): string {
  if (!url) return "未配置";
  return url.replace(/^[a-z0-9]+:\/\//i, "").replace(/\/+$/, "");
}

function isInsideRect(x: number, y: number, rect: TrayRect): boolean {
  return (
    x >= rect.x &&
    x <= rect.x + rect.width &&
    y >= rect.y &&
    y <= rect.y + rect.height
  );
}

function siteToBubbleItem(site: QuickSite, id: string, label: string): BubbleLaunchItem {
  return {
    id,
    service: {
      key: site.id,
      label: site.label,
      url: site.url,
      supportsAuthUser: site.supportsAuthUser,
    },
    icon: site.icon,
    displayLabel: label,
  };
}

/** Bubbles follow the shared quick-site list; the browser preview can pad it to test counts. */
function buildBubbleItems(sites: QuickSite[], targetCount?: number): BubbleLaunchItem[] {
  const count = targetCount ?? sites.length;
  if (sites.length === 0) return [];
  const items: BubbleLaunchItem[] = [];
  for (let i = 0; i < count; i++) {
    const site = sites[i % sites.length];
    const isExtra = i >= sites.length;
    items.push(
      siteToBubbleItem(
        site,
        isExtra ? `${site.id}-extra-${i}` : site.id,
        isExtra ? `${site.label} #${i + 1}` : site.label
      )
    );
  }
  return items;
}

interface TrayAccountRowProps {
  acc: GoogleAccountView;
  isExpanded: boolean;
  isPinned: boolean;
  registerAvatarRef: (accountId: string, el: HTMLButtonElement | null) => void;
  onAvatarMouseEnter: (accountId: string) => void;
  onAvatarMouseLeave: (accountId: string) => void;
  onAvatarPointerDown: (accountId: string) => void;
  onAvatarClick: (accountId: string) => void;
  onAvatarFocus: (accountId: string) => void;
  onRowKeyDown: (accountId: string, e: React.KeyboardEvent<HTMLDivElement>) => void;
}

function TrayAccountRow({
  acc,
  isExpanded,
  isPinned,
  registerAvatarRef,
  onAvatarMouseEnter,
  onAvatarMouseLeave,
  onAvatarPointerDown,
  onAvatarClick,
  onAvatarFocus,
  onRowKeyDown,
}: TrayAccountRowProps) {
  const accountDisplay = acc.label || acc.email;
  const profileDisplay = acc.chrome_profile_dir
    ? acc.chrome_profile_name || acc.chrome_profile_dir
    : null;
  const avatarInitial =
    (acc.label || acc.email || "G").trim().slice(0, 1).toUpperCase();

  return (
    <div
      data-account-id={acc.id}
      data-expanded={isExpanded ? "true" : "false"}
      data-pinned={isPinned ? "true" : "false"}
      onKeyDown={(e) => onRowKeyDown(acc.id, e)}
      className={cn(
        "relative flex h-[54px] items-center gap-2.5 rounded-lg border px-2 transition-[border-color,background-color,box-shadow] duration-200",
        isExpanded
          ? "border-primary/45 bg-primary/[0.06] shadow-2xs"
          : "border-border/75 bg-muted/40 hover:border-border"
      )}
    >
      <button
        ref={(el) => registerAvatarRef(acc.id, el)}
        type="button"
        data-testid={`account-avatar-${acc.id}`}
        aria-expanded={isExpanded}
        aria-pressed={isPinned}
        aria-label={`${accountDisplay}（${acc.email}）快捷网站入口`}
        title={isPinned ? "已钉住快捷泡泡，点击取消" : "悬停展开外圈快捷网站 · 点击可钉住"}
        onMouseEnter={() => onAvatarMouseEnter(acc.id)}
        onMouseLeave={() => onAvatarMouseLeave(acc.id)}
        onPointerDown={() => onAvatarPointerDown(acc.id)}
        onClick={() => onAvatarClick(acc.id)}
        onFocus={() => onAvatarFocus(acc.id)}
        className={cn(
          "relative flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full transition-all duration-200 cursor-pointer",
          isExpanded
            ? isPinned
              ? "scale-[1.07] ring-2 ring-primary shadow-[0_0_0_4px_color-mix(in_oklab,var(--primary)_22%,transparent)]"
              : "scale-[1.06] ring-2 ring-primary/80 shadow-[0_0_0_4px_color-mix(in_oklab,var(--primary)_16%,transparent)]"
            : "hover:ring-2 hover:ring-primary/40"
        )}
      >
        {acc.avatar_data_url ? (
          <img
            src={acc.avatar_data_url}
            alt={accountDisplay}
            draggable={false}
            className="h-8 w-8 rounded-full border border-border object-cover"
          />
        ) : (
          <div
            className="flex h-8 w-8 items-center justify-center rounded-full text-[11.5px] font-bold text-white shadow-2xs"
            style={{ backgroundColor: acc.color || "#4f5bf0" }}
          >
            {avatarInitial}
          </div>
        )}
        {isPinned && (
          <span
            aria-hidden="true"
            className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-popover bg-primary"
          />
        )}
      </button>

      {/* Account info & Chrome profile badge always stay visible */}
      <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[11.5px] font-semibold leading-tight text-foreground">
            {accountDisplay}
          </div>
          {acc.email && acc.label && acc.label !== acc.email && (
            <div className="mt-0.5 truncate text-[10px] leading-tight text-muted-foreground">
              {acc.email}
            </div>
          )}
        </div>

        {acc.chrome_profile_dir ? (
          <span className="inline-flex max-w-[82px] shrink-0 items-center gap-1 rounded-md border border-border/70 bg-popover/85 px-1.5 py-0.5 text-[9.5px] font-medium text-muted-foreground">
            <Chrome className="h-2.5 w-2.5 shrink-0 opacity-75" />
            <span className="truncate">{profileDisplay}</span>
          </span>
        ) : (
          <span className="shrink-0 rounded-md border border-dashed border-border px-1.5 py-0.5 text-[9.5px] text-muted-foreground">
            默认浏览器
          </span>
        )}
      </div>
    </div>
  );
}

export function TrayPopover() {
  const searchParams = useMemo(
    () => new URLSearchParams(window.location.search),
    []
  );
  const isBrowserPreview =
    import.meta.env.DEV && searchParams.get("window") === "tray";

  const [theme, setTheme] = useState<ThemeMode>(() => {
    const paramTheme = searchParams.get("theme");
    if (isThemeMode(paramTheme)) return paramTheme;
    return readStoredTheme();
  });

  const [proxyConfig, setProxyConfig] = useState<ProxyConfig | null>(null);
  const [lanStatus, setLanStatus] = useState<LanServerStatus | null>(null);
  const [tweaks, setTweaks] = useState<MacTweaksStatus | null>(null);
  const [accounts, setAccounts] = useState<GoogleAccountView[]>([]);
  const [taskSummary, setTaskSummary] = useState<TrayTaskSummary | null>(null);
  const [bubbleSettings, setBubbleSettings] = useState<TrayBubbleSettings>(
    DEFAULT_TRAY_BUBBLE_SETTINGS
  );
  const [busyToggle, setBusyToggle] = useState<string | null>(null);
  const [launchingKey, setLaunchingKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [previewHideAccounts, setPreviewHideAccounts] = useState(false);
  const [previewSiteCount, setPreviewSiteCount] = useState(12);
  const [previewLastAction, setPreviewLastAction] = useState<string | null>(null);

  const [activeAccountId, setActiveAccountId] = useState<string | null>(null);
  const [pinnedAccountId, setPinnedAccountId] = useState<string | null>(null);
  const [cardHeight, setCardHeight] = useState(440);
  // Offset of the "Google 账号" section from the card top: the bubble chain starts level with it.
  const [accountsSectionTop, setAccountsSectionTop] = useState(0);
  const accountsSectionRef = useRef<HTMLDivElement | null>(null);
  const [bubbleOrigin, setBubbleOrigin] = useState<{ x: number; y: number }>({
    x: TRAY_STAGE_SIDE_PADDING + 34,
    y: TRAY_STAGE_TOP_PADDING + 240,
  });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const avatarRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const lastReportedHeightRef = useRef(0);
  const lastRefreshAtRef = useRef(0);

  const switchTimerRef = useRef<number | null>(null);
  const collapseTimerRef = useRef<number | null>(null);
  const hideAfterCollapseTimerRef = useRef<number | null>(null);
  const hoveredAvatarIdRef = useRef<string | null>(null);
  const pointerDownAvatarIdRef = useRef<string | null>(null);
  const bubbleHoveredRef = useRef(false);
  const bubbleDraggingRef = useRef(false);
  const activeAccountIdRef = useRef<string | null>(null);
  activeAccountIdRef.current = activeAccountId;
  const pinnedAccountIdRef = useRef<string | null>(null);
  pinnedAccountIdRef.current = pinnedAccountId;

  const bubbleItems = useMemo(
    () =>
      buildBubbleItems(
        resolveQuickSites(bubbleSettings),
        isBrowserPreview ? previewSiteCount : undefined
      ),
    [bubbleSettings, isBrowserPreview, previewSiteCount]
  );

  const layout = useMemo(
    () => computeTrayBubbleLayout(bubbleItems.length, cardHeight, accountsSectionTop),
    [accountsSectionTop, bubbleItems.length, cardHeight]
  );

  const safeZoneRect = useMemo(() => computeSafeZoneRect(layout), [layout]);
  const safeZoneRectRef = useRef(safeZoneRect);
  safeZoneRectRef.current = safeZoneRect;

  const clearSwitchTimer = useCallback(() => {
    if (switchTimerRef.current !== null) {
      window.clearTimeout(switchTimerRef.current);
      switchTimerRef.current = null;
    }
  }, []);

  const clearCollapseTimer = useCallback(() => {
    if (collapseTimerRef.current !== null) {
      window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = null;
    }
  }, []);

  const clearAllTimers = useCallback(() => {
    clearSwitchTimer();
    clearCollapseTimer();
    if (hideAfterCollapseTimerRef.current !== null) {
      window.clearTimeout(hideAfterCollapseTimerRef.current);
      hideAfterCollapseTimerRef.current = null;
    }
  }, [clearCollapseTimer, clearSwitchTimer]);

  useEffect(() => {
    return () => clearAllTimers();
  }, [clearAllTimers]);

  const scheduleCollapse = useCallback(() => {
    clearCollapseTimer();
    collapseTimerRef.current = window.setTimeout(() => {
      collapseTimerRef.current = null;
      if (
        pinnedAccountIdRef.current !== null ||
        bubbleHoveredRef.current ||
        bubbleDraggingRef.current ||
        hoveredAvatarIdRef.current !== null
      ) {
        return;
      }
      setActiveAccountId(null);
    }, SAFE_ZONE_COLLAPSE_MS);
  }, [clearCollapseTimer]);

  const registerAvatarRef = useCallback(
    (accountId: string, el: HTMLButtonElement | null) => {
      if (el) {
        avatarRefs.current.set(accountId, el);
      } else {
        avatarRefs.current.delete(accountId);
      }
    },
    []
  );

  const measureAvatarOrigin = useCallback((accountId: string) => {
    const stageEl = stageRef.current;
    const avatarEl = avatarRefs.current.get(accountId);
    if (stageEl && avatarEl) {
      const stageRect = stageEl.getBoundingClientRect();
      const avRect = avatarEl.getBoundingClientRect();
      if (stageRect.width > 0 && avRect.width > 0) {
        return {
          x: Math.round((avRect.left - stageRect.left + avRect.width / 2) * 10) / 10,
          y: Math.round((avRect.top - stageRect.top + avRect.height / 2) * 10) / 10,
        };
      }
    }
    return {
      x: TRAY_STAGE_SIDE_PADDING + 34,
      y: TRAY_STAGE_TOP_PADDING + 240,
    };
  }, []);

  const activateAccount = useCallback(
    (accountId: string, clearDifferentPin: boolean) => {
      setBubbleOrigin(measureAvatarOrigin(accountId));
      setActiveAccountId(accountId);
      if (clearDifferentPin) {
        setPinnedAccountId((prev) => (prev && prev !== accountId ? null : prev));
      }
    },
    [measureAvatarOrigin]
  );

  const handleAvatarMouseEnter = useCallback(
    (accountId: string) => {
      hoveredAvatarIdRef.current = accountId;
      clearCollapseTimer();
      clearSwitchTimer();
      primeBubbleAudio();

      if (activeAccountIdRef.current === null) {
        activateAccount(accountId, true);
        return;
      }

      if (activeAccountIdRef.current === accountId) {
        return;
      }

      // Require 140ms dwell before switching away from another active account
      switchTimerRef.current = window.setTimeout(() => {
        switchTimerRef.current = null;
        if (hoveredAvatarIdRef.current !== accountId) return;
        setPinnedAccountId(null);
        activateAccount(accountId, true);
      }, ACCOUNT_SWITCH_DWELL_MS);
    },
    [activateAccount, clearCollapseTimer, clearSwitchTimer]
  );

  const handleAvatarMouseLeave = useCallback(
    (accountId: string) => {
      if (hoveredAvatarIdRef.current === accountId) {
        hoveredAvatarIdRef.current = null;
      }
      clearSwitchTimer();
    },
    [clearSwitchTimer]
  );

  const handleAvatarPointerDown = useCallback((accountId: string) => {
    pointerDownAvatarIdRef.current = accountId;
    primeBubbleAudio({ fromUserGesture: true });
    window.setTimeout(() => {
      if (pointerDownAvatarIdRef.current === accountId) {
        pointerDownAvatarIdRef.current = null;
      }
    }, 220);
  }, []);

  const handleAvatarClick = useCallback(
    (accountId: string) => {
      clearSwitchTimer();
      clearCollapseTimer();
      primeBubbleAudio({ fromUserGesture: true });
      if (pinnedAccountIdRef.current === accountId) {
        setPinnedAccountId(null);
        setActiveAccountId(null);
      } else {
        setPinnedAccountId(accountId);
        activateAccount(accountId, false);
      }
    },
    [activateAccount, clearCollapseTimer, clearSwitchTimer]
  );

  const handleAvatarFocus = useCallback(
    (accountId: string) => {
      if (pointerDownAvatarIdRef.current === accountId) {
        return;
      }
      clearCollapseTimer();
      activateAccount(accountId, true);
    },
    [activateAccount, clearCollapseTimer]
  );

  const handleRowKeyDown = useCallback(
    (accountId: string, e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "Escape" && activeAccountIdRef.current === accountId) {
        e.stopPropagation();
        clearAllTimers();
        setPinnedAccountId(null);
        setActiveAccountId(null);
      }
    },
    [clearAllTimers]
  );

  const handleBubbleHoverChange = useCallback(
    (hovered: boolean) => {
      bubbleHoveredRef.current = hovered;
      if (hovered) {
        clearCollapseTimer();
      }
    },
    [clearCollapseTimer]
  );

  const handleBubbleDragStateChange = useCallback(
    (dragging: boolean) => {
      bubbleDraggingRef.current = dragging;
      if (dragging) {
        clearCollapseTimer();
      }
    },
    [clearCollapseTimer]
  );

  const handleStagePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!activeAccountIdRef.current) return;
      if (
        pinnedAccountIdRef.current !== null ||
        bubbleHoveredRef.current ||
        bubbleDraggingRef.current ||
        hoveredAvatarIdRef.current !== null
      ) {
        clearCollapseTimer();
        return;
      }
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect) return;
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      if (isInsideRect(sx, sy, safeZoneRectRef.current)) {
        clearCollapseTimer();
      } else if (collapseTimerRef.current === null) {
        scheduleCollapse();
      }
    },
    [clearCollapseTimer, scheduleCollapse]
  );

  const handleStagePointerLeave = useCallback(() => {
    hoveredAvatarIdRef.current = null;
    clearSwitchTimer();
    if (
      activeAccountIdRef.current &&
      pinnedAccountIdRef.current === null &&
      !bubbleDraggingRef.current
    ) {
      scheduleCollapse();
    }
  }, [clearSwitchTimer, scheduleCollapse]);

  const handleStageBlankClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (cardRef.current?.contains(target)) return;
      if (target.closest("[data-tray-bubble]")) return;

      const hadBubbles = activeAccountIdRef.current !== null;
      clearAllTimers();
      setPinnedAccountId(null);
      setActiveAccountId(null);

      if (!isBrowserPreview) {
        if (hadBubbles) {
          hideAfterCollapseTimerRef.current = window.setTimeout(() => {
            hideAfterCollapseTimerRef.current = null;
            void api.hideTrayPopover().catch(() => {});
          }, 140);
        } else {
          void api.hideTrayPopover().catch(() => {});
        }
      }
    },
    [clearAllTimers, isBrowserPreview]
  );

  useEffect(() => {
    applyThemeToDom(theme);
  }, [theme]);

  const refreshAllData = useCallback(async () => {
    const now = Date.now();
    if (now - lastRefreshAtRef.current < 150) return;
    lastRefreshAtRef.current = now;
    try {
      const [proxy, lan, macTweaks, accList, bubblesCfg] = await Promise.all([
        api.getProxyConfig().catch(() => null),
        api.getLanServerStatus().catch(() => null),
        api.getMacTweaks().catch(() => null),
        api.listGoogleAccounts().catch(() => null),
        api.getTrayBubbleSettings().catch(() => null),
      ]);
      if (proxy) setProxyConfig(proxy);
      if (lan) setLanStatus(lan);
      if (macTweaks) setTweaks(macTweaks);
      if (accList !== null) setAccounts(accList);
      if (bubblesCfg) setBubbleSettings(sanitizeTrayBubbleSettings(bubblesCfg));
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshAllData();
    void emit("tray-request-task-summary").catch(() => {});
  }, [refreshAllData]);

  // Listen to cross-window Tauri events, window focus, and localStorage sync
  useEffect(() => {
    const syncOnShow = (syncTheme: boolean) => {
      if (syncTheme) {
        setTheme(readStoredTheme());
      }
      setActionError(null);
      clearAllTimers();
      hoveredAvatarIdRef.current = null;
      bubbleHoveredRef.current = false;
      bubbleDraggingRef.current = false;
      setPinnedAccountId(null);
      setActiveAccountId(null);
      primeBubbleAudio();
      void refreshAllData();
      void emit("tray-request-task-summary").catch(() => {});
    };

    const unlistenOpened = listen("tray-popover-opened", () => syncOnShow(true));
    const unlistenTheme = listen<ThemeMode>(THEME_CHANGED_EVENT, (event) => {
      if (isThemeMode(event.payload)) {
        setTheme(event.payload);
      }
    });
    const unlistenProxy = listen<ProxyConfig>("proxy-config-changed", (event) => {
      setProxyConfig(event.payload);
    });
    const unlistenLan = listen<LanServerStatus>(
      "lan-server-status-changed",
      (event) => {
        setLanStatus(event.payload);
      }
    );
    const unlistenTweaks = listen<MacTweaksStatus>("mac-tweaks-changed", (event) => {
      setTweaks(event.payload);
    });
    const unlistenKeepAwake = listen<boolean>("keep-awake-changed", (event) => {
      setTweaks((prev) => (prev ? { ...prev, keep_awake: event.payload } : prev));
    });
    const unlistenTasks = listen<TrayTaskSummary>("tray-task-summary", (event) => {
      setTaskSummary(event.payload);
    });
    const unlistenBubbles = listen<TrayBubbleSettings>(
      TRAY_BUBBLE_SETTINGS_CHANGED_EVENT,
      (event) => {
        setBubbleSettings(sanitizeTrayBubbleSettings(event.payload));
      }
    );

    const onFocus = () => {
      syncOnShow(!isBrowserPreview);
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_STORAGE_KEY && isThemeMode(e.newValue)) {
        setTheme(e.newValue);
      }
      if (e.key === TRAY_BUBBLE_STORAGE_KEY && e.newValue) {
        try {
          setBubbleSettings(
            sanitizeTrayBubbleSettings(
              JSON.parse(e.newValue) as Partial<TrayBubbleSettings>
            )
          );
        } catch {
          // ignore
        }
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (activeAccountIdRef.current !== null) {
        clearAllTimers();
        setPinnedAccountId(null);
        setActiveAccountId(null);
        return;
      }
      if (!isBrowserPreview) {
        void api.hideTrayPopover();
      }
    };

    window.addEventListener("focus", onFocus);
    window.addEventListener("storage", onStorage);
    window.addEventListener("keydown", onKeyDown);

    return () => {
      unlistenOpened.then((fn) => fn()).catch(() => {});
      unlistenTheme.then((fn) => fn()).catch(() => {});
      unlistenProxy.then((fn) => fn()).catch(() => {});
      unlistenLan.then((fn) => fn()).catch(() => {});
      unlistenTweaks.then((fn) => fn()).catch(() => {});
      unlistenKeepAwake.then((fn) => fn()).catch(() => {});
      unlistenTasks.then((fn) => fn()).catch(() => {});
      unlistenBubbles.then((fn) => fn()).catch(() => {});
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [clearAllTimers, isBrowserPreview, refreshAllData]);

  const visibleAccounts = useMemo(
    () => (previewHideAccounts ? [] : accounts),
    [accounts, previewHideAccounts]
  );

  const activeAccount = useMemo(
    () => visibleAccounts.find((a) => a.id === activeAccountId) ?? null,
    [activeAccountId, visibleAccounts]
  );

  // Measure card height cleanly for U-ring geometry and native window sizing
  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const syncHeight = () => {
      const cardBox = el.getBoundingClientRect();
      const h = Math.ceil(cardBox.height);
      if (h > 0) {
        setCardHeight((prev) => (Math.abs(h - prev) >= 1 ? h : prev));
      }
      const section = accountsSectionRef.current;
      if (section) {
        const top = Math.round(section.getBoundingClientRect().top - cardBox.top);
        setAccountsSectionTop((prev) => (Math.abs(top - prev) >= 1 ? Math.max(0, top) : prev));
      }
    };
    syncHeight();
    const observer = new ResizeObserver(syncHeight);
    observer.observe(el);
    if (accountsSectionRef.current) observer.observe(accountsSectionRef.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (isBrowserPreview) return;
    const h = Math.ceil(layout.stageHeight);
    if (h > 0 && Math.abs(h - lastReportedHeightRef.current) >= 2) {
      lastReportedHeightRef.current = h;
      void api.resizeTrayPopover(h).catch(() => {});
    }
  }, [isBrowserPreview, layout.stageHeight]);

  const handleOpenMain = (tab?: NavTab) => {
    if (isBrowserPreview) {
      setPreviewLastAction(
        tab ? `打开主窗口并跳转页面：${tab}` : "打开主窗口"
      );
    }
    void api.openMainWindowTab(tab ?? null).catch(() => {});
  };

  const handleToggleBubbleSound = async () => {
    primeBubbleAudio({ fromUserGesture: true });
    const next: TrayBubbleSettings = sanitizeTrayBubbleSettings({
      ...bubbleSettings,
      bubbleSoundEnabled: !bubbleSettings.bubbleSoundEnabled,
    });
    setBubbleSettings(next);
    try {
      const saved = await api.setTrayBubbleSettings(next);
      setBubbleSettings(sanitizeTrayBubbleSettings(saved));
    } catch {
      // keep optimistic toggle
    }
  };

  const handleToggleProxy = async () => {
    if (busyToggle) return;
    if (!proxyConfig?.url) {
      handleOpenMain("proxy");
      return;
    }
    setBusyToggle("proxy");
    setActionError(null);
    try {
      const next = await api.setProxyConfig(!proxyConfig.enabled, proxyConfig.url);
      setProxyConfig(next);
    } catch (e) {
      setActionError(String(e));
    } finally {
      setBusyToggle(null);
    }
  };

  const handleToggleLan = async () => {
    if (busyToggle) return;
    if (!lanStatus) {
      handleOpenMain("lan_server");
      return;
    }
    if (!lanStatus.running && !lanStatus.root_dir) {
      handleOpenMain("lan_server");
      return;
    }
    setBusyToggle("lan");
    setActionError(null);
    try {
      const next = lanStatus.running
        ? await api.stopLanServer()
        : await api.startLanServer({
            rootDir: lanStatus.root_dir!,
            port: lanStatus.port || 8080,
            showHidden: lanStatus.show_hidden,
            serveIndex: lanStatus.serve_index,
            allowUpload: lanStatus.allow_upload,
          });
      setLanStatus(next);
    } catch (e) {
      setActionError(String(e));
    } finally {
      setBusyToggle(null);
    }
  };

  const handleToggleKeepAwake = async () => {
    if (busyToggle || !tweaks) return;
    setBusyToggle("keep_awake");
    setActionError(null);
    try {
      const running = await api.setKeepAwake(!tweaks.keep_awake);
      setTweaks((prev) => (prev ? { ...prev, keep_awake: running } : prev));
    } catch (e) {
      setActionError(String(e));
    } finally {
      setBusyToggle(null);
    }
  };

  const handleToggleNaturalScroll = async () => {
    if (busyToggle || !tweaks) return;
    setBusyToggle("natural_scroll");
    setActionError(null);
    try {
      const updated = await api.setMacTweak(
        "natural_scroll",
        !tweaks.natural_scroll
      );
      setTweaks(updated);
    } catch (e) {
      setActionError(String(e));
    } finally {
      setBusyToggle(null);
    }
  };

  const handleToggleNightShift = async () => {
    if (busyToggle || !tweaks) return;
    setBusyToggle("night_shift");
    setActionError(null);
    try {
      const updated = await api.setMacTweak("night_shift", !tweaks.night_shift);
      setTweaks(updated);
    } catch (e) {
      setActionError(String(e));
    } finally {
      setBusyToggle(null);
    }
  };

  const handleOpenGoogleService = async (
    acc: GoogleAccountView,
    service: BubbleLaunchService
  ) => {
    if (launchingKey) return;
    const key = `${acc.id}:${service.key}`;
    setLaunchingKey(key);
    setActionError(null);
    const targetUrl = buildGoogleServiceUrl(service, acc.email);
    try {
      if (acc.chrome_profile_dir) {
        await api.openInChromeProfile(acc.chrome_profile_dir, targetUrl);
      } else {
        await api.openExternal(targetUrl);
      }
      if (isBrowserPreview) {
        const targetEnv = acc.chrome_profile_dir
          ? `Chrome「${acc.chrome_profile_name || acc.chrome_profile_dir}」`
          : "默认浏览器";
        setPreviewLastAction(
          `已在${targetEnv}中为 ${acc.email} 打开 ${service.label} (${targetUrl})`
        );
      }
      clearAllTimers();
      setPinnedAccountId(null);
      setActiveAccountId(null);
      await api.hideTrayPopover().catch(() => {});
    } catch (e) {
      setActionError(`打开 ${service.label} 失败：${String(e)}`);
    } finally {
      setLaunchingKey(null);
    }
  };

  const handleBrowserPreviewTheme = (nextTheme: ThemeMode) => {
    setTheme(nextTheme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
    } catch {
      // ignore
    }
  };

  const proxyOn = Boolean(proxyConfig?.enabled && proxyConfig.url);
  const lanOn = Boolean(lanStatus?.running);
  const keepAwakeOn = Boolean(tweaks?.keep_awake);
  const naturalScroll = tweaks?.natural_scroll ?? true;
  const nightShiftOn = Boolean(tweaks?.night_shift);

  const stageContent = (
    <div
      ref={stageRef}
      data-testid="tray-bubble-stage"
      onPointerMove={handleStagePointerMove}
      onPointerLeave={handleStagePointerLeave}
      onClick={handleStageBlankClick}
      style={{
        width: `${layout.stageWidth}px`,
        height: `${layout.stageHeight}px`,
      }}
      className="relative shrink-0 select-none bg-transparent"
    >
      {/* Floating main tray card centered horizontally at top offset */}
      <div
        ref={cardRef}
        data-testid="tray-main-card"
        style={{
          left: `${layout.cardRect.x}px`,
          top: `${layout.cardRect.y}px`,
          width: `${TRAY_CARD_WIDTH}px`,
        }}
        className="absolute z-10 overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-tray-card"
      >
        {/* 1. Header */}
        <div className="flex items-center justify-between gap-2 border-b border-border/80 px-3.5 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <img
              src="/app-icon-64.png"
              alt="OpenBox"
              draggable={false}
              className="h-5 w-5 shrink-0 rounded-[5px] object-contain"
            />
            <span className="text-[13px] font-semibold tracking-tight text-foreground">
              OpenBox
            </span>
            <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              快捷面板
            </span>
          </div>
          <button
            type="button"
            onClick={() => handleOpenMain()}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-card px-2.5 text-[11.5px] font-medium text-foreground shadow-soft transition-colors hover:bg-accent cursor-pointer"
          >
            打开主界面
            <ArrowUpRight className="h-3 w-3 text-muted-foreground" />
          </button>
        </div>

        <div className="space-y-2.5 p-3">
          {actionError && (
            <div className="flex items-center gap-1.5 rounded-lg border border-destructive/30 bg-destructive/8 px-2.5 py-1.5 text-[11px] text-destructive">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{actionError}</span>
            </div>
          )}

          {/* 2. High-frequency quick toggles */}
          <div className="grid grid-cols-2 gap-2">
            {/* Proxy */}
            <button
              type="button"
              disabled={busyToggle === "proxy"}
              onClick={() => void handleToggleProxy()}
              className={cn(
                "flex flex-col items-start gap-1 rounded-xl border p-2.5 text-left transition-all cursor-pointer",
                proxyOn
                  ? "border-emerald-500/35 bg-emerald-500/10"
                  : "border-border bg-muted/45 hover:bg-muted/75"
              )}
            >
              <div className="flex w-full items-center justify-between gap-1">
                <div className="flex items-center gap-1.5">
                  {busyToggle === "proxy" ? (
                    <Spinner className="h-3.5 w-3.5 text-primary" />
                  ) : (
                    <Zap
                      className={cn(
                        "h-3.5 w-3.5",
                        proxyOn
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-muted-foreground"
                      )}
                    />
                  )}
                  <span className="text-xs font-semibold text-foreground">局域网加速</span>
                </div>
                <span
                  className={cn(
                    "h-2 w-2 rounded-full",
                    proxyOn ? "bg-emerald-500" : "bg-muted-foreground/35"
                  )}
                />
              </div>
              <div className="w-full truncate font-mono text-[10.5px] text-muted-foreground">
                {proxyConfig?.url
                  ? `${proxyOn ? "已开启" : "已停用"} · ${shortProxyLabel(proxyConfig.url)}`
                  : "点击前往配置"}
              </div>
            </button>

            {/* LAN Server */}
            <button
              type="button"
              disabled={busyToggle === "lan"}
              onClick={() => void handleToggleLan()}
              className={cn(
                "flex flex-col items-start gap-1 rounded-xl border p-2.5 text-left transition-all cursor-pointer",
                lanOn
                  ? "border-emerald-500/35 bg-emerald-500/10"
                  : "border-border bg-muted/45 hover:bg-muted/75"
              )}
            >
              <div className="flex w-full items-center justify-between gap-1">
                <div className="flex items-center gap-1.5">
                  {busyToggle === "lan" ? (
                    <Spinner className="h-3.5 w-3.5 text-primary" />
                  ) : (
                    <QrCode
                      className={cn(
                        "h-3.5 w-3.5",
                        lanOn
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-muted-foreground"
                      )}
                    />
                  )}
                  <span className="text-xs font-semibold text-foreground">局域网服务</span>
                </div>
                <span
                  className={cn(
                    "h-2 w-2 rounded-full",
                    lanOn ? "bg-emerald-500" : "bg-muted-foreground/35"
                  )}
                />
              </div>
              <div className="w-full truncate font-mono text-[10.5px] text-muted-foreground">
                {lanOn
                  ? `运行中 · :${lanStatus?.port ?? 8080}`
                  : lanStatus?.root_dir
                  ? `已停止 · :${lanStatus.port || 8080}`
                  : "点击选择目录"}
              </div>
            </button>

            {/* Keep Awake */}
            <button
              type="button"
              disabled={!tweaks || busyToggle === "keep_awake"}
              onClick={() => void handleToggleKeepAwake()}
              className={cn(
                "flex flex-col items-start gap-1 rounded-xl border p-2.5 text-left transition-all cursor-pointer",
                keepAwakeOn
                  ? "border-primary/40 bg-primary/10"
                  : "border-border bg-muted/45 hover:bg-muted/75"
              )}
            >
              <div className="flex w-full items-center justify-between gap-1">
                <div className="flex items-center gap-1.5">
                  {busyToggle === "keep_awake" ? (
                    <Spinner className="h-3.5 w-3.5 text-primary" />
                  ) : (
                    <Coffee
                      className={cn(
                        "h-3.5 w-3.5",
                        keepAwakeOn ? "text-primary" : "text-muted-foreground"
                      )}
                    />
                  )}
                  <span className="text-xs font-semibold text-foreground">防休眠</span>
                </div>
                <span
                  className={cn(
                    "h-2 w-2 rounded-full",
                    keepAwakeOn ? "bg-primary" : "bg-muted-foreground/35"
                  )}
                />
              </div>
              <div className="w-full truncate text-[10.5px] text-muted-foreground">
                {keepAwakeOn ? "常亮防休眠中" : "已关闭 · 点击开启"}
              </div>
            </button>

            {/* Scroll Direction */}
            <button
              type="button"
              disabled={!tweaks || busyToggle === "natural_scroll"}
              onClick={() => void handleToggleNaturalScroll()}
              className={cn(
                "flex flex-col items-start gap-1 rounded-xl border p-2.5 text-left transition-all cursor-pointer",
                !naturalScroll
                  ? "border-primary/40 bg-primary/10"
                  : "border-border bg-muted/45 hover:bg-muted/75"
              )}
            >
              <div className="flex w-full items-center justify-between gap-1">
                <div className="flex items-center gap-1.5">
                  {busyToggle === "natural_scroll" ? (
                    <Spinner className="h-3.5 w-3.5 text-primary" />
                  ) : (
                    <Mouse
                      className={cn(
                        "h-3.5 w-3.5",
                        !naturalScroll ? "text-primary" : "text-muted-foreground"
                      )}
                    />
                  )}
                  <span className="text-xs font-semibold text-foreground">滚轮方向</span>
                </div>
                <span className="text-[10px] font-medium text-muted-foreground">切换</span>
              </div>
              <div className="w-full truncate text-[10.5px] text-muted-foreground">
                当前：{naturalScroll ? "自然滚动" : "传统滚轮"}
              </div>
            </button>

            {/* Night Shift */}
            <button
              type="button"
              disabled={!tweaks || busyToggle === "night_shift"}
              onClick={() => void handleToggleNightShift()}
              className={cn(
                "flex flex-col items-start gap-1 rounded-xl border p-2.5 text-left transition-all cursor-pointer",
                nightShiftOn
                  ? "border-primary/40 bg-primary/10"
                  : "border-border bg-muted/45 hover:bg-muted/75"
              )}
            >
              <div className="flex w-full items-center justify-between gap-1">
                <div className="flex items-center gap-1.5">
                  {busyToggle === "night_shift" ? (
                    <Spinner className="h-3.5 w-3.5 text-primary" />
                  ) : (
                    <Moon
                      className={cn(
                        "h-3.5 w-3.5",
                        nightShiftOn ? "text-primary" : "text-muted-foreground"
                      )}
                    />
                  )}
                  <span className="text-xs font-semibold text-foreground">Night Shift</span>
                </div>
                <span
                  className={cn(
                    "h-2 w-2 rounded-full",
                    nightShiftOn ? "bg-primary" : "bg-muted-foreground/35"
                  )}
                />
              </div>
              <div className="w-full truncate text-[10.5px] text-muted-foreground">
                {nightShiftOn ? "已开启" : "已关闭 · 点击开启"}
              </div>
            </button>
          </div>

          {/* 3. Google Account Quick Shortcuts */}
          <div ref={accountsSectionRef} className="rounded-xl border border-border bg-card/70 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <Chrome className="h-3.5 w-3.5 shrink-0 text-primary" />
                <span className="text-[11.5px] font-semibold text-foreground">
                  Google 账号
                </span>
                <span className="rounded-full bg-primary/12 px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums text-primary">
                  {visibleAccounts.length}
                </span>
                {visibleAccounts.length > 0 && (
                  <span className="truncate text-[10px] text-muted-foreground/75">
                    {pinnedAccountId ? "已钉住泡泡" : "悬停头像弹出泡泡"}
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  data-testid="tray-bubble-sound-toggle"
                  aria-pressed={!bubbleSettings.bubbleSoundEnabled}
                  aria-label={
                    bubbleSettings.bubbleSoundEnabled
                      ? "静音泡泡音效"
                      : "开启泡泡音效"
                  }
                  title={
                    bubbleSettings.bubbleSoundEnabled
                      ? "泡泡音效已开启 · 点击静音"
                      : "泡泡音效已静音 · 点击开启"
                  }
                  onClick={() => void handleToggleBubbleSound()}
                  className={cn(
                    "inline-flex h-5.5 w-5.5 items-center justify-center rounded-md border transition-colors cursor-pointer",
                    bubbleSettings.bubbleSoundEnabled
                      ? "border-border/75 bg-muted/55 text-foreground/80 hover:bg-accent hover:text-foreground"
                      : "border-border/60 bg-muted/35 text-muted-foreground/65 hover:bg-accent hover:text-foreground"
                  )}
                >
                  {bubbleSettings.bubbleSoundEnabled ? (
                    <Volume2 className="h-3 w-3" />
                  ) : (
                    <VolumeX className="h-3 w-3" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenMain("google_accounts")}
                  className="shrink-0 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
                >
                  管理账号
                </button>
              </div>
            </div>

            {visibleAccounts.length === 0 ? (
              <div className="mt-2 flex items-center justify-between gap-2.5 rounded-lg border border-dashed border-border bg-muted/35 px-2.5 py-2">
                <div className="min-w-0">
                  <div className="truncate text-[11.5px] font-medium text-foreground">
                    尚未添加 Google 账号
                  </div>
                  <div className="mt-0.5 truncate text-[10px] text-muted-foreground">
                    添加后可一键直达各账号常用服务
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleOpenMain("google_accounts")}
                  className="shrink-0 rounded-lg bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 cursor-pointer"
                >
                  去添加
                </button>
              </div>
            ) : (
              <div className="mt-2 max-h-[252px] space-y-1.5 overflow-y-auto pr-0.5">
                {visibleAccounts.map((acc) => (
                  <TrayAccountRow
                    key={acc.id}
                    acc={acc}
                    isExpanded={activeAccountId === acc.id}
                    isPinned={pinnedAccountId === acc.id}
                    registerAvatarRef={registerAvatarRef}
                    onAvatarMouseEnter={handleAvatarMouseEnter}
                    onAvatarMouseLeave={handleAvatarMouseLeave}
                    onAvatarPointerDown={handleAvatarPointerDown}
                    onAvatarClick={handleAvatarClick}
                    onAvatarFocus={handleAvatarFocus}
                    onRowKeyDown={handleRowKeyDown}
                  />
                ))}
              </div>
            )}
          </div>

          {/* 4. Conditional Real-Time Task Progress */}
          {taskSummary && taskSummary.active_count > 0 && (
            <button
              type="button"
              onClick={() => handleOpenMain("queue")}
              className="w-full space-y-1.5 rounded-xl border border-primary/30 bg-primary/8 p-2.5 text-left transition-colors hover:bg-primary/12 cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex min-w-0 items-center gap-1.5 font-medium text-primary">
                  <Spinner className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {taskSummary.items[0]?.app_name
                      ? `正在处理 ${taskSummary.items[0].app_name}`
                      : `${taskSummary.active_count} 个安装任务进行中`}
                  </span>
                </div>
                <span className="shrink-0 font-mono text-[11px] font-semibold text-primary tabular-nums">
                  {taskSummary.active_count} 项 · {taskSummary.average_progress}%
                </span>
              </div>
              <Progress value={taskSummary.average_progress} className="h-1.5" />
            </button>
          )}
        </div>

        {/* 5. Footer: Settings & Quit */}
        <div className="flex items-center justify-between gap-2 border-t border-border/80 bg-muted/30 px-2.5 py-2">
          <button
            type="button"
            onClick={() => handleOpenMain("settings")}
            className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-card hover:text-foreground cursor-pointer"
          >
            <Settings className="h-3 w-3" />
            设置
          </button>
          <button
            type="button"
            onClick={() => void api.quitApp()}
            className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive cursor-pointer"
          >
            <Power className="h-3 w-3" />
            退出
          </button>
        </div>
      </div>

      {/* Outer U-shaped elastic gravity bubble orbit */}
      <TrayBubbleRing
        account={activeAccount}
        items={bubbleItems}
        layout={layout}
        origin={bubbleOrigin}
        settings={bubbleSettings}
        theme={theme}
        launchingKey={launchingKey}
        onOpenService={(account, svc) => void handleOpenGoogleService(account, svc)}
        onBubbleHoverChange={handleBubbleHoverChange}
        onDragStateChange={handleBubbleDragStateChange}
        stageRef={stageRef}
      />
    </div>
  );

  if (!isBrowserPreview) {
    return stageContent;
  }

  return (
    <div className="flex min-h-full w-screen flex-col items-center justify-center gap-3 overflow-y-auto bg-background px-4 py-5 text-foreground">
      {stageContent}

      {/* Dev-only browser preview controls outside the 604px transparent stage */}
      <div className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-xs shadow-soft">
        <span className="font-medium text-muted-foreground">预览调试：</span>
        {(
          [
            ["light", "浅色"],
            ["dark", "深色"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => handleBrowserPreviewTheme(id)}
            className={cn(
              "rounded-md px-2 py-1 text-xs font-medium cursor-pointer",
              theme === id
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-muted-foreground hover:text-foreground"
            )}
          >
            {label}
          </button>
        ))}

        <span className="mx-0.5 h-3.5 w-px bg-border" />
        <span className="text-muted-foreground">站点数：</span>
        {([12, 18, 24, 30] as const).map((cnt) => (
          <button
            key={cnt}
            type="button"
            onClick={() => setPreviewSiteCount(cnt)}
            className={cn(
              "rounded-md px-2 py-1 font-mono text-xs font-medium cursor-pointer",
              previewSiteCount === cnt
                ? "bg-primary/15 text-primary ring-1 ring-primary/35"
                : "bg-muted text-muted-foreground hover:text-foreground"
            )}
          >
            {cnt}
          </button>
        ))}

        <button
          type="button"
          onClick={() =>
            setTaskSummary((prev) =>
              prev && prev.active_count > 0
                ? null
                : {
                    active_count: 2,
                    running_count: 1,
                    queued_count: 1,
                    average_progress: 64,
                    items: [
                      {
                        task_id: "demo-1",
                        app_name: "Raycast",
                        action: "install",
                        status: "running",
                        progress: 64,
                        stage: "downloading",
                      },
                    ],
                  }
            )
          }
          className={cn(
            "rounded-md border border-border px-2 py-1 text-xs cursor-pointer",
            taskSummary && taskSummary.active_count > 0
              ? "bg-primary/15 text-primary border-primary/30"
              : "bg-muted text-muted-foreground hover:text-foreground"
          )}
        >
          模拟任务进度
        </button>
        <button
          type="button"
          onClick={() => setPreviewHideAccounts((prev) => !prev)}
          className={cn(
            "rounded-md border border-border px-2 py-1 text-xs cursor-pointer",
            previewHideAccounts
              ? "bg-primary/15 text-primary border-primary/30"
              : "bg-muted text-muted-foreground hover:text-foreground"
          )}
        >
          {previewHideAccounts ? "恢复账号视图" : "模拟无账号"}
        </button>
      </div>

      {previewLastAction && (
        <div
          data-testid="preview-last-action"
          className="max-w-md break-all rounded-lg border border-primary/30 bg-primary/10 px-3 py-1.5 text-center text-xs font-medium text-primary"
        >
          {previewLastAction}
        </div>
      )}
    </div>
  );
}
