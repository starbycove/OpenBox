import { AlertCircle, Download } from "lucide-react";
import { AppIcon } from "@/components/AppIcon";
import { SourceBadge } from "@/components/SourceBadge";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  WINGET_STARTER_APPS,
  WINGET_STARTER_OMITTED,
  WINGET_STARTER_VERIFIED_AT,
  wingetStarterGroups,
  wingetStarterToAppItem,
} from "@/lib/wingetStarter";
import type { AppItem, InstallTask, WingetStatus } from "@/types";

interface WingetStarterPageProps {
  tasks: InstallTask[];
  winget: WingetStatus | null;
  onInstall: (item: AppItem) => void;
  onOpenEnv: () => void;
}

export function WingetStarterPage({
  tasks,
  winget,
  onInstall,
  onOpenEnv,
}: WingetStarterPageProps) {
  const groups = wingetStarterGroups();
  const wingetMissing = winget != null && !winget.installed;

  return (
    <div className="flex h-full flex-col">
      <header data-tauri-drag-region className="page-header justify-between">
        <div>
          <h2 className="text-base font-semibold tracking-tight">新机启航</h2>
          <p className="text-xs text-muted-foreground">
            从 Mac 版新机启航映射到 winget 的精选软件，共 {WINGET_STARTER_APPS.length} 个
          </p>
        </div>
      </header>

      <div className="flex-1 space-y-6 overflow-y-auto p-5">
        <div className="mx-auto flex max-w-4xl flex-col gap-6">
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

          {groups.map((group) => (
            <section key={group.category} className="space-y-2">
              <h3 className="text-sm font-semibold text-foreground">{group.category}</h3>
              <ul className="flex flex-col gap-2">
                {group.apps.map((app) => {
                  const busy = tasks.some(
                    (task) =>
                      (task.app.winget_id === app.wingetId || task.app.id === app.wingetId) &&
                      (task.status === "queued" || task.status === "running")
                  );
                  return (
                    <li
                      key={app.featured.id}
                      className="flex items-center gap-3 rounded-xl border border-border bg-card px-3 py-3"
                    >
                      <AppIcon name={app.featured.name} size="sm" />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-semibold">
                            {app.featured.name}
                          </span>
                          <SourceBadge source="winget" />
                        </div>
                        <p className="truncate text-xs text-muted-foreground">
                          {app.featured.description}
                        </p>
                        <div className="truncate font-mono text-[11px] text-muted-foreground">
                          {app.wingetId}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        disabled={busy || wingetMissing}
                        onClick={() => onInstall(wingetStarterToAppItem(app))}
                      >
                        <Download className="h-3.5 w-3.5" />
                        {busy ? "队列中" : "安装"}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}

          {WINGET_STARTER_OMITTED.length > 0 && (
            <Alert>
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0 flex-1">
                <AlertTitle>没有放进清单的软件</AlertTitle>
                <ul className="mt-1 space-y-1 text-xs leading-relaxed opacity-90">
                  {WINGET_STARTER_OMITTED.map((item) => (
                    <li key={item.name}>
                      {item.name}：{item.reason}
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-[11px] text-muted-foreground">
                  包标识对照 microsoft/winget-pkgs，核对日期 {WINGET_STARTER_VERIFIED_AT}。
                </p>
              </div>
            </Alert>
          )}
        </div>
      </div>
    </div>
  );
}
