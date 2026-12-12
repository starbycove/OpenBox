import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { X } from "lucide-react";
import { api } from "./api";
import { CommandPalette } from "./components/CommandPalette";
import { PageErrorBoundary } from "./components/PageErrorBoundary";
import { RightToolRail, type RightPanelId } from "./components/RightToolRail";
import { Sidebar } from "./components/Sidebar";
import { StatusBar } from "./components/StatusBar";
import { Button } from "./components/ui/button";
import { Spinner } from "./components/ui/spinner";
import { isAppInList } from "./lib/appMatch";
import { NAV_LABELS, NAV_ORDER, WINDOWS_NAV_GROUPS, WINDOWS_NAV_ORDER, navLabel } from "./lib/nav";
import {
  THEME_CHANGED_EVENT,
  THEME_STORAGE_KEY,
  applyThemeToDom,
  isThemeMode,
  readStoredTheme,
} from "./lib/theme";
// The landing page ships in the main bundle; every other page is split into
// its own chunk and prefetched once the app is idle (see `prefetchPages`).
import { DiscoverPage, type DiscoverMode } from "./pages/DiscoverPage";
import { WingetDiscoverPage } from "./pages/WingetDiscoverPage";
import { WingetEnvPage } from "./pages/WingetEnvPage";
import { WingetInstalledPage } from "./pages/WingetInstalledPage";
import { WingetStarterPage } from "./pages/WingetStarterPage";
import type {
  AppItem,
  EnvLogEvent,
  EnvStatus,
  InstallProgressEvent,
  InstallTask,
  LanNoteItem,
  LanServerLogEntry,
  LanServerStatus,
  LocalAppCandidate,
  NavTab,
  ProxyConfig,
  SelfUpdateProgressEvent,
  OpenBoxProfile,
  ThemeMode,
  ToastNotice,
  TrayTaskSummary,
  UpdateCheckResult,
  WingetStatus,
} from "./types";

const SIDEBAR_STORAGE_KEY = "openbox-sidebar-collapsed-v1";

const pageLoaders = {
  starter: () =>
    import("./pages/StarterPackPage").then((m) => ({
      default: m.StarterPackPage,
    })),
  env: () => import("./pages/EnvPrepPage").then((m) => ({ default: m.EnvPrepPage })),
  proxy: () => import("./pages/ProxyPage").then((m) => ({ default: m.ProxyPage })),
  lan_server: () =>
    import("./pages/LanServerPage").then((m) => ({ default: m.LanServerPage })),
  apps: () => import("./pages/MyAppsPage").then((m) => ({ default: m.MyAppsPage })),
  queue: () => import("./pages/QueuePage").then((m) => ({ default: m.QueuePage })),
  dock: () => import("./pages/DockPage").then((m) => ({ default: m.DockPage })),
  google_accounts: () =>
    import("./pages/GoogleAccountsPage").then((m) => ({
      default: m.GoogleAccountsPage,
    })),
  tweaks: () =>
    import("./pages/QuickTweaksPage").then((m) => ({ default: m.QuickTweaksPage })),
  disk: () =>
    import("./pages/DiskUsagePage").then((m) => ({ default: m.DiskUsagePage })),
  settings: () =>
    import("./pages/SettingsPage").then((m) => ({ default: m.SettingsPage })),
};

const StarterPackPage = lazy(pageLoaders.starter);
const EnvPrepPage = lazy(pageLoaders.env);
const ProxyPage = lazy(pageLoaders.proxy);
const LanServerPage = lazy(pageLoaders.lan_server);
const MyAppsPage = lazy(pageLoaders.apps);
const QueuePage = lazy(pageLoaders.queue);
const DockPage = lazy(pageLoaders.dock);
const GoogleAccountsPage = lazy(pageLoaders.google_accounts);
const QuickTweaksPage = lazy(pageLoaders.tweaks);
const DiskUsagePage = lazy(pageLoaders.disk);
const SettingsPage = lazy(pageLoaders.settings);

/** Warm every page chunk in the background so tab switches never wait. */
function prefetchPages() {
  for (const load of Object.values(pageLoaders)) void load().catch(() => {});
}

const ACTION_LABELS: Record<InstallTask["action"], string> = {
  install: "安装",
  upgrade: "更新",
  uninstall: "卸载",
};

const MAX_INSTALL_CONCURRENCY = 5;

function clampConcurrency(value: number | undefined | null): number {
  const raw = value ?? MAX_INSTALL_CONCURRENCY;
  return Math.min(MAX_INSTALL_CONCURRENCY, Math.max(1, Math.round(raw)));
}

