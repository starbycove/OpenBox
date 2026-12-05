import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, Copy, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";

interface PageErrorBoundaryProps {
  /** Shown in the fallback so the user knows which module failed. */
  pageLabel?: string;
  children: ReactNode;
}

interface PageErrorBoundaryState {
  error: Error | null;
  copied: boolean;
}

/**
 * Contains a render crash to the page that caused it, so the sidebar,
 * status bar and running install tasks stay usable instead of the whole
 * window going blank. Remount it (e.g. with `key={activeTab}`) to reset.
 */
export class PageErrorBoundary extends Component<
  PageErrorBoundaryProps,
  PageErrorBoundaryState
> {
  state: PageErrorBoundaryState = { error: null, copied: false };

  static getDerivedStateFromError(error: Error): Partial<PageErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Page render failed:", error, info.componentStack);
  }

  private handleRetry = () => {
    this.setState({ error: null, copied: false });
  };

  private handleCopy = async () => {
    const { error } = this.state;
    if (!error) return;
    try {
      await navigator.clipboard.writeText(`${error.name}: ${error.message}\n${error.stack ?? ""}`);
      this.setState({ copied: true });
    } catch {
      // clipboard may be unavailable; nothing useful to do
    }
  };

  render() {
    const { error, copied } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="flex h-full items-center justify-center p-8">
        <div className="animate-sb-fade-up w-full max-w-md rounded-2xl border border-border/85 bg-card p-6 text-center shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-destructive/10 text-destructive">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <h2 className="text-sm font-semibold">
            {this.props.pageLabel ? `「${this.props.pageLabel}」加载出错` : "页面加载出错"}
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            其它模块和后台任务不受影响。可以重试，或复制错误信息反馈给开发者。
          </p>
          <pre className="mt-4 max-h-28 overflow-auto rounded-lg bg-muted/70 px-3 py-2 text-left font-mono text-[11px] leading-relaxed text-muted-foreground whitespace-pre-wrap break-all">
            {error.message || String(error)}
          </pre>
          <div className="mt-4 flex justify-center gap-2">
            <Button size="sm" variant="outline" onClick={this.handleCopy}>
              <Copy className="h-3.5 w-3.5" />
              {copied ? "已复制" : "复制错误"}
            </Button>
            <Button size="sm" onClick={this.handleRetry}>
              <RotateCcw className="h-3.5 w-3.5" />
              重试
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
