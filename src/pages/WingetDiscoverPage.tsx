import { useEffect, useState } from "react";
import { AlertCircle, Download, Search } from "lucide-react";
import { api } from "@/api";
import { AppIcon } from "@/components/AppIcon";
import { SourceBadge } from "@/components/SourceBadge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { AppItem, InstallTask, WingetPackage, WingetStatus } from "@/types";

interface WingetDiscoverPageProps {
  tasks: InstallTask[];
  winget: WingetStatus | null;
  onInstall: (item: AppItem) => void;
  onOpenEnv: () => void;
}

function toAppItem(hit: WingetPackage): AppItem {
  return {
    id: hit.id,
    name: hit.name || hit.id,
    group: "winget",
    description: hit.version ? `winget ${hit.version}` : "winget",
    kind: "winget",
    brew_casks: [],
    brew_formula: null,
    github_repo: null,
    website: null,
    dock_apps: [],
    icon_url: null,
    winget_id: hit.id,
    winget_source: hit.source || null,
  };
}

export function WingetDiscoverPage({
  tasks,
  winget,
  onInstall,
  onOpenEnv,
}: WingetDiscoverPageProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<WingetPackage[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      setError(null);
      setSearched(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(null);
      api
        .searchWingetCatalog(q, 40)
        .then((hits) => {
          if (cancelled) return;
          setResults(hits);
          setSearched(true);
        })
        .catch((err) => {
          if (cancelled) return;
          setResults([]);
          setSearched(true);
          setError(String(err));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  const wingetMissing = winget != null && !winget.installed;

  return (
    <div className="flex h-full flex-col">
      <header data-tauri-drag-region className="page-header justify-between">
        <div>
          <h2 className="text-base font-semibold tracking-tight">发现应用</h2>
          <p className="text-xs text-muted-foreground">用本机 winget 搜索并安装软件</p>
        </div>
      </header>

      <div className="flex-1 space-y-4 overflow-y-auto p-5">
        <div className="mx-auto flex max-w-4xl flex-col gap-4">
          {wingetMissing && (
            <Alert variant="destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <AlertTitle>还没有 winget</AlertTitle>
              <AlertDescription>
                <p>{winget?.guidance}</p>
                <Button size="sm" variant="outline" className="mt-3" onClick={onOpenEnv}>
                  去本机环境安装 App Installer
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {winget?.installed && winget.sources_available === false && (
            <Alert>
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <AlertTitle>winget 源暂时不可用</AlertTitle>
              <AlertDescription>
                {winget.source_error || "软件源没有响应。可以先到本机环境重新检测。"}
              </AlertDescription>
            </Alert>
          )}

          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索软件名或包标识，例如 Visual Studio Code、Git.Git"
              className="pl-9"
              disabled={wingetMissing}
            />
          </div>

          {loading && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner className="h-4 w-4" />
              正在搜索 winget…
            </div>
          )}

          {error && (
            <Alert variant="destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <AlertDescription className="mt-0">{error}</AlertDescription>
            </Alert>
          )}

          {!loading && searched && !error && results.length === 0 && (
            <p className="text-sm text-muted-foreground">没有找到匹配的 winget 软件包。</p>
          )}

          <ul className="flex flex-col gap-2">
            {results.map((hit) => {
              const busy = tasks.some(
                (task) =>
                  task.app.id === hit.id &&
                  (task.status === "queued" || task.status === "running")
              );
              return (
                <li
                  key={`${hit.source}:${hit.id}`}
                  className="flex items-center gap-3 rounded-xl border border-border bg-card px-3 py-3"
                >
                  <AppIcon name={hit.name || hit.id} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-sm font-semibold">{hit.name || hit.id}</span>
                      <SourceBadge source="winget" />
                      {hit.source && (
                        <span className="text-[11px] text-muted-foreground">{hit.source}</span>
                      )}
                    </div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">
                      {hit.id}
                      {hit.version ? ` · ${hit.version}` : ""}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    disabled={busy || hit.truncated}
                    title={hit.truncated ? "winget 截断了包标识，请换一个更精确的关键词" : undefined}
                    onClick={() => onInstall(toAppItem(hit))}
                  >
                    <Download className="h-3.5 w-3.5" />
                    {busy ? "已在队列" : hit.truncated ? "标识不完整" : "安装"}
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}
