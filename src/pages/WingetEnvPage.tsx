import { useState } from "react";
import { AlertCircle, CheckCircle2, RefreshCw } from "lucide-react";
import { api } from "@/api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import type { WingetStatus } from "@/types";

interface WingetEnvPageProps {
  status: WingetStatus | null;
  loading: boolean;
  onRefresh: () => void;
}

export function WingetEnvPage({ status, loading, onRefresh }: WingetEnvPageProps) {
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const openInstaller = async () => {
    setOpening(true);
    setNotice(null);
    try {
      await api.openAppInstaller();
      setNotice("已打开 App Installer 的安装页面。装好后回到这里重新检测。");
    } catch (err) {
      setNotice(String(err));
    } finally {
      setOpening(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <header data-tauri-drag-region className="page-header justify-between">
        <h2 className="text-base font-semibold tracking-tight">本机环境</h2>
        <Button size="sm" variant="outline" onClick={onRefresh} disabled={loading}>
          {loading ? <Spinner className="h-3.5 w-3.5" /> : <RefreshCw className="h-3.5 w-3.5" />}
          重新检测
        </Button>
      </header>

      <div className="flex-1 space-y-4 overflow-y-auto p-5">
        <div className="mx-auto max-w-4xl space-y-4">
          {notice && (
            <Alert>
              <AlertDescription className="mt-0">{notice}</AlertDescription>
            </Alert>
          )}

          <Card>
            <CardHeader>
              <CardTitle>winget</CardTitle>
              <CardDescription>
                Windows 版使用系统里的 winget（Microsoft App Installer）安装软件。没有它时只引导安装 App Installer，不捆绑 Scoop 或 Chocolatey。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {!status && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Spinner className="h-4 w-4" />
                  正在检测 winget…
                </div>
              )}

              {status && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <StatusTile
                    label="winget"
                    ok={status.installed}
                    title={status.installed ? "已安装" : "未安装"}
                    detail={status.version ? `v${status.version}` : status.guidance || "需要 App Installer"}
                  />
                  <StatusTile
                    label="软件源"
                    ok={status.sources_available}
                    title={status.sources_available ? "可用" : "不可用"}
                    detail={
                      status.source_error
                      || (status.sources.length > 0
                        ? status.sources.map((source) => source.name).join("、")
                        : "还没有列出 winget 或 msstore 源")
                    }
                  />
                  <div className="rounded-lg border border-border bg-muted/40 p-3">
                    <div className="text-xs text-muted-foreground">程序位置</div>
                    <div className="mt-1 break-all font-mono text-[11px] leading-relaxed">
                      {status.path || "未找到"}
                    </div>
                  </div>
                </div>
              )}

              {status && !status.installed && (
                <div className="flex flex-wrap items-center gap-3">
                  <Button onClick={() => void openInstaller()} disabled={opening}>
                    {opening ? <Spinner className="h-3.5 w-3.5" /> : null}
                    安装 App Installer
                  </Button>
                  <p className="text-xs text-muted-foreground">
                    这会打开 Microsoft Store 里的 App Installer。需要管理员权限时由 Windows UAC 询问，不会在 OpenBox 里另装包管理器。
                  </p>
                </div>
              )}
            </CardContent>
          </Card>

          {status && status.sources.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>已配置的源</CardTitle>
                <CardDescription>搜索和安装都走这些源，不直接下载 GitHub Release 安装包。</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {status.sources.map((source) => (
                  <div key={`${source.name}:${source.id}`} className="rounded-lg border border-border px-3 py-2">
                    <div className="text-sm font-medium">{source.name}</div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">{source.argument || source.id}</div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {status?.installed && !status.sources_available && (
            <Alert variant="destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <AlertDescription className="mt-0">
                {status.source_error || "winget 已安装，但软件源现在不可用。可以稍后重新检测。"}
              </AlertDescription>
            </Alert>
          )}
        </div>
      </div>
    </div>
  );
}

function StatusTile({
  label,
  ok,
  title,
  detail,
}: {
  label: string;
  ok: boolean;
  title: string;
  detail: string;
}) {
  return (
    <div className="rounded-lg border border-border bg-muted/40 p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 flex items-center gap-1.5 text-sm font-semibold">
        {ok ? (
          <CheckCircle2 className="h-4 w-4 text-emerald-500" />
        ) : (
          <AlertCircle className="h-4 w-4 text-amber-500" />
        )}
        {title}
      </div>
      <div className="mt-1 text-xs text-muted-foreground">{detail}</div>
    </div>
  );
}
