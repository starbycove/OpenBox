import {
  Activity,
  CheckCircle2,
  ExternalLink,
  Square,
  X,
  XCircle,
} from "lucide-react";
import { api } from "@/api";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import type { InstallTask } from "@/types";

export type RightPanelId = "activity" | null;

interface RightToolRailProps {
  activePanel: RightPanelId;
  onChangePanel: (panel: RightPanelId) => void;
  tasks: InstallTask[];
  activeTaskCount: number;
  onCancelTask: (taskId: string) => void;
  onCancelAllTasks: () => void;
  onGoQueue: () => void;
  shortcutMod?: string;
}

/**
 * Floating slide-over Live Activity Drawer anchored above the bottom status bar.
 */
export function RightToolRail({
  activePanel,
  onChangePanel,
  tasks,
  activeTaskCount,
  onCancelTask,
  onCancelAllTasks,
  onGoQueue,
  shortcutMod = "⌘",
}: RightToolRailProps) {
  if (!activePanel) return null;

  return (
    <div
      className="fixed inset-x-0 top-0 bottom-7 z-40 flex justify-end bg-black/10 p-2.5"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onChangePanel(null);
      }}
    >
      <aside className="animate-sb-slide-in shadow-float flex h-full w-[340px] shrink-0 flex-col overflow-hidden rounded-2xl bg-popover/95 backdrop-blur-xl select-none">
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-border/80 px-4">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-primary" />
            <span className="text-[13px] font-semibold text-foreground">
              实时任务
            </span>
            <kbd className="font-sans text-[10.5px] text-muted-foreground">{shortcutMod}J</kbd>
            {activeTaskCount > 0 && (
              <span className="rounded-full bg-primary/12 px-1.5 py-0.2 text-[10px] font-medium tabular-nums text-primary">
                {activeTaskCount}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            {activeTaskCount > 0 && (
              <button
                type="button"
                onClick={onCancelAllTasks}
                className="rounded-md px-2 py-1 text-[10.5px] font-medium text-destructive hover:bg-destructive/10 cursor-pointer"
              >
                全部终止
              </button>
            )}
            <button
              type="button"
              onClick={() => onChangePanel(null)}
              title="关闭"
              className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {activePanel === "activity" && (
          <div className="flex flex-1 flex-col overflow-hidden">
            <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
              {tasks.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 py-16 text-center text-xs text-muted-foreground">
                  <Activity className="h-6 w-6 opacity-35" />
                  <span>当前没有运行中的任务</span>
                </div>
              ) : (
                tasks.slice(0, 15).map((t) => {
                  const fallbackUrl =
                    t.app.website?.trim() ||
                    (t.app.github_repo?.trim()
                      ? `https://github.com/${t.app.github_repo.trim().replace(/^\/+|\/+$/g, "")}/releases`
                      : null);
                  return (
                    <div
                      key={t.task_id}
                      className="space-y-1.5 rounded-xl border border-border/70 bg-card p-3 shadow-soft"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          {t.status === "running" || t.status === "queued" ? (
                            <Spinner className="h-3 w-3 shrink-0 text-primary" />
                          ) : t.status === "success" ? (
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                          ) : (
                            <XCircle className="h-3.5 w-3.5 shrink-0 text-destructive" />
                          )}
                          <span className="truncate text-xs font-medium">
                            {t.app.name}
                          </span>
                        </div>
                        {(t.status === "running" || t.status === "queued") && (
                          <button
                            type="button"
                            onClick={() => onCancelTask(t.task_id)}
                            title="终止任务"
                            className="flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-destructive hover:bg-destructive/12 cursor-pointer"
                          >
                            <Square className="h-2.5 w-2.5 fill-current" />
                            终止
                          </button>
                        )}
                        {t.status === "error" &&
                          fallbackUrl &&
                          t.stage !== "cancelled" && (
                            <button
                              type="button"
                              onClick={() => api.openExternal(fallbackUrl)}
                              title={fallbackUrl}
                              className="flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-primary hover:bg-primary/12 cursor-pointer"
                            >
                              <ExternalLink className="h-2.5 w-2.5" />
                              官网
                            </button>
                          )}
                      </div>
                      <div className="truncate font-mono text-[10.5px] text-muted-foreground">
                        {t.logs[t.logs.length - 1] || "等待中..."}
                      </div>
                      <Progress
                        value={Math.max(4, t.progress)}
                        className="h-1"
                        indicatorClassName={
                          t.status === "error"
                            ? "bg-destructive"
                            : t.status === "success"
                            ? "bg-emerald-500"
                            : "bg-primary"
                        }
                      />
                    </div>
                  );
                })
              )}
            </div>
            <div className="border-t border-border/80 p-2.5">
              <Button
                size="sm"
                variant="outline"
                className="h-8 w-full text-xs"
                onClick={onGoQueue}
              >
                查看安装队列
              </Button>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
