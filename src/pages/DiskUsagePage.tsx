import { useCallback, useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Eye,
  Flag,
  History,
  FolderOpen,
  HardDrive,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingDown,
  TrendingUp,
  Upload,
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
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type {
  DiskCategory,
  DiskChange,
  DiskCleanupSuggestion,
  DiskCompareMode,
  DiskHistory,
  DiskReport,
  DiskScanProgress,
  DiskSnapshotInfo,
  ToastNotice,
} from "@/types";

type DiskTab = "overview" | "changes" | "cleanup" | "history";

const THRESHOLDS = [100, 500, 1000] as const;

const VOLUME_NOTES: Record<string, string> = {
  System: "macOS 本体，只读",
  Preboot: "启动与系统更新文件",
  Recovery: "恢复系统",
  VM: "内存交换 / 睡眠镜像",
  Update: "系统更新暂存",
};

const DO_NOT_TOUCH = [
  { title: "系统卷（Macintosh HD）", detail: "macOS 本体，只读且受签名保护" },
  { title: "Preboot / Recovery / VM", detail: "启动、恢复与内存交换，由系统自动管理" },
  {
    title: "Command Line Tools",
    detail: "/Library/Developer/CommandLineTools，git、Homebrew 都依赖它",
  },
  { title: "/private/var/folders", detail: "系统临时文件，重启后自动回收" },
];

/** Finder-style decimal units. */
export function formatBytes(bytes: number, digits = 1): string {
  const abs = Math.abs(bytes);
  if (abs >= 1e12) return `${(bytes / 1e12).toFixed(digits)} TB`;
  if (abs >= 1e9) return `${(bytes / 1e9).toFixed(digits)} GB`;
  if (abs >= 1e6) return `${(bytes / 1e6).toFixed(0)} MB`;
  if (abs >= 1e3) return `${(bytes / 1e3).toFixed(0)} KB`;
  return `${bytes} B`;
}

function formatDelta(bytes: number): string {
  return `${bytes >= 0 ? "+" : "−"}${formatBytes(Math.abs(bytes))}`;
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return "未知时间";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function shortPath(path: string): string {
  const m = /^\/Users\/([^/]+)(\/.*)?$/.exec(path);
  if (m && m[1] !== "Shared") return `~${m[2] ?? ""}`;
  return path;
}

function lastName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

interface DiskUsagePageProps {
  showToast?: (notice: Omit<ToastNotice, "id">) => void;
}

export function DiskUsagePage({ showToast }: DiskUsagePageProps) {
  const [tab, setTab] = useState<DiskTab>("overview");
  const [report, setReport] = useState<DiskReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState<DiskScanProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [compare, setCompare] = useState<DiskCompareMode>("baseline");
  const [threshold, setThreshold] = useState<number>(100);
  const [showAllLevels, setShowAllLevels] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [doneIds, setDoneIds] = useState<Set<string>>(() => new Set());
  const [history, setHistory] = useState<DiskHistory | null>(null);

  const reloadHistory = useCallback(async () => {
    try {
      setHistory(await api.listDiskSnapshots());
    } catch (e) {
      setError(`读取扫描记录失败：${String(e)}`);
    }
  }, []);

  useEffect(() => {
    void reloadHistory();
  }, [reloadHistory]);

  const reload = useCallback(
    async (snapshotId: string | null = null) => {
      try {
        const res = await api.loadDiskReport(compare, threshold, snapshotId);
        setReport(res);
        setError(null);
      } catch (e) {
        setError(`读取扫描记录失败：${String(e)}`);
      } finally {
        setLoading(false);
      }
    },
    [compare, threshold]
  );

  useEffect(() => {
    void reload(report?.snapshot_id ?? null);
    // Only re-run when the comparison settings change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compare, threshold]);

  useEffect(() => {
    const un = listen<DiskScanProgress>("disk-scan-progress", (e) => setProgress(e.payload));
    return () => {
      un.then((fn) => fn()).catch(() => {});
    };
  }, []);

  const scan = useCallback(async () => {
    setScanning(true);
    setError(null);
    setProgress({ step: 0, total: 5, label: "准备扫描" });
    try {
      const res = await api.scanDiskUsage(compare, threshold);
      setReport(res);
      void reloadHistory();
      setDoneIds(new Set());
      setConfirmId(null);
      if (!res.compare_to && res.compare_mode === "baseline") {
        showToast?.({ title: "扫描完成", description: "这是第一次扫描，已自动保存为基线" });
      } else {
        const grown = res.changes.filter((c) => c.delta_bytes > 0 && !c.redundant).length;
        showToast?.({
          title: "扫描完成",
          description: grown > 0 ? `有 ${grown} 个目录增长超过 ${res.threshold_mb} MB` : "没有明显增长的目录",
        });
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setScanning(false);
      setProgress(null);
    }
  }, [compare, threshold, showToast, reloadHistory]);

  const setBaseline = async (snap: DiskSnapshotInfo) => {
    try {
      await api.setDiskBaseline(snap.id);
      await Promise.all([reload(report?.snapshot_id ?? null), reloadHistory()]);
      showToast?.({ title: "基线已更新", description: `以后会拿新的扫描和 ${formatTime(snap.scanned_at)} 这次对比` });
    } catch (e) {
      setError(`设置基线失败：${String(e)}`);
    }
  };

  const deleteSnapshot = async (snap: DiskSnapshotInfo) => {
    try {
      await api.deleteDiskSnapshot(snap.id);
      const viewing = report?.snapshot_id === snap.id;
      await Promise.all([reload(viewing ? null : (report?.snapshot_id ?? null)), reloadHistory()]);
      showToast?.({ title: "已删除这次扫描记录" });
    } catch (e) {
      setError(`删除扫描记录失败：${String(e)}`);
    }
  };

  const viewSnapshot = async (snap: DiskSnapshotInfo) => {
    setLoading(true);
    await reload(snap.id);
    setDoneIds(new Set());
    setConfirmId(null);
    setTab("overview");
  };

  const importBaseline = async () => {
    try {
      const ok = await api.pickAndImportDiskBaseline();
      if (ok) {
        await Promise.all([reload(report?.snapshot_id ?? null), reloadHistory()]);
        showToast?.({ title: "已导入基线快照" });
      }
    } catch (e) {
      setError(`导入基线失败：${String(e)}`);
    }
  };

  const latest = history?.snapshots[0] ?? null;
  const viewingOld = Boolean(report && latest && report.snapshot_id !== latest.id);

  const reveal = async (path: string) => {
    try {
      await api.revealDiskPath(path);
    } catch (e) {
      setError(String(e));
    }
  };

  const runCleanup = async (s: DiskCleanupSuggestion) => {
    if (s.action === "reveal") return;
    setBusyId(s.id);
    setConfirmId(null);
    try {
      const res = await api.runDiskCleanup(s.action, s.path);
      setDoneIds((prev) => new Set(prev).add(s.id));
      showToast?.({
        title: res.message,
        description: res.freed_bytes > 0 ? `约 ${formatBytes(res.freed_bytes)}，重新扫描可看到最新占用` : undefined,
      });
    } catch (e) {
      setError(String(e));
    } finally {
      setBusyId(null);
    }
  };

  const toggleExpanded = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="flex h-full flex-col">
      <header data-tauri-drag-region className="page-header relative justify-between">
        <h2 className="text-base font-semibold tracking-tight">硬盘占用</h2>

        <div className="titlebar-no-drag absolute left-1/2 -translate-x-1/2 inline-flex items-center rounded-[10px] bg-foreground/[0.06] p-[3px]">
          {(
            [
              ["overview", "占用分布"],
              ["changes", "变化追踪"],
              ["cleanup", "清理建议"],
              ["history", "基线与记录"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={cn(
                "rounded-[7px] px-3 py-1 text-xs font-medium whitespace-nowrap transition-all cursor-pointer",
                tab === id
                  ? "bg-card text-foreground shadow-lift"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <Button
          size="sm"
          variant="outline"
          className="titlebar-no-drag"
          disabled={scanning || loading}
          onClick={() => void scan()}
        >
          {scanning ? <Spinner className="h-3.5 w-3.5" /> : <RefreshCw className="h-3.5 w-3.5" />}
          {report ? "重新扫描" : "开始扫描"}
        </Button>
      </header>

      <div className="flex-1 overflow-y-auto p-5">
        <div className="mx-auto max-w-4xl space-y-4">
          {error && (
            <Alert variant="destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <AlertDescription className="mt-0">{error}</AlertDescription>
            </Alert>
          )}

          {scanning && <ScanProgressCard progress={progress} />}

          {viewingOld && report && tab !== "history" && (
            <Alert variant="info">
              <History className="mt-0.5 h-4 w-4 shrink-0" />
              <AlertDescription className="mt-0 flex flex-wrap items-center justify-between gap-2">
                <span>正在查看 {formatTime(report.scanned_at)} 的扫描记录，不是最新结果。</span>
                <Button size="sm" variant="outline" onClick={() => latest && void viewSnapshot(latest).then(() => setTab(tab))}>
                  回到最新
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {loading ? (
            <div className="flex items-center justify-center py-16 text-muted-foreground">
              <Spinner className="h-5 w-5" />
            </div>
          ) : !report ? (
            !scanning && <EmptyState onScan={() => void scan()} onImport={() => void importBaseline()} />
          ) : (
            <>
              <SummaryCard report={report} />

              {tab === "overview" && (
                <OverviewTab
                  report={report}
                  expanded={expanded}
                  onToggle={toggleExpanded}
                  onReveal={(p) => void reveal(p)}
                />
              )}

              {tab === "changes" && (
                <ChangesTab
                  report={report}
                  compare={compare}
                  onCompare={setCompare}
                  threshold={threshold}
                  onThreshold={setThreshold}
                  showAllLevels={showAllLevels}
                  onShowAllLevels={setShowAllLevels}
                  onManageBaseline={() => setTab("history")}
                  onReveal={(p) => void reveal(p)}
                />
              )}

              {tab === "cleanup" && (
                <CleanupTab
                  readOnly={viewingOld}
                  suggestions={report.suggestions}
                  confirmId={confirmId}
                  busyId={busyId}
                  doneIds={doneIds}
                  onAsk={setConfirmId}
                  onRun={(s) => void runCleanup(s)}
                  onReveal={(p) => void reveal(p)}
                />
              )}

              {tab === "history" && (
                <HistoryTab
                  history={history}
                  viewingId={report.snapshot_id}
                  onView={(s) => void viewSnapshot(s)}
                  onSetBaseline={(s) => void setBaseline(s)}
                  onDelete={(s) => void deleteSnapshot(s)}
                  onImport={() => void importBaseline()}
                  onOpenFolder={() => void api.openDiskSnapshotDir()}
                />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function ScanProgressCard({ progress }: { progress: DiskScanProgress | null }) {
  const pct = progress && progress.total > 0 ? (progress.step / progress.total) * 100 : 5;
  return (
    <Card>
      <CardContent className="space-y-2.5 py-4">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Spinner className="h-4 w-4" />
          正在扫描… {progress && progress.step > 0 ? `（${progress.step}/${progress.total}）` : ""}
        </div>
        <Progress value={pct} />
        <div className="text-xs text-muted-foreground">
          {progress?.label ?? "准备中"}。整个过程只读取目录大小，不会改动任何文件。
        </div>
      </CardContent>
    </Card>
  );
}

function EmptyState({ onScan, onImport }: { onScan: () => void; onImport: () => void }) {
  return (
    <Card>
      <CardContent className="flex flex-col items-center gap-3 px-6 py-12 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10 text-primary">
          <HardDrive className="h-6 w-6" />
        </div>
        <div className="text-base font-semibold">看看硬盘被谁占用了</div>
        <div className="max-w-md text-xs leading-relaxed text-muted-foreground">
          扫描会统计系统卷与你的数据、应用数据、已安装应用、各类缓存和个人文件夹的占用，
          并把结果保存为基线。以后再扫描，就能看到哪些目录比基线增长了超过 100 MB。
        </div>
        <div className="flex flex-wrap justify-center gap-2 pt-1">
          <Button onClick={onScan}>
            <RefreshCw className="h-3.5 w-3.5" />
            开始扫描
          </Button>
          <Button variant="outline" onClick={onImport}>
            <Upload className="h-3.5 w-3.5" />
            导入已有基线（.tsv）
          </Button>
        </div>
        <div className="text-[11px] text-muted-foreground">
          大约需要 1–3 分钟；首次扫描时 macOS 可能会询问是否允许访问「文稿」「下载」等文件夹。
        </div>
      </CardContent>
    </Card>
  );
}

function SummaryCard({ report }: { report: DiskReport }) {
  const total = report.disk_total_bytes;
  const free = report.disk_free_bytes;
  const used = total > 0 ? total - free : report.system_bytes + report.user_data_bytes;
  const pct = (n: number) => (total > 0 ? (n / total) * 100 : 0);
  const system = report.system_bytes;
  const user = report.user_data_bytes;
  const usedPct = total > 0 ? Math.round((used / total) * 100) : 0;

  return (
    <Card>
      <CardContent className="space-y-3.5 py-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-semibold tracking-tight">{formatBytes(used)}</span>
            <span className="text-sm text-muted-foreground">
              已用 / 共 {formatBytes(total)}（{usedPct}%）
            </span>
          </div>
          <div className="text-xs text-muted-foreground">
            扫描于 {formatTime(report.scanned_at)}
            {report.baseline && ` · 基线 ${formatTime(report.baseline.scanned_at)}`}
          </div>
        </div>

        <div className="flex h-3 w-full overflow-hidden rounded-full bg-secondary">
          {system > 0 && (
            <div className="h-full bg-slate-400 dark:bg-slate-500" style={{ width: `${pct(system)}%` }} />
          )}
          <div className="h-full bg-primary" style={{ width: `${pct(user || used - system)}%` }} />
        </div>

        <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
          {system > 0 && (
            <Legend color="bg-slate-400 dark:bg-slate-500" label="系统固定开销" value={formatBytes(system)} />
          )}
          <Legend color="bg-primary" label="你的数据" value={formatBytes(user)} />
          <Legend color="bg-secondary border border-border" label="可用" value={formatBytes(free)} />
          {report.user_data_delta_bytes != null && report.compare_to && (
            <span
              className={cn(
                "ml-auto font-medium",
                report.user_data_delta_bytes > 0 ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"
              )}
            >
              你的数据比{report.compare_to.mode === "baseline" ? "基线" : "上次"}
              {formatDelta(report.user_data_delta_bytes)}
            </span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function Legend({ color, label, value }: { color: string; label: string; value: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-muted-foreground">
      <span className={cn("h-2.5 w-2.5 rounded-[3px]", color)} />
      {label}
      <span className="font-medium text-foreground">{value}</span>
    </span>
  );
}

function OverviewTab({
  report,
  expanded,
  onToggle,
  onReveal,
}: {
  report: DiskReport;
  expanded: Set<string>;
  onToggle: (id: string) => void;
  onReveal: (path: string) => void;
}) {
  const systemVolumes = report.volumes.filter((v) => v.role !== "Data" && v.used_bytes > 0);
  const maxCat = Math.max(1, ...report.categories.map((c) => c.bytes), report.unaccounted_bytes);

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            你的数据
            <Badge variant="secondary">{formatBytes(report.user_data_bytes)}</Badge>
          </CardTitle>
          <CardDescription>Data 卷里真正可以管理的部分，点开查看具体目录</CardDescription>
        </CardHeader>
        <CardContent className="space-y-1.5">
          {report.categories.map((c) => (
            <CategoryRow
              key={c.id}
              category={c}
              max={maxCat}
              open={expanded.has(c.id)}
              onToggle={() => onToggle(c.id)}
              onReveal={onReveal}
            />
          ))}
          {report.unaccounted_bytes > 0 && (
            <div className="rounded-lg px-2.5 py-2">
              <BarLine
                label="系统数据 / 无权限读取"
                hint="系统日志、Spotlight 索引、本地快照等，需要完全磁盘访问权限才能细查"
                bytes={report.unaccounted_bytes}
                max={maxCat}
                muted
              />
            </div>
          )}
        </CardContent>
      </Card>

      <div className="space-y-4">
        {systemVolumes.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Lock className="h-3.5 w-3.5 text-muted-foreground" />
                系统固定开销
              </CardTitle>
              <CardDescription>由 macOS 管理，无法也无需清理</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {systemVolumes.map((v) => (
                <div key={v.name} className="flex items-start justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="truncate font-medium text-foreground">{v.name}</div>
                    <div className="text-muted-foreground">{VOLUME_NOTES[v.role] ?? v.role}</div>
                  </div>
                  <span className="shrink-0 tabular-nums">{formatBytes(v.used_bytes)}</span>
                </div>
              ))}
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle>最大的目录</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1">
            {report.top_entries.slice(0, 10).map((e) => (
              <button
                key={e.path}
                type="button"
                title={`在访达中显示 ${e.path}`}
                onClick={() => onReveal(e.path)}
                className="flex w-full items-center justify-between gap-2 rounded-md px-1.5 py-1 text-left text-xs hover:bg-muted/60 cursor-pointer"
              >
                <span className="min-w-0 truncate">{lastName(e.path)}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">{formatBytes(e.bytes)}</span>
              </button>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function BarLine({
  label,
  hint,
  bytes,
  max,
  muted = false,
}: {
  label: string;
  hint?: string;
  bytes: number;
  max: number;
  muted?: boolean;
}) {
  return (
    <div className="min-w-0 flex-1">
      <div className="flex items-baseline justify-between gap-3">
        <span className={cn("truncate text-sm font-medium", muted && "text-muted-foreground")}>{label}</span>
        <span className="shrink-0 text-sm tabular-nums">{formatBytes(bytes)}</span>
      </div>
      {hint && <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{hint}</div>}
      <Progress
        value={(bytes / max) * 100}
        className="mt-1.5 h-1"
        indicatorClassName={muted ? "bg-muted-foreground/40" : undefined}
      />
    </div>
  );
}

function CategoryRow({
  category,
  max,
  open,
  onToggle,
  onReveal,
}: {
  category: DiskCategory;
  max: number;
  open: boolean;
  onToggle: () => void;
  onReveal: (path: string) => void;
}) {
  const hasChildren = category.children.length > 0;
  return (
    <div className={cn("rounded-lg transition-colors", open && "bg-muted/40")}>
      <button
        type="button"
        disabled={!hasChildren}
        onClick={onToggle}
        className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-muted/50 disabled:cursor-default disabled:hover:bg-transparent cursor-pointer"
      >
        <span className="mt-[3px] w-3.5 shrink-0 text-muted-foreground">
          {hasChildren && (open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />)}
        </span>
        <BarLine label={category.label} hint={category.description} bytes={category.bytes} max={max} />
      </button>
      {open && (
        <div className="space-y-0.5 pb-2 pl-8 pr-2.5">
          {category.children.map((child) => (
            <div
              key={child.path}
              className="group flex items-center justify-between gap-3 rounded-md px-2 py-1 text-xs hover:bg-background/70"
            >
              <span className="min-w-0 truncate font-mono text-[11px]" title={child.path}>
                {shortPath(child.path)}
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  title="在访达中显示"
                  onClick={() => onReveal(child.path)}
                  className="text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 cursor-pointer"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                </button>
                <span className="w-16 text-right tabular-nums">{formatBytes(child.bytes)}</span>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Segmented<T extends string | number>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="inline-flex items-center rounded-[9px] bg-foreground/[0.06] p-[3px]">
      {options.map(([id, label]) => (
        <button
          key={String(id)}
          type="button"
          onClick={() => onChange(id)}
          className={cn(
            "rounded-[6px] px-2.5 py-0.5 text-xs font-medium whitespace-nowrap transition-all cursor-pointer",
            value === id ? "bg-card text-foreground shadow-lift" : "text-muted-foreground hover:text-foreground"
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function ChangesTab({
  report,
  compare,
  onCompare,
  threshold,
  onThreshold,
  showAllLevels,
  onShowAllLevels,
  onManageBaseline,
  onReveal,
}: {
  report: DiskReport;
  compare: DiskCompareMode;
  onCompare: (m: DiskCompareMode) => void;
  threshold: number;
  onThreshold: (n: number) => void;
  showAllLevels: boolean;
  onShowAllLevels: (v: boolean) => void;
  onManageBaseline: () => void;
  onReveal: (path: string) => void;
}) {
  const visible = useMemo(
    () => report.changes.filter((c) => showAllLevels || !c.redundant),
    [report.changes, showAllLevels]
  );
  const grown = visible.filter((c) => c.delta_bytes > 0);
  const shrunk = visible.filter((c) => c.delta_bytes < 0);
  const hiddenCount = report.changes.length - visible.length;
  const isBaselineSelf = !report.compare_to && compare === "baseline";

  return (
    <Card>
      <CardHeader className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>哪里变多了</CardTitle>
            <CardDescription className="mt-1">
              {report.compare_to
                ? `${compare === "baseline" ? "基线" : "上次扫描"}（${formatTime(report.compare_to.scanned_at)}）→ 本次（${formatTime(report.scanned_at)}），只列出变化超过 ${report.threshold_mb >= 1000 ? `${report.threshold_mb / 1000} GB` : `${report.threshold_mb} MB`} 的目录`
                : "把每次扫描和基线（或上一次）对比，列出变化明显的目录"}
            </CardDescription>
          </div>
          <Button size="sm" variant="outline" onClick={onManageBaseline}>
            <Flag className="h-3.5 w-3.5" />
            管理基线
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            value={compare}
            onChange={onCompare}
            options={[
              ["baseline", "对比基线"],
              ["previous", "对比上一次"],
            ] as const}
          />
          <Segmented
            value={threshold}
            onChange={onThreshold}
            options={THRESHOLDS.map((t) => [t, t >= 1000 ? `${t / 1000} GB` : `${t} MB`] as const)}
          />
          <label className="ml-auto inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={showAllLevels}
              onChange={(e) => onShowAllLevels(e.target.checked)}
              className="accent-[var(--primary)]"
            />
            显示父目录{hiddenCount > 0 && !showAllLevels ? `（已合并 ${hiddenCount} 项）` : ""}
          </label>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {!report.compare_to ? (
          <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/30 px-4 py-3.5 text-xs text-muted-foreground">
            <Flag className="h-4 w-4 shrink-0 text-primary" />
            {isBaselineSelf
              ? "本次扫描就是基线。过一段时间再扫描一次，这里会列出比基线增长或减少的目录。"
              : "还没有更早的扫描记录可以对比。"}
          </div>
        ) : visible.length === 0 ? (
          <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/30 px-4 py-3.5 text-xs text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
            没有超过阈值的变化，硬盘占用很稳定。
          </div>
        ) : (
          <>
            {grown.length > 0 && (
              <ChangeList title="增长" icon={TrendingUp} tone="up" changes={grown} onReveal={onReveal} />
            )}
            {shrunk.length > 0 && (
              <ChangeList title="减少" icon={TrendingDown} tone="down" changes={shrunk} onReveal={onReveal} />
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

const STATUS_LABEL: Record<DiskChange["status"], string | null> = {
  grown: null,
  shrunk: null,
  new: "新增",
  gone: "已消失",
};

function ChangeList({
  title,
  icon: Icon,
  tone,
  changes,
  onReveal,
}: {
  title: string;
  icon: typeof TrendingUp;
  tone: "up" | "down";
  changes: DiskChange[];
  onReveal: (path: string) => void;
}) {
  return (
    <div>
      <div
        className={cn(
          "mb-1.5 flex items-center gap-1.5 text-xs font-medium",
          tone === "up" ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"
        )}
      >
        <Icon className="h-3.5 w-3.5" />
        {title}（{changes.length}）
      </div>
      <div className="overflow-hidden rounded-lg border border-border">
        {changes.map((c, i) => (
          <div
            key={c.path}
            className={cn(
              "group flex items-center gap-3 px-3 py-2 text-xs",
              i > 0 && "border-t border-border",
              c.redundant && "opacity-60"
            )}
          >
            <span
              className={cn(
                "w-20 shrink-0 font-medium tabular-nums",
                tone === "up" ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"
              )}
            >
              {formatDelta(c.delta_bytes)}
            </span>
            <span className="min-w-0 flex-1 truncate font-mono text-[11px]" title={c.path}>
              {shortPath(c.path)}
            </span>
            {STATUS_LABEL[c.status] && (
              <Badge variant={c.status === "new" ? "info" : "secondary"} className="text-[10px]">
                {STATUS_LABEL[c.status]}
              </Badge>
            )}
            {c.redundant && (
              <Badge variant="outline" className="text-[10px] font-normal text-muted-foreground">
                含子目录
              </Badge>
            )}
            <span className="w-16 shrink-0 text-right tabular-nums text-muted-foreground">
              {c.status === "gone" ? "—" : formatBytes(c.new_bytes)}
            </span>
            {c.status !== "gone" && (
              <button
                type="button"
                title="在访达中显示"
                onClick={() => onReveal(c.path)}
                className="shrink-0 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 cursor-pointer"
              >
                <FolderOpen className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function CleanupTab({
  readOnly,
  suggestions,
  confirmId,
  busyId,
  doneIds,
  onAsk,
  onRun,
  onReveal,
}: {
  readOnly: boolean;
  suggestions: DiskCleanupSuggestion[];
  confirmId: string | null;
  busyId: string | null;
  doneIds: Set<string>;
  onAsk: (id: string | null) => void;
  onRun: (s: DiskCleanupSuggestion) => void;
  onReveal: (path: string) => void;
}) {
  const safe = suggestions.filter((s) => s.level === "safe");
  const review = suggestions.filter((s) => s.level === "review");
  const sum = (list: DiskCleanupSuggestion[]) => list.reduce((n, s) => n + s.bytes, 0);

  const rowProps = { readOnly, confirmId, busyId, doneIds, onAsk, onRun, onReveal };

  return (
    <>
      <Alert variant="info">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
        <AlertDescription className="mt-0">
          {readOnly
            ? "这是历史扫描里的清理建议，只能查看。回到最新结果后才能执行清理。"
            : "OpenBox 不会自动删除任何文件。每一项都要你点两次确认；「移到废纸篓」的内容在清倒废纸篓之前都可以恢复。"}
        </AlertDescription>
      </Alert>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-emerald-500" />
            安全，可重新生成
            {safe.length > 0 && <Badge variant="success">合计约 {formatBytes(sum(safe))}</Badge>}
          </CardTitle>
          <CardDescription>缓存和下载包，删掉后应用会按需重新生成或下载</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {safe.length === 0 ? (
            <EmptyLine text="没有发现体积较大的缓存" />
          ) : (
            safe.map((s) => <SuggestionRow key={s.id} s={s} {...rowProps} />)
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-amber-500" />
            需要你确认
            {review.length > 0 && <Badge variant="warning">合计约 {formatBytes(sum(review))}</Badge>}
          </CardTitle>
          <CardDescription>可能包含账号数据、聊天记录、模型或你还在用的应用，请先确认用途</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {review.length === 0 ? (
            <EmptyLine text="没有需要特别关注的大目录" />
          ) : (
            review.map((s) => <SuggestionRow key={s.id} s={s} {...rowProps} />)
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Lock className="h-3.5 w-3.5 text-muted-foreground" />
            不要动
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 sm:grid-cols-2">
          {DO_NOT_TOUCH.map((d) => (
            <div key={d.title} className="rounded-lg border border-border bg-muted/30 px-3 py-2.5">
              <div className="text-xs font-medium">{d.title}</div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">{d.detail}</div>
            </div>
          ))}
        </CardContent>
      </Card>
    </>
  );
}

function EmptyLine({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
      {text}
    </div>
  );
}

function SuggestionRow({
  s,
  readOnly,
  confirmId,
  busyId,
  doneIds,
  onAsk,
  onRun,
  onReveal,
}: {
  s: DiskCleanupSuggestion;
  readOnly: boolean;
  confirmId: string | null;
  busyId: string | null;
  doneIds: Set<string>;
  onAsk: (id: string | null) => void;
  onRun: (s: DiskCleanupSuggestion) => void;
  onReveal: (path: string) => void;
}) {
  const done = doneIds.has(s.id);
  const busy = busyId === s.id;
  const confirming = confirmId === s.id;
  const actionLabel = s.action === "brew_cleanup" ? "运行 brew cleanup" : "移到废纸篓";
  const confirmLabel = s.action === "brew_cleanup" ? "确认清理" : "确认移到废纸篓";

  return (
    <div
      className={cn(
        "flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3",
        confirming && "border-destructive/40 bg-destructive/5",
        done && "opacity-60"
      )}
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <span className={cn(done && "line-through")}>{s.title}</span>
          <span className="text-xs font-normal tabular-nums text-muted-foreground">{formatBytes(s.bytes)}</span>
          {done && <Badge variant="success">已处理</Badge>}
        </div>
        <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{s.detail}</div>
        <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground/80" title={s.path}>
          {shortPath(s.path)}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {confirming ? (
          <>
            <Button size="sm" variant="ghost" onClick={() => onAsk(null)}>
              取消
            </Button>
            <Button size="sm" variant="destructive" onClick={() => onRun(s)}>
              {confirmLabel}
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="ghost" title="在访达中显示" onClick={() => onReveal(s.path)}>
              <FolderOpen className="h-3.5 w-3.5" />
              {s.action === "reveal" && "在访达中显示"}
            </Button>
            {s.action !== "reveal" && (
              <Button
                size="sm"
                variant="outline"
                disabled={readOnly || done || busy || Boolean(busyId)}
                onClick={() => onAsk(s.id)}
              >
                {busy ? <Spinner className="h-3.5 w-3.5" /> : <Trash2 className="h-3.5 w-3.5" />}
                {actionLabel}
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function DeltaText({ bytes, className }: { bytes: number | null; className?: string }) {
  if (bytes == null) return <span className={cn("text-muted-foreground", className)}>—</span>;
  const flat = Math.abs(bytes) < 50e6;
  return (
    <span
      className={cn(
        "tabular-nums",
        flat
          ? "text-muted-foreground"
          : bytes > 0
            ? "text-amber-600 dark:text-amber-400"
            : "text-emerald-600 dark:text-emerald-400",
        className
      )}
    >
      {flat ? "持平" : formatDelta(bytes)}
    </span>
  );
}

function deltaOf(a: DiskSnapshotInfo | null | undefined, b: DiskSnapshotInfo | null | undefined): number | null {
  if (!a || !b || a.user_data_bytes <= 0 || b.user_data_bytes <= 0) return null;
  return a.user_data_bytes - b.user_data_bytes;
}

function HistoryTab({
  history,
  viewingId,
  onView,
  onSetBaseline,
  onDelete,
  onImport,
  onOpenFolder,
}: {
  history: DiskHistory | null;
  viewingId: string;
  onView: (s: DiskSnapshotInfo) => void;
  onSetBaseline: (s: DiskSnapshotInfo) => void;
  onDelete: (s: DiskSnapshotInfo) => void;
  onImport: () => void;
  onOpenFolder: () => void;
}) {
  const [confirm, setConfirm] = useState<{ id: string; action: "baseline" | "delete" } | null>(null);

  if (!history) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground">
        <Spinner className="h-5 w-5" />
      </div>
    );
  }

  const { baseline, snapshots } = history;
  const latest = snapshots[0];
  const sourceExists = Boolean(baseline?.source_id && snapshots.some((s) => s.id === baseline.source_id));
  const maxData = Math.max(1, ...snapshots.map((s) => s.user_data_bytes));
  const latestVsBase = deltaOf(latest, baseline);

  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Flag className="h-4 w-4 text-primary" />
                当前基线
              </CardTitle>
              <CardDescription className="mt-1">
                「变化追踪」默认拿最新一次扫描和基线比。建议在清理完硬盘、装好常用软件后，把当时的扫描设为基线。
              </CardDescription>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={onImport}>
                <Upload className="h-3.5 w-3.5" />
                从文件导入（.tsv）
              </Button>
              <Button size="sm" variant="ghost" onClick={onOpenFolder} title="在访达中打开快照文件夹">
                <FolderOpen className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {baseline ? (
            <div className="grid gap-3 rounded-lg border border-primary/25 bg-primary/[0.04] px-4 py-3 sm:grid-cols-4">
              <Stat label="基线时间" value={formatTime(baseline.scanned_at)} hint={
                baseline.source_id
                  ? sourceExists
                    ? "来自这次扫描记录"
                    : "来源扫描记录已删除，基线副本仍在"
                  : "从文件导入"
              } />
              <Stat label="你的数据" value={baseline.user_data_bytes > 0 ? formatBytes(baseline.user_data_bytes) : "—"} />
              <Stat label="可用空间" value={baseline.disk_free_bytes > 0 ? formatBytes(baseline.disk_free_bytes) : "—"} />
              <div>
                <div className="text-[11px] text-muted-foreground">最新一次比基线</div>
                <div className="mt-0.5 text-base font-semibold">
                  {latest && latest.id !== baseline.source_id ? <DeltaText bytes={latestVsBase} /> : <span className="text-muted-foreground">—</span>}
                </div>
                <div className="text-[11px] text-muted-foreground">
                  {latest && latest.id !== baseline.source_id ? `${formatTime(latest.scanned_at)} 扫描` : "最新一次就是基线"}
                </div>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/30 px-4 py-3.5 text-xs text-muted-foreground">
              <Flag className="h-4 w-4 shrink-0 text-primary" />
              还没有基线。第一次扫描会自动设为基线，你也可以在下面的记录里挑一次，或者导入 disk_scan.sh 生成的 .tsv。
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <History className="h-4 w-4 text-muted-foreground" />
            扫描记录
            {snapshots.length > 0 && <Badge variant="secondary">{snapshots.length} 次</Badge>}
          </CardTitle>
          <CardDescription>每次扫描都会自动保存（每份只有几 KB）。可以查看任意一次的结果，或者把它设为基线。</CardDescription>
        </CardHeader>
        <CardContent>
          {snapshots.length === 0 ? (
            <EmptyLine text="还没有扫描记录，点右上角「开始扫描」" />
          ) : (
            <div className="overflow-hidden rounded-lg border border-border">
              <div className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_84px_84px_200px] items-center gap-4 border-b border-border bg-muted/40 px-3 py-1.5 text-[11px] text-muted-foreground">
                <span>扫描时间</span>
                <span>你的数据</span>
                <span className="text-right">比上一次</span>
                <span className="text-right">比基线</span>
                <span />
              </div>
              {snapshots.map((s, i) => {
                const isBase = baseline?.source_id === s.id;
                const isViewing = viewingId === s.id;
                const asking = confirm?.id === s.id ? confirm.action : null;
                return (
                  <div
                    key={s.id}
                    className={cn(
                      "grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_84px_84px_200px] items-center gap-4 px-3 py-2 text-xs",
                      i > 0 && "border-t border-border",
                      isViewing && "bg-primary/[0.04]",
                      asking === "delete" && "bg-destructive/5"
                    )}
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="font-medium tabular-nums">{formatTime(s.scanned_at)}</span>
                      {i === 0 && <Badge variant="secondary" className="text-[10px]">最新</Badge>}
                      {isBase && <Badge variant="info" className="text-[10px]">基线</Badge>}
                      {isViewing && i !== 0 && <Badge variant="outline" className="text-[10px]">正在查看</Badge>}
                    </div>
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="w-16 shrink-0 tabular-nums">{s.user_data_bytes > 0 ? formatBytes(s.user_data_bytes) : "—"}</span>
                      <Progress value={(s.user_data_bytes / maxData) * 100} className="h-1 min-w-0 flex-1" />
                    </div>
                    <DeltaText bytes={deltaOf(s, snapshots[i + 1])} className="text-right" />
                    {isBase ? (
                      <span className="text-right text-muted-foreground">基线</span>
                    ) : (
                      <DeltaText bytes={deltaOf(s, baseline)} className="text-right" />
                    )}
                    <div className="flex items-center justify-end gap-1">
                      {asking ? (
                        <>
                          <Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>
                            取消
                          </Button>
                          <Button
                            size="sm"
                            variant={asking === "delete" ? "destructive" : "default"}
                            onClick={() => {
                              setConfirm(null);
                              if (asking === "delete") onDelete(s);
                              else onSetBaseline(s);
                            }}
                          >
                            {asking === "delete" ? "确认删除" : "确认设为基线"}
                          </Button>
                        </>
                      ) : (
                        <>
                          <Button size="sm" variant="ghost" title="查看这次扫描的结果" disabled={isViewing} onClick={() => onView(s)}>
                            <Eye className="h-3.5 w-3.5" />
                            查看
                          </Button>
                          {!isBase && (
                            <Button size="sm" variant="ghost" title="把这次扫描设为基线" onClick={() => setConfirm({ id: s.id, action: "baseline" })}>
                              <Flag className="h-3.5 w-3.5" />
                              设为基线
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            title="删除这次扫描记录"
                            className="text-muted-foreground hover:text-destructive"
                            onClick={() => setConfirm({ id: s.id, action: "delete" })}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className="mt-0.5 truncate text-base font-semibold tabular-nums">{value}</div>
      {hint && <div className="truncate text-[11px] text-muted-foreground">{hint}</div>}
    </div>
  );
}