function PageFallback() {
  return (
    <div className="flex h-full items-center justify-center text-muted-foreground">
      <Spinner className="h-5 w-5" />
    </div>
  );
}

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>("discover");
  const [theme, setTheme] = useState<ThemeMode>(() => readStoredTheme());

  const [env, setEnv] = useState<EnvStatus | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [selfUpdating, setSelfUpdating] = useState(false);
  const [selfUpdateState, setSelfUpdateState] =
    useState<SelfUpdateProgressEvent | null>(null);
  const [profile, setProfile] = useState<OpenBoxProfile | null>(null);
  const [localApps, setLocalApps] = useState<LocalAppCandidate[]>([]);
  const [localScanning, setLocalScanning] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanVersion, setScanVersion] = useState(0);

  const [tasks, setTasks] = useState<InstallTask[]>([]);
  const [proxyConfig, setProxyConfig] = useState<ProxyConfig | null>(null);
  const proxyConfigRef = useRef<ProxyConfig | null>(null);
  proxyConfigRef.current = proxyConfig;
  const [lanServerStatus, setLanServerStatus] = useState<LanServerStatus | null>(null);
  const [envLogs, setEnvLogs] = useState<string[]>([]);
  const [installingBrew, setInstallingBrew] = useState(false);
  const [discoverMode, setDiscoverMode] = useState<DiscoverMode>("cn");
  const [rightPanel, setRightPanel] = useState<RightPanelId>(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [toast, setToast] = useState<ToastNotice | null>(null);
  const [googleAccountCount, setGoogleAccountCount] = useState(0);
  const [googleUnreadCount, setGoogleUnreadCount] = useState(0);
  const [runtimePlatform, setRuntimePlatform] = useState<string | null>(null);
  const [wingetStatus, setWingetStatus] = useState<WingetStatus | null>(null);
  const [windowsConcurrency, setWindowsConcurrency] = useState<number | null>(null);
  const [wingetLoading, setWingetLoading] = useState(false);

  const profileRef = useRef<OpenBoxProfile | null>(null);
  profileRef.current = profile;
  const tasksRef = useRef<InstallTask[]>([]);
  tasksRef.current = tasks;
  const cancelledTaskIdsRef = useRef<Set<string>>(new Set());
  const pendingQueueRef = useRef<Array<{ task: InstallTask; mirror: string }>>([]);
  const activeWorkersRef = useRef(0);
  const activeAppKeysRef = useRef<Set<string>>(new Set());
  const toastTimerRef = useRef<number | null>(null);
  const platformRef = useRef<string | null>(null);
  platformRef.current = runtimePlatform;
  const windowsConcurrencyRef = useRef<number | null>(null);
  windowsConcurrencyRef.current = windowsConcurrency;
  const isWindows = runtimePlatform === "windows";

  const showToast = useCallback((notice: Omit<ToastNotice, "id">) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast({ ...notice, id: String(Date.now()) });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 4200);
  }, []);

  useEffect(() => {
    applyThemeToDom(theme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
    void emit(THEME_CHANGED_EVENT, theme).catch(() => {});
  }, [theme]);

  const refreshEnv = useCallback(async () => {
    try {
      const [status, proxy, lanServer] = await Promise.all([
        api.getEnvStatus(),
        api.getProxyConfig().catch(() => null),
        api.getLanServerStatus().catch(() => null),
      ]);
      setEnv(status);
      if (proxy) setProxyConfig(proxy);
      if (lanServer) setLanServerStatus(lanServer);
    } catch (e) {
      console.error("getEnvStatus failed:", e);
    }
  }, []);

  const checkUpdate = useCallback(async () => {
    try {
      const res = await api.checkAppUpdate();
      setUpdateInfo(res);
      return res;
    } catch {
      return null;
    }
  }, []);

  const refreshLocalApps = useCallback(async () => {
    setLocalScanning(true);
    try {
      const list = await api.discoverLocalApps();
      setLocalApps(list);
    } catch (e) {
      console.error("discoverLocalApps failed:", e);
    } finally {
      setLocalScanning(false);
    }
  }, []);

  const refreshWinget = useCallback(async () => {
    setWingetLoading(true);
    try {
      const status = await api.getWingetStatus();
      setWingetStatus(status);
    } catch (e) {
      console.error("getWingetStatus failed:", e);
    } finally {
      setWingetLoading(false);
    }
  }, []);

  const refreshScan = useCallback(async (appsList?: AppItem[]) => {
    if (platformRef.current === "windows") return;
    refreshLocalApps();
    const target = appsList ?? profileRef.current?.apps ?? [];
    if (target.length === 0) return;
    setScanning(true);
    try {
      await api.scanInstalledApps(target);
      setScanVersion((v) => v + 1);
    } catch (e) {
      console.error("scanInstalledApps failed:", e);
    } finally {
      setScanning(false);
    }
  }, [refreshLocalApps]);

  useEffect(() => {
    let cancelled = false;
    api
      .getAppRuntimePlatform()
      .then((platform) => {
        if (!cancelled) setRuntimePlatform(platform);
      })
      .catch(() => {
        if (!cancelled) setRuntimePlatform("macos");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!runtimePlatform) return;
    document.title =
      runtimePlatform === "windows" ? "OpenBox" : "OpenBox — macOS 软件中心";
  }, [runtimePlatform]);

  useEffect(() => {
    if (runtimePlatform !== "windows") return;
    void refreshWinget();
    api
      .listGoogleAccounts()
      .then((accs) => setGoogleAccountCount(accs.length))
      .catch(() => {});
    api.getProxyConfig().then(setProxyConfig).catch(() => {});
    api.getLanServerStatus().then(setLanServerStatus).catch(() => {});
    api
      .getInstallConcurrency()
      .then((value) => setWindowsConcurrency(clampConcurrency(value)))
      .catch(() => setWindowsConcurrency(MAX_INSTALL_CONCURRENCY));
  }, [runtimePlatform, refreshWinget]);

  useEffect(() => {
    if (
      runtimePlatform === "windows" &&
      activeTab !== "settings" &&
      !WINDOWS_NAV_ORDER.includes(activeTab)
    ) {
      setActiveTab("discover");
    }
  }, [runtimePlatform, activeTab]);

  // Initial load
  useEffect(() => {
    if (!runtimePlatform || runtimePlatform === "windows") return;
    (async () => {
      await refreshEnv();
      checkUpdate();
      api
        .listGoogleAccounts()
        .then((accs) => setGoogleAccountCount(accs.length))
        .catch(() => {});
      try {
        const p = await api.loadProfile();
        setProfile(p);
        await refreshScan(p.apps);
      } catch (e) {
        console.error("loadProfile failed:", e);
      }
    })();
  }, [runtimePlatform, refreshEnv, refreshScan, checkUpdate]);

  // Listen to backend Tauri events
  useEffect(() => {
    const unlistenProgress = listen<InstallProgressEvent>(
      "install-progress",
      (event) => {
        const p = event.payload;
        setTasks((prev) =>
          prev.map((t) => {
            if (t.task_id !== p.task_id) return t;
            if (cancelledTaskIdsRef.current.has(p.task_id) && !p.done) return t;
            const nextStatus = p.done
              ? p.success
                ? "success"
                : "error"
              : "running";
            const nextLogs =
              p.replace_last && t.logs.length > 0
                ? [...t.logs.slice(0, -1), p.message]
                : [...t.logs.slice(-800), p.message];
            return {
              ...t,
              status: nextStatus,
              stage: p.stage,
              progress:
                p.progress !== null
                  ? p.progress
                  : p.done && p.success
                  ? 100
                  : p.replace_last
                  ? t.progress
                  : Math.min(92, t.progress + 3),
              logs: nextLogs,
              error: p.done && !p.success ? p.message : t.error,
            };
          })
        );
      }
    );

    const unlistenEnv = listen<EnvLogEvent>("env-log", (event) => {
      const p = event.payload;
      setEnvLogs((prev) => [...prev.slice(-150), p.line]);
      if (p.done) {
        setInstallingBrew(false);
        refreshEnv();
      }
    });

    const unlistenLanLog = listen<LanServerLogEntry>("lan-server-log", (event) => {
      const entry = event.payload;
      setLanServerStatus((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          request_count: prev.request_count + 1,
          recent_logs: [entry, ...prev.recent_logs].slice(0, 120),
        };
      });
    });

    const unlistenLanNote = listen<LanNoteItem>("lan-server-note", (event) => {
      const note = event.payload;
      setLanServerStatus((prev) => {
        if (!prev) return prev;
        if (prev.notes.some((n) => n.id === note.id)) return prev;
        return {
          ...prev,
          notes: [note, ...prev.notes].slice(0, 50),
        };
      });
    });

    const unlistenSelfUpdate = listen<SelfUpdateProgressEvent>(
      "self-update-progress",
      (event) => {
        const p = event.payload;
        setSelfUpdateState(p);
        if (p.done) {
          setSelfUpdating(false);
        }
      }
    );

    const unlistenNavigate = listen<string>("navigate-to-tab", (event) => {
      const next = event.payload;
      if (next && next in NAV_LABELS) {
        setActiveTab(next as NavTab);
      }
    });

    const unlistenProxy = listen<ProxyConfig>("proxy-config-changed", (event) => {
      setProxyConfig(event.payload);
    });

    const unlistenLanStatus = listen<LanServerStatus>(
      "lan-server-status-changed",
      (event) => {
        setLanServerStatus(event.payload);
      }
    );

    const unlistenTheme = listen<ThemeMode>(THEME_CHANGED_EVENT, (event) => {
      if (isThemeMode(event.payload)) {
        setTheme((prev) => (prev === event.payload ? prev : event.payload));
      }
    });

    const unlistenTaskReq = listen("tray-request-task-summary", () => {
      void emit("tray-task-summary", trayTaskSummaryRef.current).catch(() => {});
    });

    const unlistenConcurrency = listen<number>("install-concurrency-changed", (event) => {
      if (platformRef.current !== "windows") return;
      setWindowsConcurrency(clampConcurrency(event.payload));
    });

    return () => {
      unlistenProgress.then((fn) => fn());
      unlistenEnv.then((fn) => fn());
      unlistenLanLog.then((fn) => fn());
      unlistenLanNote.then((fn) => fn());
      unlistenSelfUpdate.then((fn) => fn());
      unlistenNavigate.then((fn) => fn());
      unlistenProxy.then((fn) => fn());
      unlistenLanStatus.then((fn) => fn());
      unlistenTheme.then((fn) => fn());
      unlistenTaskReq.then((fn) => fn());
      unlistenConcurrency.then((fn) => fn());
    };
  }, [refreshEnv]);

  const persistProfile = useCallback(async (next: OpenBoxProfile) => {
    setProfile(next);
    try {
      const saved = await api.saveProfile(next);
      setProfile(saved);
    } catch (e) {
      console.error("saveProfile failed:", e);
    }
  }, []);

  const getInstallConcurrency = useCallback(
    () =>
      platformRef.current === "windows"
        ? clampConcurrency(windowsConcurrencyRef.current)
        : clampConcurrency(profileRef.current?.install_concurrency),
    []
  );

  const drainTaskQueue = useCallback(() => {
    const maxConcurrency = getInstallConcurrency();
    while (
      activeWorkersRef.current < maxConcurrency &&
      pendingQueueRef.current.length > 0
    ) {
      const next = pendingQueueRef.current.shift();
      if (!next) break;
      const { task: t, mirror } = next;
      const appKey = `${t.action}:${t.app.id}`;

      if (cancelledTaskIdsRef.current.has(t.task_id)) {
        cancelledTaskIdsRef.current.delete(t.task_id);
        activeAppKeysRef.current.delete(appKey);
        continue;
      }

      activeWorkersRef.current += 1;
      const activeProxyUrl =
        proxyConfigRef.current?.enabled && proxyConfigRef.current.url
          ? proxyConfigRef.current.url
          : null;
      setTasks((prev) =>
        prev.map((x) =>
          x.task_id === t.task_id
            ? { ...x, status: "running", progress: 8, proxy_url: activeProxyUrl }
            : x
        )
      );

      void (async () => {
        let succeeded = false;
        try {
          if (t.action === "install") {
            await api.installApp(t.task_id, t.app, mirror);
          } else if (t.action === "upgrade") {
            await api.upgradeApp(t.task_id, t.app, mirror);
          } else {
            await api.uninstallApp(t.task_id, t.app);
          }
          succeeded = true;
          setTasks((prev) =>
            prev.map((x) =>
              x.task_id === t.task_id
                ? { ...x, status: "success", progress: 100 }
                : x
            )
          );
        } catch (e) {
          const isCancelled = cancelledTaskIdsRef.current.has(t.task_id);
          cancelledTaskIdsRef.current.delete(t.task_id);
          const errText = isCancelled ? "已手动终止" : String(e);
          setTasks((prev) =>
            prev.map((x) => {
              if (x.task_id !== t.task_id) return x;
              const lastLog = x.logs[x.logs.length - 1];
              return {
                ...x,
                status: "error",
                stage: isCancelled ? "cancelled" : x.stage,
                error: errText,
                logs: lastLog === errText ? x.logs : [...x.logs.slice(-800), errText],
              };
            })
          );
          if (!isCancelled) {
            const actionText = ACTION_LABELS[t.action];
            const fallbackUrl =
              t.action === "uninstall"
                ? null
                : t.app.website?.trim() ||
                  (t.app.github_repo?.trim()
                    ? `https://github.com/${t.app.github_repo.trim().replace(/^\/+|\/+$/g, "")}/releases`
                    : null);
            showToast({
              title: `${t.app.name} ${actionText}失败`,
              description: fallbackUrl
                ? `可前往官网手动下载：${fallbackUrl}`
                : "请展开安装队列查看完整命令行日志",
              actionLabel: fallbackUrl ? "打开官网" : "查看日志",
              onAction: () => {
                if (fallbackUrl) {
                  void api.openExternal(fallbackUrl);
                } else {
                  setActiveTab("queue");
                }
              },
            });
          }
        } finally {
          activeWorkersRef.current = Math.max(0, activeWorkersRef.current - 1);
          activeAppKeysRef.current.delete(appKey);
          if (succeeded) {
            const actionText = ACTION_LABELS[t.action];
            showToast({
              title: `${t.app.name} ${actionText}完成`,
            });
          }
          void refreshScan();
          drainTaskQueue();
        }
      })();
    }
  }, [getInstallConcurrency, refreshScan, showToast]);

  const enqueueAndRun = useCallback(
    async (items: AppItem[], action: "install" | "upgrade" | "uninstall") => {
      if (items.length === 0) return;
      const mirror =
        profileRef.current?.mirror_preset || env?.mirror_preset || "tsinghua";
      const concurrency = getInstallConcurrency();

      const actionText = ACTION_LABELS[action];

      // Deduplicate against currently queued/running tasks for the same app
      const freshItems: AppItem[] = [];
      for (const app of items) {
        const key = `${action}:${app.id}`;
        if (!activeAppKeysRef.current.has(key)) {
          activeAppKeysRef.current.add(key);
          freshItems.push(app);
        }
      }
      if (freshItems.length === 0) {
        showToast({ title: "所选软件已在安装队列中" });
        return;
      }

      const newTasks: InstallTask[] = freshItems.map((app) => ({
        task_id: `${action}-${app.id}-${Date.now()}-${Math.random()
          .toString(36)
          .slice(2, 6)}`,
        app,
        action,
        status: "queued",
        progress: 2,
        stage: "queued",
        logs: [`已加入队列：${app.name}`],
      }));

      setTasks((prev) => [...newTasks, ...prev]);
      for (const task of newTasks) {
        pendingQueueRef.current.push({ task, mirror });
      }

      // Non-intrusive toast instead of yanking user away from current page
      showToast({
        title:
          freshItems.length === 1
            ? `开始后台${actionText} ${freshItems[0].name}`
            : `已将 ${freshItems.length} 个软件加入后台${actionText}队列`,
        description:
          concurrency > 1
            ? `最多同时并发 ${concurrency} 个任务，完成后自动更新状态`
            : "任务将按顺序依次执行，完成后自动更新状态",
        actionLabel: "查看队列",
        onAction: () => setActiveTab("queue"),
      });

      drainTaskQueue();
    },
    [drainTaskQueue, env?.mirror_preset, getInstallConcurrency, showToast]
  );

  const handleAddAppsBatch = useCallback(
    async (items: AppItem[]) => {
      const current = profileRef.current;
      if (!current || items.length === 0) return;

      const toAdd = items.filter((item) => !isAppInList(current.apps, item));
      if (toAdd.length === 0) {
        showToast({ title: "软件已在「我的清单」中" });
        return;
      }

      const nextGroups = [...current.groups];
      for (const item of toAdd) {
        if (!nextGroups.includes(item.group)) nextGroups.push(item.group);
      }

      const next: OpenBoxProfile = {
        ...current,
        groups: nextGroups,
        apps: [...current.apps, ...toAdd],
      };
      await persistProfile(next);
      await refreshScan(next.apps);
      showToast({
        title:
          toAdd.length === 1
            ? `已将 ${toAdd[0].name} 加入清单`
            : `已导入 ${toAdd.length} 款软件到清单`,
      });
    },
    [persistProfile, refreshScan, showToast]
  );

  const handleAddToList = useCallback(
    async (item: AppItem) => {
      await handleAddAppsBatch([item]);
    },
    [handleAddAppsBatch]
  );

  const handleCancelTask = useCallback(
    async (taskId: string) => {
      cancelledTaskIdsRef.current.add(taskId);
      const target = tasksRef.current.find((t) => t.task_id === taskId);
      if (target) {
        activeAppKeysRef.current.delete(`${target.action}:${target.app.id}`);
      }
      pendingQueueRef.current = pendingQueueRef.current.filter(
        (entry) => entry.task.task_id !== taskId
      );
      setTasks((prev) =>
        prev.map((x) =>
          x.task_id === taskId && (x.status === "queued" || x.status === "running")
            ? {
                ...x,
                status: "error",
                stage: "cancelled",
                error: "已手动终止",
                logs: [...x.logs, "正在终止任务..."],
              }
            : x
        )
      );
      try {
        await api.cancelInstallTask(taskId);
      } catch (e) {
        console.error("cancelInstallTask failed:", e);
      }
      showToast({ title: "已终止任务" });
    },
    [showToast]
  );

  const handleCancelAllTasks = useCallback(async () => {
    const active = tasksRef.current.filter(
      (t) => t.status === "queued" || t.status === "running"
    );
    if (active.length === 0) return;
    for (const t of active) {
      cancelledTaskIdsRef.current.add(t.task_id);
    }
    pendingQueueRef.current = [];
    activeAppKeysRef.current.clear();
    setTasks((prev) =>
      prev.map((x) =>
        x.status === "queued" || x.status === "running"
          ? {
              ...x,
              status: "error",
              stage: "cancelled",
              error: "已手动终止",
              logs: [...x.logs, "已手动终止"],
            }
          : x
      )
    );
    await Promise.allSettled(active.map((t) => api.cancelInstallTask(t.task_id)));
    showToast({ title: `已终止全部 ${active.length} 个进行中任务` });
  }, [showToast]);

  const handleChangeInstallConcurrency = useCallback(
    async (value: number) => {
      const clamped = clampConcurrency(value);
      if (platformRef.current === "windows") {
        try {
          const saved = await api.setInstallConcurrency(clamped);
          const next = clampConcurrency(saved);
          windowsConcurrencyRef.current = next;
          setWindowsConcurrency(next);
        } catch (e) {
          console.error("setInstallConcurrency failed:", e);
        }
        drainTaskQueue();
        return;
      }
      const current = profileRef.current;
      if (!current) return;
      const next: OpenBoxProfile = {
        ...current,
        install_concurrency: clamped,
      };
      profileRef.current = next;
      await persistProfile(next);
      drainTaskQueue();
    },
    [drainTaskQueue, persistProfile]
  );

  const handleInstallHomebrew = async (mirror: string) => {
    setInstallingBrew(true);
    setEnvLogs([]);
    try {
      await api.installHomebrew(mirror);
    } catch (e) {
      setEnvLogs((prev) => [...prev, String(e)]);
      setInstallingBrew(false);
    }
  };

  const handleCancelHomebrew = async () => {
    try {
      await api.cancelHomebrewInstall();
    } catch (e) {
      console.error("cancelHomebrewInstall failed:", e);
    } finally {
      setInstallingBrew(false);
      showToast({ title: "已终止 Homebrew 安装" });
    }
  };

  const handleChangeMirror = async (mirror: string) => {
    await api.setBrewMirror(mirror);
    if (profile) {
      await persistProfile({ ...profile, mirror_preset: mirror });
    }
    await refreshEnv();
  };

  const handleSelfUpdate = useCallback(async () => {
    if (!updateInfo?.download_url) {
      if (updateInfo?.release_url) {
        void api.openExternal(updateInfo.release_url);
      }
      return;
    }
    if (selfUpdating) return;
    setSelfUpdating(true);
    setSelfUpdateState({
      stage: "downloading",
      message: "正在准备更新...",
      progress: 2,
      done: false,
      success: false,
    });
    try {
      await api.installAppUpdate(updateInfo.download_url);
    } catch (e) {
      const msg = String(e);
      setSelfUpdating(false);
      setSelfUpdateState({
        stage: "error",
        message: msg,
        progress: 0,
        done: true,
        success: false,
      });
      showToast({
        title: "自动更新失败",
        description: msg,
        actionLabel: "打开官网",
        onAction: () => {
          if (updateInfo?.release_url) {
            void api.openExternal(updateInfo.release_url);
          }
        },
      });
    }
  }, [selfUpdating, showToast, updateInfo]);

  // Prefetch the lazily split pages once the first screen has settled.
  useEffect(() => {
    const ric = window.requestIdleCallback as
      | ((cb: () => void, opts?: { timeout: number }) => number)
      | undefined;
    if (ric) {
      const id = ric(prefetchPages, { timeout: 3000 });
      return () => window.cancelIdleCallback?.(id);
    }
    const id = window.setTimeout(prefetchPages, 1500);
    return () => window.clearTimeout(id);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, sidebarCollapsed ? "1" : "0");
    } catch {
      // ignore
    }
  }, [sidebarCollapsed]);

  // Global shortcuts: ⌘K palette · ⌘1…⌘9 pages · ⌘, settings · ⌘J tasks · ⌘B sidebar
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (key === "k") {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
        return;
      }
      if (/^[1-9]$/.test(key)) {
        const order = platformRef.current === "windows" ? WINDOWS_NAV_ORDER : NAV_ORDER;
        const tab = order[Number(key) - 1];
        if (tab) {
          e.preventDefault();
          setCommandOpen(false);
          setActiveTab(tab);
        }
        return;
      }
      if (key === ",") {
        e.preventDefault();
        setCommandOpen(false);
        setActiveTab("settings");
      } else if (key === "j") {
        e.preventDefault();
        setRightPanel((prev) => (prev === "activity" ? null : "activity"));
      } else if (key === "b") {
        e.preventDefault();
        setSidebarCollapsed((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const activeTaskCount = useMemo(
    () =>
      tasks.filter((t) => t.status === "queued" || t.status === "running").length,
    [tasks]
  );

  const activeTaskProgress = useMemo(() => {
    const active = tasks.filter((t) => t.status === "queued" || t.status === "running");
    if (active.length === 0) return 0;
    return active.reduce((sum, t) => sum + t.progress, 0) / active.length;
  }, [tasks]);

  const trayTaskSummary = useMemo<TrayTaskSummary>(() => {
    const active = tasks.filter((t) => t.status === "queued" || t.status === "running");
    const runningCount = active.filter((t) => t.status === "running").length;
    const queuedCount = active.length - runningCount;
    const averageProgress =
      active.length === 0
        ? 0
        : Math.round(active.reduce((sum, t) => sum + t.progress, 0) / active.length);
    return {
      active_count: active.length,
      running_count: runningCount,
      queued_count: queuedCount,
      average_progress: averageProgress,
      items: active.slice(0, 3).map((t) => ({
        task_id: t.task_id,
        app_name: t.app.name,
        action: t.action,
        status: t.status === "running" ? "running" : "queued",
        progress: t.progress,
        stage: t.stage,
      })),
    };
  }, [tasks]);

  const trayTaskSummaryRef = useRef<TrayTaskSummary>(trayTaskSummary);
  trayTaskSummaryRef.current = trayTaskSummary;

  useEffect(() => {
    void emit("tray-task-summary", trayTaskSummary).catch(() => {});
  }, [trayTaskSummary]);

  const installConcurrency = isWindows
    ? clampConcurrency(windowsConcurrency)
    : clampConcurrency(profile?.install_concurrency);

  const manageableLocalApps = useMemo(
    () =>
      localApps.filter(
        (a) => a.app_name !== "OpenBox.app" && a.app_name !== "Open Box.app"
      ),
    [localApps]
  );
  const installedCount = manageableLocalApps.length;
  const installableCount = manageableLocalApps.length;

  if (runtimePlatform == null) {
    return (
      <div className="flex h-screen items-center justify-center bg-background text-muted-foreground">
        <Spinner className="h-5 w-5" />
      </div>
    );
  }

  return (
    <div className="relative flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <Sidebar
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          env={env}
          proxyConfig={proxyConfig}
          lanServerStatus={lanServerStatus}
          updateInfo={updateInfo}
          selfUpdateState={selfUpdateState}
          selfUpdating={selfUpdating}
          onSelfUpdate={handleSelfUpdate}
          activeTaskCount={activeTaskCount}
          activeTaskProgress={activeTaskProgress}
          installedCount={installedCount}
          totalAppsCount={installableCount}
          googleAccountCount={googleAccountCount}
          googleUnreadCount={googleUnreadCount}
          theme={theme}
          onChangeTheme={setTheme}
          onOpenCommandPalette={() => setCommandOpen(true)}
          onOpenActivity={() =>
            setRightPanel((prev) => (prev === "activity" ? null : "activity"))
          }
          collapsed={sidebarCollapsed}
          onToggleCollapsed={() => setSidebarCollapsed((prev) => !prev)}
          navGroups={isWindows ? WINDOWS_NAV_GROUPS : undefined}
          shortcutMod={isWindows ? "Ctrl" : "⌘"}
          shortcutOrder={isWindows ? WINDOWS_NAV_ORDER : undefined}
          showSettings
          reserveTrafficLightSpace={!isWindows}
        />

        <main className="@container min-w-0 flex-1 overflow-hidden bg-background">
          <PageErrorBoundary key={activeTab} pageLabel={navLabel(activeTab)}>
          <Suspense fallback={<PageFallback />}>
          {isWindows && activeTab === "starter" && (
            <WingetStarterPage
              tasks={tasks}
              winget={wingetStatus}
              onInstall={(item) => enqueueAndRun([item], "install")}
              onOpenEnv={() => setActiveTab("env")}
            />
          )}
          {isWindows && activeTab === "discover" && (
            <WingetDiscoverPage
              tasks={tasks}
              winget={wingetStatus}
              onInstall={(item) => enqueueAndRun([item], "install")}
              onOpenEnv={() => setActiveTab("env")}
            />
          )}
          {isWindows && activeTab === "apps" && (
            <WingetInstalledPage
              tasks={tasks}
              winget={wingetStatus}
              onUpgrade={(item) => enqueueAndRun([item], "upgrade")}
              onUninstall={(item) => enqueueAndRun([item], "uninstall")}
              onOpenEnv={() => setActiveTab("env")}
            />
          )}
          {isWindows && activeTab === "google_accounts" && (
            <GoogleAccountsPage
              platform="windows"
              showToast={showToast}
              onSummaryChange={(accCount, unreadCount) => {
                setGoogleAccountCount(accCount);
                setGoogleUnreadCount(unreadCount);
              }}
            />
          )}
          {isWindows && activeTab === "env" && (
            <WingetEnvPage
              status={wingetStatus}
              loading={wingetLoading}
              onRefresh={() => void refreshWinget()}
            />
          )}
          {isWindows && activeTab === "proxy" && (
            <ProxyPage
              proxyConfig={proxyConfig}
              onProxyChange={setProxyConfig}
              platform="windows"
            />
          )}
          {isWindows && activeTab === "lan_server" && (
            <LanServerPage
              status={lanServerStatus}
              onStatusChange={setLanServerStatus}
              platform="windows"
            />
          )}
          {isWindows && activeTab === "settings" && (
            <SettingsPage
              platform="windows"
              env={env}
              profile={profile}
              updateInfo={updateInfo}
              selfUpdateState={selfUpdateState}
              selfUpdating={selfUpdating}
              onSelfUpdate={handleSelfUpdate}
              theme={theme}
              onChangeTheme={setTheme}
              installConcurrency={installConcurrency}
              onChangeInstallConcurrency={handleChangeInstallConcurrency}
              onCheckUpdate={checkUpdate}
              onProfileUpdated={() => {}}
            />
          )}
          {isWindows && activeTab === "queue" && (
            <QueuePage
              tasks={tasks}
              installConcurrency={installConcurrency}
              hideMacShortcuts
              onRetry={(item, action) => enqueueAndRun([item], action)}
              onCancelTask={handleCancelTask}
              onCancelAll={handleCancelAllTasks}
              onClearFinished={() =>
                setTasks((prev) =>
                  prev.filter((t) => t.status === "queued" || t.status === "running")
                )
              }
              onGoDiscover={() => setActiveTab("discover")}
            />
          )}

          {!isWindows && activeTab === "starter" && (
            <StarterPackPage
              env={env}
              tasks={tasks}
              scanVersion={scanVersion}
              onInstallApps={(items) => enqueueAndRun(items, "install")}
              onAddAppsBatch={handleAddAppsBatch}
              onGoEnv={() => setActiveTab("env")}
            />
          )}

          {!isWindows && activeTab === "env" && (
            <EnvPrepPage
              env={env}
              profile={profile}
              envLogs={envLogs}
              installingBrew={installingBrew}
              onRefreshEnv={refreshEnv}
              onInstallHomebrew={handleInstallHomebrew}
              onCancelHomebrew={handleCancelHomebrew}
              onChangeMirror={handleChangeMirror}
            />
          )}

          {!isWindows && activeTab === "proxy" && (
            <ProxyPage
              proxyConfig={proxyConfig}
              onProxyChange={setProxyConfig}
            />
          )}

          {!isWindows && activeTab === "lan_server" && (
            <LanServerPage
              status={lanServerStatus}
              onStatusChange={setLanServerStatus}
            />
          )}

          {!isWindows && activeTab === "discover" && (
          <DiscoverPage
            mode={discoverMode}
            onChangeMode={setDiscoverMode}
            groups={profile?.groups || []}
            existingApps={profile?.apps || []}
            scanVersion={scanVersion}
            tasks={tasks}
            onAddToList={handleAddToList}
            onDirectInstall={(item) => {
              handleAddToList(item);
              enqueueAndRun([item], "install");
            }}
          />
        )}

        {!isWindows && activeTab === "apps" && (
          <MyAppsPage
            localApps={manageableLocalApps}
            localScanning={localScanning}
            groups={profile?.groups || []}
            apps={profile?.apps || []}
            scanning={scanning}
            env={env}
            tasks={tasks}
            onRefreshScan={() => refreshScan()}
            onUpgradeApps={(items) => enqueueAndRun(items, "upgrade")}
            onUninstallApp={(item) => enqueueAndRun([item], "uninstall")}
            onGoSettings={() => setActiveTab("settings")}
          />
        )}

        {!isWindows && activeTab === "queue" && (
          <QueuePage
            tasks={tasks}
            env={env}
            proxyConfig={proxyConfig}
            installConcurrency={installConcurrency}
            onRetry={(item, action) => enqueueAndRun([item], action)}
            onCancelTask={handleCancelTask}
            onCancelAll={handleCancelAllTasks}
            onClearFinished={() =>
              setTasks((prev) =>
                prev.filter((t) => t.status === "queued" || t.status === "running")
              )
            }
            onGoSettings={() => setActiveTab("settings")}
            onGoProxy={() => setActiveTab("proxy")}
            onGoDiscover={() => setActiveTab("discover")}
          />
        )}

        {!isWindows && activeTab === "dock" && (
          <DockPage
            localApps={localApps}
          />
        )}

        {!isWindows && activeTab === "google_accounts" && (
          <GoogleAccountsPage
            showToast={showToast}
            onSummaryChange={(accCount, unreadCount) => {
              setGoogleAccountCount(accCount);
              setGoogleUnreadCount(unreadCount);
            }}
          />
        )}

        {!isWindows && activeTab === "tweaks" && <QuickTweaksPage section="input" />}
        {!isWindows && activeTab === "tweaks_finder" && <QuickTweaksPage section="finder" />}
        {!isWindows && activeTab === "tweaks_repair" && <QuickTweaksPage section="repair" />}

        {!isWindows && activeTab === "disk" && <DiskUsagePage showToast={showToast} />}

          {!isWindows && activeTab === "settings" && (
          <SettingsPage
            env={env}
            profile={profile}
            updateInfo={updateInfo}
            selfUpdateState={selfUpdateState}
            selfUpdating={selfUpdating}
            onSelfUpdate={handleSelfUpdate}
            theme={theme}
            onChangeTheme={setTheme}
            installConcurrency={installConcurrency}
            onChangeInstallConcurrency={handleChangeInstallConcurrency}
            envLogs={envLogs}
            installingBrew={installingBrew}
            onRefreshEnv={refreshEnv}
            onCheckUpdate={checkUpdate}
            onInstallHomebrew={handleInstallHomebrew}
            onCancelHomebrew={handleCancelHomebrew}
            onChangeMirror={handleChangeMirror}
            onProfileUpdated={(next) => {
              setProfile(next);
              refreshScan(next.apps);
            }}
          />
        )}
          </Suspense>
          </PageErrorBoundary>
        </main>

        <RightToolRail
          activePanel={rightPanel}
          onChangePanel={setRightPanel}
          tasks={tasks}
          activeTaskCount={activeTaskCount}
          onCancelTask={handleCancelTask}
          onCancelAllTasks={handleCancelAllTasks}
          shortcutMod={isWindows ? "Ctrl" : "⌘"}
          onGoQueue={() => {
            setRightPanel(null);
            setActiveTab("queue");
          }}
        />
      </div>

      <StatusBar
        activeTab={activeTab}
        env={env}
        proxyConfig={proxyConfig}
        lanServerStatus={lanServerStatus}
        updateInfo={updateInfo}
        activeTaskCount={activeTaskCount}
        installedCount={installedCount}
        totalAppsCount={installableCount}
        onSelectTab={setActiveTab}
        onOpenActivity={() =>
          setRightPanel((prev) => (prev === "activity" ? null : "activity"))
        }
        platform={runtimePlatform}
        winget={wingetStatus}
      />

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onSelectDiscoverMode={setDiscoverMode}
        theme={theme}
        onChangeTheme={setTheme}
        onRefreshScan={() => void refreshScan()}
        onOpenActivity={() => setRightPanel("activity")}
        onOpenFullDiskAccess={() => void api.openSystemPane("full_disk_access")}
        windowsShell={isWindows}
        shortcutMod={isWindows ? "Ctrl" : "⌘"}
        shortcutOrder={isWindows ? WINDOWS_NAV_ORDER : undefined}
      />

      {/* Non-intrusive bottom-right Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          key={toast.id}
          className="animate-sb-slide-in shadow-float fixed right-5 bottom-11 z-50 flex max-w-sm items-center gap-3 overflow-hidden rounded-xl bg-popover/95 py-2.5 pr-2 pl-3.5 backdrop-blur-xl">
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold text-foreground">
              {toast.title}
            </div>
            {toast.description && (
              <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                {toast.description}
              </div>
            )}
          </div>
          {toast.actionLabel && toast.onAction && (
            <Button
              size="sm"
              variant="secondary"
              className="h-7 shrink-0 text-xs"
              onClick={() => {
                toast.onAction?.();
                setToast(null);
              }}
            >
              {toast.actionLabel}
            </Button>
          )}
          <button
            type="button"
            aria-label="关闭通知"
            onClick={() => setToast(null)}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
