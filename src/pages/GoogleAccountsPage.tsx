import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Chrome,
  Copy,
  Edit3,
  FolderOpen,
  Gamepad2,
  Globe,
  GripVertical,
  HardDrive,
  KeyRound,
  Lock,
  Mail,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { api } from "@/api";
import { QuickSiteIcon } from "@/components/QuickSiteIcon";
import { QuickSitesEditor } from "@/components/QuickSitesEditor";
import { isGameSite } from "@/lib/quickSites";
import { useQuickSites } from "@/lib/useQuickSites";
import { buildGoogleServiceUrl } from "@/lib/googleServices";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type {
  AppSigningMode,
  ChromeProfileInfo,
  ChromeSyncResult,
  GoogleAccountView,
  GoogleQuickLink,
  SaveGoogleAccountInput,
  ToastNotice,
  TotpCodeView,
} from "@/types";

interface GoogleAccountsPageProps {
  showToast: (notice: Omit<ToastNotice, "id">) => void;
  onSummaryChange?: (accountCount: number, unreadCount: number) => void;
  platform?: "macos" | "windows";
}

type AccountSortMode =
  | "custom"
  | "label_asc"
  | "label_desc"
  | "email_asc"
  | "created_desc";

const PRESET_COLORS = [
  "#2563eb",
  "#10b981",
  "#f59e0b",
  "#8b5cf6",
  "#ec4899",
  "#06b6d4",
  "#ef4444",
  "#64748b",
];

const PRESET_TAGS = ["主号", "工作", "美区", "AI", "开发", "备用"];
const ACCOUNT_PAGE_SIZE_OPTIONS = [5, 8, 15, 30] as const;
const CHROME_LAST_SYNC_STORAGE_KEY = "openbox-chrome-last-sync-at-v1";
const TCC_RESET_CMD =
  "tccutil reset SystemPolicyAllFiles com.starbycove.openbox";
const COMMON_CHROME_PROFILE_DIRS = [
  "Default",
  "Profile 1",
  "Profile 2",
  "Profile 3",
] as const;

function hasPriorChromeSync(): boolean {
  try {
    return Boolean(localStorage.getItem(CHROME_LAST_SYNC_STORAGE_KEY));
  } catch {
    return false;
  }
}

function markChromeSyncSucceeded(): void {
  try {
    localStorage.setItem(
      CHROME_LAST_SYNC_STORAGE_KEY,
      new Date().toISOString()
    );
  } catch {
    // ignore
  }
}

function isSafeProfileDirInput(dir: string): boolean {
  const trimmed = dir.trim();
  return (
    !trimmed.includes("/") &&
    !trimmed.includes("\\") &&
    !trimmed.includes("..")
  );
}

function getPageNumbers(
  current: number,
  total: number
): (number | "ellipsis")[] {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages: (number | "ellipsis")[] = [1];
  const left = Math.max(2, current - 1);
  const right = Math.min(total - 1, current + 1);
  if (left > 2) pages.push("ellipsis");
  for (let p = left; p <= right; p += 1) {
    pages.push(p);
  }
  if (right < total - 1) pages.push("ellipsis");
  pages.push(total);
  return pages;
}

interface AccountFormState {
  id: string | null;
  email: string;
  label: string;
  tagsText: string;
  color: string;
  chromeProfileDir: string;
  chromeProfileName: string;
  avatarDataUrl: string;
  recoveryEmail: string;
  subscriptionNote: string;
  notes: string;
  customLinks: GoogleQuickLink[];
  hasTotp: boolean;
  totpInput: string;
  clearTotp: boolean;
}

function emptyFormState(): AccountFormState {
  return {
    id: null,
    email: "",
    label: "",
    tagsText: "",
    color: PRESET_COLORS[0],
    chromeProfileDir: "",
    chromeProfileName: "",
    avatarDataUrl: "",
    recoveryEmail: "",
    subscriptionNote: "",
    notes: "",
    customLinks: [],
    hasTotp: false,
    totpInput: "",
    clearTotp: false,
  };
}

function accountToForm(acc: GoogleAccountView): AccountFormState {
  return {
    id: acc.id,
    email: acc.email,
    label: acc.label,
    tagsText: acc.tags.join(", "),
    color: acc.color || PRESET_COLORS[0],
    chromeProfileDir: acc.chrome_profile_dir || "",
    chromeProfileName: acc.chrome_profile_name || "",
    avatarDataUrl: acc.avatar_data_url || "",
    recoveryEmail: acc.recovery_email || "",
    subscriptionNote: acc.subscription_note || "",
    notes: acc.notes || "",
    customLinks: acc.custom_links || [],
    hasTotp: acc.has_totp,
    totpInput: "",
    clearTotp: false,
  };
}

function formatTotpCode(code: string): string {
  if (code.length === 6) return `${code.slice(0, 3)} ${code.slice(3)}`;
  if (code.length === 8) return `${code.slice(0, 4)} ${code.slice(4)}`;
  return code;
}

