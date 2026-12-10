import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, ArrowUpCircle, RefreshCw, Trash2 } from "lucide-react";
import { api } from "@/api";
import { AppIcon } from "@/components/AppIcon";
import { SourceBadge } from "@/components/SourceBadge";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { AppItem, InstallTask, WingetInstalledPackage, WingetStatus } from "@/types";

interface WingetInstalledPageProps {
  tasks: InstallTask[];
  winget: WingetStatus | null;
  onUpgrade: (item: AppItem) => void;
  onUninstall: (item: AppItem) => void;
  onOpenEnv: () => void;
}

function toAppItem(pkg: WingetInstalledPackage): AppItem {
  return {
    id: pkg.id,
    name: pkg.name || pkg.id,
    group: "winget",
    description: pkg.version ? `已安装 ${pkg.version}` : "winget",
    kind: "winget",
    brew_casks: [],
    brew_formula: null,
    github_repo: null,
    website: null,
    dock_apps: [],
    icon_url: null,
    winget_id: pkg.id,
    winget_source: pkg.source || null,
  };
}

export function WingetInstalledPage({
  tasks,
  winget,
  onUpgrade,
  onUninstall,
  onOpenEnv,
}: WingetInstalledPageProps) {
  const [rows, setRows] = useState<WingetInstalledPackage[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [pendingUninstall, setPendingUninstall] = useState<WingetInstalledPackage | null>(null);
  const wingetMissing = winget != null && !winget.installed;
  const activeCount = tasks.filter(
    (task) => task.status === "queued" || task.status === "running"
  ).length;
  const previousActive = useRef(0);

  const load = useCallback(async () => {
    if (wingetMissing) return;
    setLoading(true);
    setError(null);
    try {
      const list = await api.listInstalledWinget();
      setRows(list);
      setLoaded(true);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [wingetMissing]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (previousActive.current > 0 && activeCount === 0) {
      void load();
    }
    previousActive.current = activeCount;
  }, [activeCount, load]);

  const manageableCount = rows.filter((row) => row.manageable).length;

  return (
    <div className="flex h-full flex-col">
      <header data-tauri-drag-region className="page-header justify-between">
        <div>
          <h2 className="text-base font-semibold tracking-tight">已安装</h2>
          <p className="text-xs text-muted-foreground">
            来自本机 winget list
            {loaded ? `，${rows.length} 项，其中 ${manageableCount} 项可以升级或卸载` : ""}
          </p>
        </div>
        <Button size="sm" variant="outline" disabled={loading || wingetMissing} onClick={() => void load()}>
          {loading ? <Spinner className="h-3.5 w-3.5" /> : <RefreshCw className="h-3.5 w-3.5" />}
          刷新
        </Button>
      </header>

      <div className="flex-1 space-y-4 overflow-y-auto p-5">
        <div className="mx-auto flex max-w-4xl flex-col gap-3">
          {wingetMissing && (
            <Alert variant="destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0 flex-1">
                <AlertTitle>还没有 winget</AlertTitle>
                <p className="mt-1 text-xs leading-relaxed opacity-90">{winget?.guidance}</p>
                <Button size="sm" variant="outline" className="mt-3" onClick={onOpenEnv}>
                  去本机环境安装 App Installer
                </Button>
              </div>
            </Alert>
          )}

          {error && (
            <Alert variant="destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <p className="min-w-0 flex-1 text-xs leading-relaxed">{error}</p>
            </Alert>
          )}

          {loading && rows.length === 0 && !error && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner className="h-4 w-4" />
              正在读取 winget list…
            </div>
          )}

          {!loading && loaded && rows.length === 0 && !error && (
            <p className="text-sm text-muted-foreground">winget 没有列出已安装的软件。</p>
          )}

          {pendingUninstall && (
            <Alert>
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0 flex-1">
                <AlertTitle>确认卸载 {pendingUninstall.name}？</AlertTitle>
                <p className="mt-1 text-xs leading-relaxed opacity-90">
                  将调用 winget uninstall --id {pendingUninstall.id}。这个操作不能撤销。
                </p>
                <div className="mt-3 flex gap-2">
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={() => {
                      onUninstall(toAppItem(pendingUninstall));
                      setPendingUninstall(null);
                    }}
                  >
                    卸载
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setPendingUninstall(null)}>
                    取消
                  </Button>
                </div>
              </div>
            </Alert>
          )}

          <ul className="flex flex-col gap-2">
            {rows.map((row) => {
              const busy = tasks.some(
                (task) =>
                  (task.app.winget_id === row.id || task.app.id === row.id) &&
                  (task.status === "queued" || task.status === "running")
              );
              return (
                <li
                  key={`${row.source}:${row.id}:${row.name}`}
                  className="flex items-center gap-3 rounded-xl border border-border bg-card px-3 py-3"
                >
                  <AppIcon name={row.name || row.id} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-sm font-semibold">{row.name || row.id}</span>
                      {row.source ? <SourceBadge source="winget" /> : null}
                      {row.available ? (
                        <span className="text-[11px] text-primary">可升级到 {row.available}</span>
                      ) : null}
                    </div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">
                      {row.id}
                      {row.version ? ` · ${row.version}` : ""}
                      {row.source ? ` · ${row.source}` : ""}
                    </div>
                    {!row.manageable && (
                      <p className="text-[11px] text-muted-foreground">
                        这条记录没有可用的 winget 包标识，不能从这里升级或卸载。
                      </p>
                    )}
                  </div>
                  {row.manageable && (
                    <div className="flex shrink-0 gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => onUpgrade(toAppItem(row))}
                      >
                        <ArrowUpCircle className="h-3.5 w-3.5" />
                        升级
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => setPendingUninstall(row)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        卸载
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}