export function GoogleAccountsPage({
  showToast,
  onSummaryChange,
  platform = "macos",
}: GoogleAccountsPageProps) {
  const [accounts, setAccounts] = useState<GoogleAccountView[]>([]);
  const { sites: quickSites, saveSites: saveQuickSites } = useQuickSites();
  /** The account whose game platform links are unfolded. */
  const [gamesOpenFor, setGamesOpenFor] = useState<string | null>(null);
  const [quickSitesEditorOpen, setQuickSitesEditorOpen] = useState(false);
  const [loadingAccounts, setLoadingAccounts] = useState(true);
  const [chromeProfiles, setChromeProfiles] = useState<ChromeProfileInfo[]>([]);
  const [scanningChrome, setScanningChrome] = useState(false);
  const [importingFromPath, setImportingFromPath] = useState(false);
  const [chromePermGuide, setChromePermGuide] = useState<{
    signingMode: AppSigningMode;
    message: string | null;
  } | null>(null);

  const [totpMap, setTotpMap] = useState<Record<string, TotpCodeView>>({});
  const totpMapRef = useRef(totpMap);
  totpMapRef.current = totpMap;
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [selectedTag, setSelectedTag] = useState<string>("all");
  const [sortBy, setSortBy] = useState<AccountSortMode>("custom");
  const [accountPage, setAccountPage] = useState(1);
  const [accountPageSize, setAccountPageSize] = useState<number>(8);

  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState<AccountFormState>(emptyFormState);
  const [savingForm, setSavingForm] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const totpFetchingRef = useRef(false);

  const refreshTotpCodes = useCallback(async () => {
    if (totpFetchingRef.current) return;
    totpFetchingRef.current = true;
    try {
      const list = await api.getTotpCodes();
      const map: Record<string, TotpCodeView> = {};
      for (const item of list) {
        map[item.account_id] = item;
      }
      setTotpMap(map);
    } catch (e) {
      console.error("getTotpCodes failed:", e);
    } finally {
      totpFetchingRef.current = false;
    }
  }, []);

  const loadAccounts = useCallback(async () => {
    setLoadingAccounts(true);
    try {
      const accs = await api.listGoogleAccounts();
      setAccounts(accs);
      if (accs.some((a) => a.has_totp)) {
        await refreshTotpCodes();
      } else {
        setTotpMap({});
      }
    } catch (e) {
      showToast({ title: "加载 Google 账号失败", description: String(e) });
    } finally {
      setLoadingAccounts(false);
    }
  }, [refreshTotpCodes, showToast]);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  useEffect(() => {
    onSummaryChange?.(accounts.length, 0);
  }, [accounts.length, onSummaryChange]);

  const hasAnyTotp = useMemo(() => accounts.some((a) => a.has_totp), [accounts]);
  useEffect(() => {
    if (!hasAnyTotp) return;
    const timer = window.setInterval(() => {
      // Decide on the refresh from the current state, outside the updater:
      // updaters must stay pure (StrictMode runs them twice, React may defer them).
      const current = totpMapRef.current;
      const needRefresh = Object.values(current).some((item) => item.remaining_seconds <= 1);
      setTotpMap((prev) => {
        const next: Record<string, TotpCodeView> = {};
        for (const [id, item] of Object.entries(prev)) {
          next[id] = { ...item, remaining_seconds: Math.max(0, item.remaining_seconds - 1) };
        }
        return next;
      });
      if (needRefresh) {
        void refreshTotpCodes();
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasAnyTotp, refreshTotpCodes]);

  const handleCopy = async (key: string, value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((curr) => (curr === key ? null : curr));
      }, 1600);
      showToast({ title: `已复制 ${label}` });
    } catch {
      showToast({ title: "复制失败", description: "请检查剪贴板权限" });
    }
  };

  const handleOpenService = async (
    chromeProfileDir: string | null | undefined,
    url: string
  ) => {
    try {
      if (chromeProfileDir) {
        await api.openInChromeProfile(chromeProfileDir, url);
      } else {
        await api.openExternal(url);
      }
    } catch (e) {
      showToast({ title: "打开链接失败", description: String(e) });
    }
  };

  const applyChromeSyncResult = useCallback(
    async (res: ChromeSyncResult, mode: "auto" | "picker") => {
      setAccounts(res.accounts);
      if (res.accounts.some((a) => a.has_totp)) {
        await refreshTotpCodes();
      } else {
        setTotpMap({});
      }

      if (res.error_code === "ok") {
        setChromePermGuide(null);
        setChromeProfiles(res.profiles);
        markChromeSyncSucceeded();
        showToast({
          title:
            res.profiles.length > 0
              ? `${mode === "picker" ? "已从所选路径读取并同步" : "已同步并发现"} ${res.profiles.length} 个 Chrome 个人资料`
              : "未检测到 Chrome 个人资料",
        });
        return;
      }

      if (res.error_code === "chrome_permission_denied") {
        setChromePermGuide({
          signingMode: res.signing_mode,
          message: res.message,
        });
        return;
      }

      setChromePermGuide(null);
      if (res.error_code === "chrome_not_found") {
        setChromeProfiles([]);
        showToast({
          title:
            mode === "picker"
              ? "所选路径未找到 Local State 文件"
              : "未检测到默认 Chrome 资料目录",
          description:
            "若 Chrome 资料位于其他目录，可使用「选择目录导入」或手动填写 Profile 目录名",
        });
        return;
      }

      showToast({
        title: "同步 Chrome 资料失败",
        description:
          res.message || "请检查所选路径是否为有效的 Chrome 资料目录",
      });
    },
    [refreshTotpCodes, showToast]
  );

  const handleScanChrome = async () => {
    if (scanningChrome || importingFromPath) return;
    setScanningChrome(true);
    try {
      const res = await api.syncGoogleAccountsFromChrome();
      await applyChromeSyncResult(res, "auto");
    } catch (e) {
      showToast({ title: "同步 Chrome 失败", description: String(e) });
    } finally {
      setScanningChrome(false);
    }
  };

  const handleImportFromChromeDialog = async (
    mode: "directory" | "file" = "directory"
  ) => {
    if (scanningChrome || importingFromPath) return;
    setImportingFromPath(true);
    try {
      const defaultDir = await api
        .getChromePickerDefaultDir()
        .catch(() => undefined);
      const picked =
        mode === "file"
          ? await api.pickChromeLocalStateFileDialog(defaultDir)
          : await api.pickChromeDirectoryDialog(defaultDir);
      if (!picked) return;
      const res = await api.syncGoogleAccountsFromChromePath(picked);
      await applyChromeSyncResult(res, "picker");
    } catch (e) {
      showToast({
        title: "从所选路径导入 Chrome 失败",
        description: String(e),
      });
    } finally {
      setImportingFromPath(false);
    }
  };

  const handleRefreshAll = async () => {
    await loadAccounts();
    showToast({ title: "已刷新本地账号与验证码" });
  };

  const unimportedProfiles = useMemo(() => {
    return chromeProfiles.filter((p) => {
      const matchDir = accounts.some((a) => a.chrome_profile_dir === p.profile_dir);
      const matchEmail =
        p.email &&
        accounts.some((a) => a.email.toLowerCase() === p.email!.toLowerCase());
      return !matchDir && !matchEmail;
    });
  }, [accounts, chromeProfiles]);

  const handleImportProfile = async (cp: ChromeProfileInfo, idxOffset = 0) => {
    const email = cp.email?.trim() || `${cp.profile_dir.toLowerCase()}@gmail.com`;
    const color =
      PRESET_COLORS[(accounts.length + idxOffset) % PRESET_COLORS.length];
    try {
      await api.saveGoogleAccount({
        email,
        label: cp.gaia_name || cp.name || cp.profile_dir,
        tags: [],
        color,
        chrome_profile_dir: cp.profile_dir,
        chrome_profile_name: cp.name,
        avatar_data_url: cp.avatar_data_url,
        custom_links: [],
      });
      await loadAccounts();
      showToast({ title: `已导入 Chrome 账号 ${cp.name}` });
    } catch (e) {
      showToast({ title: "导入失败", description: String(e) });
    }
  };

  const handleImportAllProfiles = async () => {
    let imported = 0;
    for (let i = 0; i < unimportedProfiles.length; i++) {
      const cp = unimportedProfiles[i];
      if (!cp.email) continue;
      try {
        await api.saveGoogleAccount({
          email: cp.email,
          label: cp.gaia_name || cp.name || cp.profile_dir,
          tags: [],
          color: PRESET_COLORS[(accounts.length + i) % PRESET_COLORS.length],
          chrome_profile_dir: cp.profile_dir,
          chrome_profile_name: cp.name,
          avatar_data_url: cp.avatar_data_url,
          custom_links: [],
        });
        imported += 1;
      } catch {
        // skip duplicate/invalid
      }
    }
    await loadAccounts();
    showToast({
      title:
        imported > 0
          ? `已批量导入 ${imported} 个 Chrome 账号`
          : "没有带邮箱的 Chrome 账号可批量导入，请手动添加",
    });
  };

  const openAddModal = () => {
    setForm({
      ...emptyFormState(),
      color: PRESET_COLORS[accounts.length % PRESET_COLORS.length],
    });
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (acc: GoogleAccountView) => {
    setForm(accountToForm(acc));
    setFormError(null);
    setModalOpen(true);
  };

  const handleSelectChromeProfileInForm = (dir: string) => {
    if (!dir) {
      setForm((f) => ({ ...f, chromeProfileDir: "", chromeProfileName: "" }));
      return;
    }
    const found = chromeProfiles.find((p) => p.profile_dir === dir);
    setForm((f) => ({
      ...f,
      chromeProfileDir: dir,
      chromeProfileName: found?.name || dir,
      email: f.email || found?.email || "",
      label: f.label || found?.gaia_name || found?.name || "",
      avatarDataUrl: f.avatarDataUrl || found?.avatar_data_url || "",
    }));
  };

  const handleTogglePresetTag = (tag: string) => {
    const current = form.tagsText
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const exists = current.includes(tag);
    const next = exists ? current.filter((t) => t !== tag) : [...current, tag];
    setForm((f) => ({ ...f, tagsText: next.join(", ") }));
  };

  const handleSaveForm = async () => {
    setFormError(null);
    const email = form.email.trim();
    if (!email || !email.includes("@")) {
      setFormError("请输入有效的 Google 邮箱地址");
      return;
    }
    const profileDirTrimmed = form.chromeProfileDir.trim();
    if (profileDirTrimmed && !isSafeProfileDirInput(profileDirTrimmed)) {
      setFormError("Chrome Profile 目录名不能包含斜杠或 ..");
      return;
    }
    setSavingForm(true);
    try {
      const tags = form.tagsText
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const payload: SaveGoogleAccountInput = {
        id: form.id,
        email,
        label: form.label.trim() || email.split("@")[0],
        tags,
        color: form.color,
        chrome_profile_dir: profileDirTrimmed || null,
        chrome_profile_name: form.chromeProfileName.trim() || null,
        avatar_data_url: form.avatarDataUrl || null,
        recovery_email: form.recoveryEmail.trim() || null,
        subscription_note: form.subscriptionNote.trim() || null,
        notes: form.notes.trim() || null,
        custom_links: form.customLinks.filter(
          (l) => l.label.trim() && l.url.trim()
        ),
        totp_input: form.totpInput.trim() || null,
        clear_totp: form.clearTotp,
      };
      await api.saveGoogleAccount(payload);
      setModalOpen(false);
      await loadAccounts();
      showToast({ title: form.id ? "账号已更新" : "已添加 Google 账号" });
    } catch (e) {
      setFormError(String(e));
    } finally {
      setSavingForm(false);
    }
  };

  const handleDeleteAccount = async (acc: GoogleAccountView) => {
    try {
      await api.deleteGoogleAccount(acc.id);
      await loadAccounts();
      showToast({ title: `已移除账号 ${acc.email}` });
    } catch (e) {
      showToast({ title: "删除失败", description: String(e) });
    }
  };

  const persistReorder = async (nextAccounts: GoogleAccountView[]) => {
    const prev = accounts;
    setAccounts(nextAccounts);
    try {
      const saved = await api.reorderGoogleAccounts(
        nextAccounts.map((a) => a.id)
      );
      setAccounts(saved);
    } catch (e) {
      setAccounts(prev);
      showToast({ title: "保存排序失败", description: String(e) });
    }
  };

  const handleMoveAccount = (accountId: string, direction: "up" | "down") => {
    const idx = accounts.findIndex((a) => a.id === accountId);
    if (idx === -1) return;
    const targetIdx = direction === "up" ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= accounts.length) return;
    const next = [...accounts];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    void persistReorder(next);
  };

  const handleDropOnAccount = (targetId: string) => {
    const sourceId = draggingId;
    setDraggingId(null);
    setDragOverId(null);
    if (!sourceId || sourceId === targetId) return;
    const fromIdx = accounts.findIndex((a) => a.id === sourceId);
    const toIdx = accounts.findIndex((a) => a.id === targetId);
    if (fromIdx === -1 || toIdx === -1) return;
    const next = [...accounts];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    void persistReorder(next);
  };

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const a of accounts) {
      for (const t of a.tags) set.add(t);
    }
    return Array.from(set);
  }, [accounts]);

  const filteredAccounts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return accounts.filter((a) => {
      if (selectedTag !== "all" && !a.tags.includes(selectedTag)) return false;
      if (!q) return true;
      return (
        a.email.toLowerCase().includes(q) ||
        a.label.toLowerCase().includes(q) ||
        a.tags.some((t) => t.toLowerCase().includes(q)) ||
        (a.notes || "").toLowerCase().includes(q)
      );
    });
  }, [accounts, search, selectedTag]);

  const sortedAccounts = useMemo(() => {
    if (sortBy === "custom") return filteredAccounts;
    const list = [...filteredAccounts];
    switch (sortBy) {
      case "label_asc":
        return list.sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));
      case "label_desc":
        return list.sort((a, b) => b.label.localeCompare(a.label, "zh-CN"));
      case "email_asc":
        return list.sort((a, b) =>
          a.email.toLowerCase().localeCompare(b.email.toLowerCase())
        );
      case "created_desc":
        return list.sort((a, b) => b.created_at.localeCompare(a.created_at));
    }
  }, [filteredAccounts, sortBy]);

  useEffect(() => {
    setAccountPage(1);
  }, [search, selectedTag, sortBy, accountPageSize]);

  const totalAccountPages = Math.max(
    1,
    Math.ceil(sortedAccounts.length / accountPageSize)
  );
  const currentAccountPage = Math.min(accountPage, totalAccountPages);
  const accountStartIndex = (currentAccountPage - 1) * accountPageSize;
  const paginatedAccounts = useMemo(
    () =>
      sortedAccounts.slice(
        accountStartIndex,
        accountStartIndex + accountPageSize
      ),
    [sortedAccounts, accountStartIndex, accountPageSize]
  );

  useEffect(() => {
    if (accountPage > totalAccountPages) {
      setAccountPage(totalAccountPages);
    }
  }, [accountPage, totalAccountPages]);

  const canManualReorder =
    sortBy === "custom" &&
    !search.trim() &&
    selectedTag === "all" &&
    accounts.length > 1;

  const isStaleChromeAuth = Boolean(
    chromePermGuide &&
      chromePermGuide.signingMode === "adhoc" &&
      (hasPriorChromeSync() ||
        accounts.some((a) => Boolean(a.chrome_profile_dir)))
  );

  return (
    <div className="flex h-full flex-col">
      {/* Unified Frosted Top Bar */}
      <header data-tauri-drag-region className="page-header justify-between gap-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <h2 className="shrink-0 text-base font-semibold tracking-tight">
            Google 账号
          </h2>
          <span className="rounded-full bg-primary/12 px-2 py-0.5 text-[11px] font-medium tabular-nums text-primary">
            {accounts.length}
          </span>
          <span className="hidden truncate text-xs text-muted-foreground @3xl:inline">
            {platform === "windows"
              ? "Chrome 多账号工作区 · 凭据管理器 2FA · 快捷服务直达"
              : "Chrome 多账号工作区 · 本地钥匙串 2FA · 快捷服务直达"}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={scanningChrome || importingFromPath}
            onClick={handleScanChrome}
          >
            {scanningChrome ? <Spinner /> : <Chrome className="h-3.5 w-3.5" />}
            从 Chrome 同步
          </Button>
          <Button size="sm" variant="outline" onClick={handleRefreshAll}>
            <RefreshCw className="h-3.5 w-3.5" />
            全部刷新
          </Button>
          <Button size="sm" onClick={openAddModal}>
            <Plus className="h-3.5 w-3.5" />
            添加账号
          </Button>
        </div>
      </header>

      {/* Main Scroll Content */}
      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-5xl space-y-5">
          {/* macOS Full Disk Access Guidance (only shown after manual sync is blocked) */}
          {chromePermGuide && (
            <Alert variant="warning" className="relative pr-9">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="flex flex-1 flex-col gap-3">
                <div>
                  <AlertTitle>
                    {platform === "windows"
                      ? "无法直接读取 Chrome 资料目录"
                      : isStaleChromeAuth
                        ? "应用签名已更新，需要重新授权或改用免权限目录导入"
                        : "需要授权读取 Chrome 资料目录（支持免「完全磁盘访问权限」导入）"}
                  </AlertTitle>
                  <AlertDescription>
                    {platform === "windows"
                      ? "可以选择 Chrome 的 User Data 目录或 Local State 文件导入，也可以在添加账号时手动填写 Profile 目录名。"
                      : isStaleChromeAuth
                        ? "当前版本采用临时签名，更新后系统设置里的「完全磁盘访问权限」开关虽仍显示开启，但旧签名授权已失配。推荐直接点击下方「选择 Chrome 目录导入」立即完成同步（无需重启）；如需恢复一键直扫，请先移除旧条目或运行重置命令后再重新勾选。"
                        : "macOS 拦截了跨应用直接读取 Chrome 资料目录。你可以直接点击下方「选择 Chrome 目录导入」通过系统安全选框完成授权（无需开启全局「完全磁盘访问权限」、无需重启应用），或在添加账号时手动填写 Profile 目录名。"}
                  </AlertDescription>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    disabled={importingFromPath || scanningChrome}
                    onClick={() => void handleImportFromChromeDialog("directory")}
                  >
                    {importingFromPath ? (
                      <Spinner />
                    ) : (
                      <FolderOpen className="h-3.5 w-3.5" />
                    )}
                    {platform === "windows" ? "选择 Chrome 目录导入" : "选择 Chrome 目录导入（免完全磁盘访问）"}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="bg-card"
                    disabled={importingFromPath || scanningChrome}
                    onClick={() => void handleImportFromChromeDialog("file")}
                  >
                    选择 Local State 文件
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="bg-card"
                    disabled={scanningChrome || importingFromPath}
                    onClick={() => void handleScanChrome()}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    重试同步
                  </Button>
                  {platform !== "windows" && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        className="bg-card"
                        onClick={() =>
                          void handleCopy(
                            "tcc-reset-cmd",
                            TCC_RESET_CMD,
                            "权限重置命令"
                          )
                        }
                      >
                        {copiedKey === "tcc-reset-cmd" ? (
                          <Check className="h-3.5 w-3.5 text-emerald-500" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        复制重置命令
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="bg-card"
                        onClick={() => void api.openSystemPane("full_disk_access")}
                      >
                        去系统设置授权
                      </Button>
                    </>
                  )}
                </div>
              </div>
              <button
                type="button"
                aria-label="关闭权限提示"
                onClick={() => setChromePermGuide(null)}
                className="absolute top-3 right-3 rounded-md p-1 text-muted-foreground transition-colors hover:bg-black/5 hover:text-foreground dark:hover:bg-white/10 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </Alert>
          )}
          {/* Newly discovered Chrome profiles banner */}
          {unimportedProfiles.length > 0 && (
            <Card className="border-blue-500/25 bg-blue-500/[0.04]">
              <CardContent className="flex flex-col gap-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                    <Chrome className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    <span>
                      检测到 {unimportedProfiles.length} 个未导入的本机 Chrome 个人资料
                    </span>
                  </div>
                  {unimportedProfiles.some((p) => p.email) && (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-7 text-xs"
                      onClick={handleImportAllProfiles}
                    >
                      <Sparkles className="h-3 w-3" />
                      全部一键导入
                    </Button>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {unimportedProfiles.map((cp, i) => (
                    <div
                      key={cp.profile_dir}
                      className="flex items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs"
                    >
                      {cp.avatar_data_url ? (
                        <img
                          src={cp.avatar_data_url}
                          alt={cp.name}
                          className="h-5 w-5 rounded-full object-cover"
                        />
                      ) : (
                        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-muted text-[10px] font-semibold">
                          {cp.name.slice(0, 1).toUpperCase()}
                        </span>
                      )}
                      <div className="leading-tight">
                        <div className="font-medium text-foreground">
                          {cp.gaia_name || cp.name}
                        </div>
                        <div className="text-[10.5px] text-muted-foreground">
                          {cp.email || cp.profile_dir}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="ml-1 h-6 px-2 text-[11px]"
                        onClick={() => handleImportProfile(cp, i)}
                      >
                        导入
                      </Button>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}

          {/* Search, Tag Filter & Sort */}
          {accounts.length > 0 && (
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative min-w-[220px] flex-1 max-w-xs">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索邮箱、别名、标签或备注..."
                  className="h-8 pl-8 text-xs"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setSelectedTag("all")}
                  className={cn(
                    "rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                    selectedTag === "all"
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground hover:text-foreground"
                  )}
                >
                  全部
                </button>
                {allTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() =>
                      setSelectedTag((prev) => (prev === tag ? "all" : tag))
                    }
                    className={cn(
                      "rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer",
                      selectedTag === tag
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {tag}
                  </button>
                ))}
              </div>

              <div className="ml-auto flex items-center gap-1.5">
                <ArrowUpDown className="h-3.5 w-3.5 text-muted-foreground" />
                <select
                  value={sortBy}
                  onChange={(e) =>
                    setSortBy(e.target.value as AccountSortMode)
                  }
                  aria-label="排序方式"
                  className="h-8 rounded-md border border-border bg-card px-2.5 text-xs text-foreground outline-none focus:border-primary cursor-pointer"
                >
                  <option value="custom">自定义排序</option>
                  <option value="label_asc">名称 A → Z</option>
                  <option value="label_desc">名称 Z → A</option>
                  <option value="email_asc">邮箱 A → Z</option>
                  <option value="created_desc">最新添加</option>
                </select>
              </div>
            </div>
          )}

          {/* Account List States */}
          {loadingAccounts ? (
            <div className="flex items-center justify-center py-16 text-xs text-muted-foreground">
              <Spinner />
              <span className="ml-2">正在加载 Google 账号工作区...</span>
            </div>
          ) : accounts.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center gap-3 py-14 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-muted">
                  <KeyRound className="h-6 w-6 text-muted-foreground" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold">还没有添加 Google 账号</h3>
                  <p className="max-w-md text-xs text-muted-foreground">
                    你可以从上方导入本机 Chrome 个人资料，或点击「添加账号」手动录入。
                    支持一键隔离浏览器启动、本地 2FA 验证码与快捷服务直达。
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={scanningChrome || importingFromPath}
                    onClick={handleScanChrome}
                  >
                    <Chrome className="h-3.5 w-3.5" />
                    从 Chrome 同步账号
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={scanningChrome || importingFromPath}
                    onClick={() =>
                      void handleImportFromChromeDialog("directory")
                    }
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    选择目录导入
                  </Button>
                  <Button size="sm" onClick={openAddModal}>
                    <Plus className="h-3.5 w-3.5" />
                    手动添加账号
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : sortedAccounts.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center gap-3 py-12 text-center">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-muted">
                  <Search className="h-5 w-5 text-muted-foreground" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold">
                    没有找到匹配的 Google 账号
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    尝试调整搜索关键词或切换标签筛选
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setSearch("");
                    setSelectedTag("all");
                  }}
                >
                  清除筛选
                </Button>
              </CardContent>
            </Card>
          ) : (
            <Card className="overflow-visible">
              <div className="divide-y divide-border">
                {paginatedAccounts.map((acc) => {
                  const totp = totpMap[acc.id];
                  const pct = totp
                    ? Math.round((totp.remaining_seconds / totp.period) * 100)
                    : 0;
                  const globalIdx = accounts.findIndex((a) => a.id === acc.id);
                  const isFirst = globalIdx <= 0;
                  const isLast = globalIdx === accounts.length - 1;

                  return (
                    <div
                      key={acc.id}
                      draggable={canManualReorder}
                      onDragStart={(e) => {
                        if (!canManualReorder) return;
                        setDraggingId(acc.id);
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", acc.id);
                      }}
                      onDragOver={(e) => {
                        if (
                          !canManualReorder ||
                          !draggingId ||
                          draggingId === acc.id
                        ) {
                          return;
                        }
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                        if (dragOverId !== acc.id) setDragOverId(acc.id);
                      }}
                      onDragLeave={() => {
                        if (dragOverId === acc.id) setDragOverId(null);
                      }}
                      onDrop={(e) => {
                        if (!canManualReorder) return;
                        e.preventDefault();
                        handleDropOnAccount(acc.id);
                      }}
                      onDragEnd={() => {
                        setDraggingId(null);
                        setDragOverId(null);
                      }}
                      className={cn(
                        "group/row relative flex flex-col gap-2 px-4 py-3 transition-colors first:rounded-t-xl hover:bg-muted/35",
                        draggingId === acc.id && "opacity-50",
                        dragOverId === acc.id &&
                          "bg-primary/[0.04] ring-2 ring-inset ring-primary/40"
                      )}
                    >
                      <span
                        className="absolute top-2.5 bottom-2.5 left-0 w-[3px] rounded-r-full"
                        style={{ backgroundColor: acc.color }}
                      />

                      <div className="flex flex-col gap-2.5 @3xl:flex-row @3xl:items-center @3xl:justify-between @3xl:gap-4">
                        {/* Left Identity Block */}
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          {canManualReorder && (
                            <span
                              title="拖拽调整排序"
                              className="flex shrink-0 items-center text-muted-foreground/45 transition-colors group-hover/row:text-muted-foreground cursor-grab active:cursor-grabbing"
                            >
                              <GripVertical className="h-4 w-4" />
                            </span>
                          )}

                          {acc.avatar_data_url ? (
                            <img
                              src={acc.avatar_data_url}
                              alt={acc.label}
                              className="h-9 w-9 shrink-0 rounded-full border border-border object-cover"
                            />
                          ) : (
                            <div
                              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white"
                              style={{ backgroundColor: acc.color }}
                            >
                              {acc.label.slice(0, 1).toUpperCase()}
                            </div>
                          )}

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <h3 className="truncate text-[13.5px] font-semibold text-foreground">
                                {acc.label}
                              </h3>

                              {acc.chrome_profile_dir ? (
                                <Badge
                                  variant="secondary"
                                  className="gap-1 text-[10.5px]"
                                >
                                  <Chrome className="h-3 w-3" />
                                  {acc.chrome_profile_name ||
                                    acc.chrome_profile_dir}
                                </Badge>
                              ) : (
                                <Badge
                                  variant="outline"
                                  className="text-[10.5px] text-muted-foreground"
                                >
                                  未绑定 Chrome
                                </Badge>
                              )}

                              {acc.drive_local_path && (
                                <Badge
                                  variant="success"
                                  className="gap-1 text-[10.5px]"
                                >
                                  <HardDrive className="h-3 w-3" />
                                  Drive
                                </Badge>
                              )}
                              {acc.has_imap_password && (
                                <Badge
                                  variant="outline"
                                  className="gap-1 text-[10.5px]"
                                >
                                  <Mail className="h-3 w-3" />
                                  Gmail
                                </Badge>
                              )}
                              {acc.has_calendar_ics && (
                                <Badge
                                  variant="outline"
                                  className="gap-1 text-[10.5px]"
                                >
                                  <Calendar className="h-3 w-3" />
                                  日历
                                </Badge>
                              )}
                              {acc.tags.map((t) => (
                                <Badge
                                  key={t}
                                  variant="secondary"
                                  className="text-[10.5px]"
                                >
                                  {t}
                                </Badge>
                              ))}
                            </div>

                            <div className="mt-0.5 flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  handleCopy(
                                    `email-${acc.id}`,
                                    acc.email,
                                    "邮箱"
                                  )
                                }
                                className="group flex min-w-0 items-center gap-1 truncate text-xs text-muted-foreground hover:text-foreground cursor-pointer"
                                title="点击复制邮箱"
                              >
                                <span className="truncate">{acc.email}</span>
                                {copiedKey === `email-${acc.id}` ? (
                                  <Check className="h-3 w-3 shrink-0 text-emerald-500" />
                                ) : (
                                  <Copy className="h-3 w-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-100" />
                                )}
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* Right Controls Cluster */}
                        <div className="flex flex-wrap items-center gap-2 @3xl:shrink-0 @3xl:flex-nowrap">
                          {acc.has_totp && (
                            <button
                              type="button"
                              disabled={!totp}
                              onClick={() =>
                                totp &&
                                handleCopy(
                                  `totp-${acc.id}`,
                                  totp.code,
                                  `${acc.label} 验证码`
                                )
                              }
                              title="点击复制 2FA 动态码"
                              className="relative inline-flex items-center gap-1.5 overflow-hidden rounded-lg border border-border bg-muted/45 px-2.5 py-1 text-xs transition-colors hover:border-primary/40 hover:bg-muted disabled:opacity-60 cursor-pointer"
                            >
                              <KeyRound className="h-3 w-3 text-primary" />
                              <span className="font-mono font-bold tracking-wider text-foreground">
                                {totp ? formatTotpCode(totp.code) : "------"}
                              </span>
                              <span
                                className={cn(
                                  "text-[10.5px] tabular-nums font-medium",
                                  totp && totp.remaining_seconds <= 5
                                    ? "text-amber-600 dark:text-amber-400"
                                    : "text-muted-foreground"
                                )}
                              >
                                {totp ? `${totp.remaining_seconds}s` : "--"}
                              </span>
                              {copiedKey === `totp-${acc.id}` ? (
                                <Check className="h-3 w-3 text-emerald-500" />
                              ) : (
                                <Copy className="h-3 w-3 text-muted-foreground" />
                              )}
                              <span
                                className={cn(
                                  "absolute bottom-0 left-0 h-0.5 transition-all duration-700",
                                  totp && totp.remaining_seconds <= 5
                                    ? "bg-amber-500"
                                    : "bg-primary"
                                )}
                                style={{ width: `${pct}%` }}
                              />
                            </button>
                          )}

                          {/* Reorder, Edit & Delete */}
                          <div className="flex items-center gap-0.5">
                            {canManualReorder && (
                              <>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 w-7 p-0 text-muted-foreground"
                                  disabled={isFirst}
                                  title="上移"
                                  onClick={() =>
                                    handleMoveAccount(acc.id, "up")
                                  }
                                >
                                  <ArrowUp className="h-3.5 w-3.5" />
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 w-7 p-0 text-muted-foreground"
                                  disabled={isLast}
                                  title="下移"
                                  onClick={() =>
                                    handleMoveAccount(acc.id, "down")
                                  }
                                >
                                  <ArrowDown className="h-3.5 w-3.5" />
                                </Button>
                              </>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 w-7 p-0"
                              title="编辑账号"
                              onClick={() => openEditModal(acc)}
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                              title="删除账号"
                              onClick={() => handleDeleteAccount(acc)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>
                      </div>

                      {/* Quick-Launch Service Icon Bar (12 built-in sites + custom links) */}
                      <div
                        className={cn(
                          "flex flex-wrap items-center gap-1.5",
                          canManualReorder ? "pl-18" : "pl-12"
                        )}
                      >
                        <div className="inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-border/70 bg-muted/35 p-0.5">
                          {quickSites
                            .filter((svc) => !isGameSite(svc) || gamesOpenFor === acc.id)
                            .map((svc, i, shown) => (
                            <Fragment key={svc.id}>
                            {i > 0 && shown[i - 1].group !== svc.group && (
                              <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border" />
                            )}
                            <div className="relative group/svc">
                              <button
                                type="button"
                                onClick={() =>
                                  handleOpenService(
                                    acc.chrome_profile_dir,
                                    buildGoogleServiceUrl(svc, acc.email)
                                  )
                                }
                                aria-label={
                                  acc.chrome_profile_dir
                                    ? `在 Chrome「${acc.chrome_profile_name || acc.chrome_profile_dir}」中打开 ${svc.label}`
                                    : `在默认浏览器打开 ${svc.label}`
                                }
                                className="flex h-7 w-7 items-center justify-center rounded-md text-foreground transition-all hover:bg-card hover:shadow-2xs active:scale-95 cursor-pointer"
                              >
                                <QuickSiteIcon
                                  site={svc}
                                  className="h-4 w-4"
                                />
                              </button>
                              <span className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-md bg-foreground px-2 py-1 text-[11px] font-medium text-background opacity-0 shadow-md transition-opacity duration-150 group-hover/svc:opacity-100">
                                {svc.label}
                                {acc.chrome_profile_dir
                                  ? ` · ${acc.chrome_profile_name || acc.chrome_profile_dir}`
                                  : ""}
                              </span>
                            </div>
                            </Fragment>
                          ))}
                          {quickSites.some(isGameSite) && (
                            <button
                              type="button"
                              aria-expanded={gamesOpenFor === acc.id}
                              aria-label="游戏开发者平台"
                              title={gamesOpenFor === acc.id ? "收起游戏开发者平台" : "展开游戏开发者平台"}
                              onClick={() =>
                                setGamesOpenFor((id) => (id === acc.id ? null : acc.id))
                              }
                              className={cn(
                                "flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-all hover:bg-card hover:text-foreground cursor-pointer",
                                gamesOpenFor === acc.id && "bg-card text-primary"
                              )}
                            >
                              <Gamepad2 className="h-4 w-4" />
                            </button>
                          )}

                          {acc.custom_links.length > 0 && (
                            <>
                              <span className="mx-0.5 h-4 w-px bg-border" />
                              {acc.custom_links.map((link) => (
                                <div
                                  key={link.id}
                                  className="relative group/svc"
                                >
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleOpenService(
                                        acc.chrome_profile_dir,
                                        link.url
                                      )
                                    }
                                    aria-label={link.label}
                                    className="flex h-7 w-7 items-center justify-center rounded-md text-blue-600 transition-all hover:bg-blue-500/10 active:scale-95 dark:text-blue-400 cursor-pointer"
                                  >
                                    <Globe className="h-3.5 w-3.5" />
                                  </button>
                                  <span className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-md bg-foreground px-2 py-1 text-[11px] font-medium text-background opacity-0 shadow-md transition-opacity duration-150 group-hover/svc:opacity-100">
                                    {link.label}
                                  </span>
                                </div>
                              ))}
                            </>
                          )}

                          <span className="mx-0.5 h-4 w-px bg-border" />
                          <button
                            type="button"
                            onClick={() => setQuickSitesEditorOpen(true)}
                            title="管理快捷网站：排序、添加、修改、删除"
                            aria-label="管理快捷网站"
                            data-testid="manage-quick-sites"
                            className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-all hover:bg-card hover:text-foreground hover:shadow-2xs active:scale-95 cursor-pointer"
                          >
                            <Settings2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Optional Ledger Notes */}
                      {(acc.subscription_note ||
                        acc.recovery_email ||
                        acc.notes) && (
                        <div
                          className={cn(
                            "flex flex-wrap items-center gap-x-3 gap-y-0.5 border-t border-border/50 pt-1.5 text-[11px] text-muted-foreground",
                            canManualReorder ? "pl-18" : "pl-12"
                          )}
                        >
                          {acc.subscription_note && (
                            <span>订阅：{acc.subscription_note}</span>
                          )}
                          {acc.recovery_email && (
                            <span>辅助邮箱：{acc.recovery_email}</span>
                          )}
                          {acc.notes && (
                            <span className="truncate">备注：{acc.notes}</span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Pagination Footer Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-b-xl border-t border-border bg-muted/20 px-4 py-2.5 text-xs text-muted-foreground">
                <div>
                  共 {sortedAccounts.length} 个账号 · 显示第{" "}
                  {accountStartIndex + 1}–
                  {Math.min(
                    accountStartIndex + accountPageSize,
                    sortedAccounts.length
                  )}{" "}
                  条
                  {canManualReorder && (
                    <span className="ml-2 text-muted-foreground/75">
                      · 支持拖拽或上下箭头排序
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-1.5">
                    <span>每页</span>
                    <select
                      value={accountPageSize}
                      onChange={(e) =>
                        setAccountPageSize(Number(e.target.value))
                      }
                      className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-primary"
                    >
                      {ACCOUNT_PAGE_SIZE_OPTIONS.map((size) => (
                        <option key={size} value={size}>
                          {size} 条
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 w-7 p-0"
                      disabled={currentAccountPage <= 1}
                      title="上一页"
                      onClick={() =>
                        setAccountPage((p) => Math.max(1, p - 1))
                      }
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </Button>

                    {getPageNumbers(currentAccountPage, totalAccountPages).map(
                      (item, idx) =>
                        item === "ellipsis" ? (
                          <span
                            key={`ellipsis-${idx}`}
                            className="px-1.5 text-muted-foreground"
                          >
                            …
                          </span>
                        ) : (
                          <Button
                            key={item}
                            size="sm"
                            variant={
                              item === currentAccountPage ? "default" : "ghost"
                            }
                            className="h-7 min-w-7 px-2 text-xs tabular-nums"
                            onClick={() => setAccountPage(item)}
                          >
                            {item}
                          </Button>
                        )
                    )}

                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 w-7 p-0"
                      disabled={currentAccountPage >= totalAccountPages}
                      title="下一页"
                      onClick={() =>
                        setAccountPage((p) =>
                          Math.min(totalAccountPages, p + 1)
                        )
                      }
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              </div>
            </Card>
          )}
        </div>
      </div>

      <QuickSitesEditor
        open={quickSitesEditorOpen}
        sites={quickSites}
        onClose={() => setQuickSitesEditorOpen(false)}
        onSave={saveQuickSites}
      />

      {/* Add / Edit Account Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <Card className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden shadow-2xl">
            <CardHeader className="flex flex-row items-center justify-between border-b border-border py-3.5">
              <div>
                <CardTitle className="text-base">
                  {form.id ? "编辑 Google 账号" : "添加 Google 账号"}
                </CardTitle>
                <CardDescription>
                  {platform === "windows"
                    ? "2FA 密钥、邮箱密码和日历链接会加密保存，主密钥放在 Windows 凭据管理器，不会写入普通文件或日志"
                    : "敏感凭据会加密存入本地保险箱，主密钥由 macOS 钥匙串托管"}
                </CardDescription>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </CardHeader>

            <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
              {formError && (
                <Alert variant="destructive">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>{formError}</AlertDescription>
                </Alert>
              )}

              {/* Chrome Profile Binding */}
              <div className="space-y-2">
                <label className="font-medium text-foreground">
                  绑定本机 Chrome 个人资料（可选，实现一键隔离窗口直达）
                </label>
                {chromeProfiles.length > 0 && (
                  <select
                    value={
                      chromeProfiles.some(
                        (cp) => cp.profile_dir === form.chromeProfileDir
                      )
                        ? form.chromeProfileDir
                        : ""
                    }
                    onChange={(e) =>
                      handleSelectChromeProfileInForm(e.target.value)
                    }
                    className="h-9 w-full rounded-md border border-input bg-background px-3 text-xs text-foreground"
                  >
                    <option value="">
                      从已同步 Chrome 资料选择（或下方手动填写目录名）
                    </option>
                    {chromeProfiles.map((cp) => (
                      <option key={cp.profile_dir} value={cp.profile_dir}>
                        {cp.name}
                        {cp.email ? ` (${cp.email})` : ""} — [{cp.profile_dir}]
                      </option>
                    ))}
                  </select>
                )}
                <Input
                  value={form.chromeProfileDir}
                  onChange={(e) => {
                    const nextDir = e.target.value;
                    setForm((f) => ({
                      ...f,
                      chromeProfileDir: nextDir,
                      chromeProfileName:
                        nextDir.trim() === ""
                          ? ""
                          : f.chromeProfileName &&
                              f.chromeProfileName !== f.chromeProfileDir
                            ? f.chromeProfileName
                            : "",
                    }));
                  }}
                  placeholder="手动填写 Chrome Profile 目录名，如 Default、Profile 1（留空用默认浏览器）"
                />
                <div className="flex flex-wrap items-center gap-1.5">
                  {COMMON_CHROME_PROFILE_DIRS.map((dir) => {
                    const active = form.chromeProfileDir.trim() === dir;
                    return (
                      <button
                        key={dir}
                        type="button"
                        onClick={() =>
                          setForm((f) => ({
                            ...f,
                            chromeProfileDir: dir,
                            chromeProfileName:
                              chromeProfiles.find((p) => p.profile_dir === dir)
                                ?.name || "",
                          }))
                        }
                        className={cn(
                          "rounded-full border px-2 py-0.5 text-[11px] cursor-pointer",
                          active
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border text-muted-foreground hover:text-foreground"
                        )}
                      >
                        {dir}
                      </button>
                    );
                  })}
                  {form.chromeProfileDir.trim() && (
                    <button
                      type="button"
                      onClick={() =>
                        setForm((f) => ({
                          ...f,
                          chromeProfileDir: "",
                          chromeProfileName: "",
                        }))
                      }
                      className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      清除绑定
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="font-medium text-foreground">
                    Google 邮箱 *
                  </label>
                  <Input
                    value={form.email}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, email: e.target.value }))
                    }
                    placeholder="example@gmail.com"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="font-medium text-foreground">
                    账号别名
                  </label>
                  <Input
                    value={form.label}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, label: e.target.value }))
                    }
                    placeholder="如：主力工作号"
                  />
                </div>
              </div>

              {/* Tags + Colors */}
              <div className="space-y-1.5">
                <label className="font-medium text-foreground">用途标签</label>
                <Input
                  value={form.tagsText}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, tagsText: e.target.value }))
                  }
                  placeholder="多个标签用逗号分隔，如：主号, AI"
                />
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  {PRESET_TAGS.map((tag) => {
                    const active = form.tagsText
                      .split(/[,，]/)
                      .map((s) => s.trim())
                      .includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => handleTogglePresetTag(tag)}
                        className={cn(
                          "rounded-full border px-2 py-0.5 text-[11px] cursor-pointer",
                          active
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border text-muted-foreground hover:text-foreground"
                        )}
                      >
                        + {tag}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="font-medium text-foreground">
                  卡片标识色
                </label>
                <div className="flex items-center gap-2">
                  {PRESET_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setForm((f) => ({ ...f, color: c }))}
                      className={cn(
                        "h-6 w-6 rounded-full border-2 transition-transform cursor-pointer",
                        form.color === c
                          ? "scale-110 border-foreground"
                          : "border-transparent"
                      )}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
              </div>

              {/* Ledger metadata */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="font-medium text-foreground">
                    辅助邮箱（可选）
                  </label>
                  <Input
                    value={form.recoveryEmail}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, recoveryEmail: e.target.value }))
                    }
                    placeholder="recovery@example.com"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="font-medium text-foreground">
                    订阅记录（可选）
                  </label>
                  <Input
                    value={form.subscriptionNote}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        subscriptionNote: e.target.value,
                      }))
                    }
                    placeholder="如：Google One 2TB / Gemini Advanced"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="font-medium text-foreground">
                  备注（可选）
                </label>
                <Input
                  value={form.notes}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, notes: e.target.value }))
                  }
                  placeholder="用途说明或地区信息"
                />
              </div>

              {/* Custom quick links */}
              <div className="space-y-2 rounded-lg border border-border bg-muted/25 p-3">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-foreground">
                    自定义快捷入口
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-6 px-2 text-[11px]"
                    onClick={() =>
                      setForm((f) => ({
                        ...f,
                        customLinks: [
                          ...f.customLinks,
                          { id: String(Date.now()), label: "", url: "https://" },
                        ],
                      }))
                    }
                  >
                    <Plus className="h-3 w-3" />
                    新增入口
                  </Button>
                </div>
                {form.customLinks.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">
                    已内置 Gmail / Gemini / AI Studio / NotebookLM / YouTube / Drive / Calendar / Cloud / ChatGPT / Claude / GitHub / X 共 12 个常用入口，可按需追加自定义网页
                  </p>
                ) : (
                  <div className="space-y-2">
                    {form.customLinks.map((link, idx) => (
                      <div key={link.id} className="flex items-center gap-2">
                        <Input
                          value={link.label}
                          onChange={(e) =>
                            setForm((f) => ({
                              ...f,
                              customLinks: f.customLinks.map((item, i) =>
                                i === idx
                                  ? { ...item, label: e.target.value }
                                  : item
                              ),
                            }))
                          }
                          placeholder="名称"
                          className="h-8 w-28"
                        />
                        <Input
                          value={link.url}
                          onChange={(e) =>
                            setForm((f) => ({
                              ...f,
                              customLinks: f.customLinks.map((item, i) =>
                                i === idx
                                  ? { ...item, url: e.target.value }
                                  : item
                              ),
                            }))
                          }
                          placeholder="https://..."
                          className="h-8 flex-1"
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-8 w-8 p-0"
                          onClick={() =>
                            setForm((f) => ({
                              ...f,
                              customLinks: f.customLinks.filter(
                                (_, i) => i !== idx
                              ),
                            }))
                          }
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Encrypted Vault Section (2FA TOTP) */}
              <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3.5">
                <div className="flex items-center gap-1.5 font-semibold text-foreground">
                  <Lock className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>加密凭据（AES-256-GCM 本地保险箱 · 不导出不上传）</span>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-medium">
                      2FA TOTP 密钥 / otpauth:// 链接
                    </span>
                    {form.hasTotp && !form.clearTotp && (
                      <div className="flex items-center gap-2">
                        <Badge variant="success" className="text-[10px]">
                          已配置
                        </Badge>
                        <button
                          type="button"
                          onClick={() =>
                            setForm((f) => ({
                              ...f,
                              clearTotp: true,
                              totpInput: "",
                            }))
                          }
                          className="text-[11px] text-destructive hover:underline cursor-pointer"
                        >
                          清除
                        </button>
                      </div>
                    )}
                    {form.clearTotp && (
                      <span className="text-[11px] text-amber-600">
                        保存后将清除原 2FA
                      </span>
                    )}
                  </div>
                  <Input
                    type="password"
                    value={form.totpInput}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        totpInput: e.target.value,
                        clearTotp: false,
                      }))
                    }
                    placeholder={
                      form.hasTotp && !form.clearTotp
                        ? "已加密保存（留空保持不变，或输入新密钥覆盖）"
                        : "粘贴 Base32 密钥或 otpauth://totp/... 链接"
                    }
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setModalOpen(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={savingForm}
                onClick={handleSaveForm}
              >
                {savingForm && <Spinner />}
                保存账号
              </Button>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
