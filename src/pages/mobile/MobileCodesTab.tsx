import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  KeyRound,
  Mail,
  Pin,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  WifiOff,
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
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type {
  GmailFetchResult,
  GoogleAccountView,
  MailSummary,
  TotpCodeView,
} from "@/types";

interface MobileCodesTabProps {
  syncVersion: number;
  onGoToDeviceTab: () => void;
}

type CodesSubTab = "totp" | "gmail";

const PINNED_TOTP_STORAGE_KEY = "openbox_mobile_pinned_totp_v1";

function loadPinnedIds(): string[] {
  try {
    const raw = localStorage.getItem(PINNED_TOTP_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === "string")
      : [];
  } catch {
    return [];
  }
}

function savePinnedIds(ids: string[]): void {
  try {
    localStorage.setItem(PINNED_TOTP_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // ignore storage errors
  }
}

function formatOtpCode(code: string): string {
  if (code.length === 6) return `${code.slice(0, 3)} ${code.slice(3)}`;
  if (code.length === 8) return `${code.slice(0, 4)} ${code.slice(4)}`;
  return code;
}

function formatMailTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  const now = Date.now();
  const diffMin = Math.floor((now - dt.getTime()) / 60000);
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin} 分钟前`;
  if (diffMin < 24 * 60) {
    return dt.toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  return dt.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function CountdownRing({
  remaining,
  period,
}: {
  remaining: number;
  period: number;
}) {
  const safePeriod = Math.max(1, period);
  const ratio = Math.max(0, Math.min(1, remaining / safePeriod));
  const radius = 14;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - ratio);
  const urgent = remaining <= 5;

  return (
    <div className="relative flex h-9 w-9 shrink-0 items-center justify-center">
      <svg className="h-9 w-9 -rotate-90" viewBox="0 0 36 36">
        <circle
          cx="18"
          cy="18"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          className="text-muted/60"
        />
        <circle
          cx="18"
          cy="18"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          className={cn(
            "transition-all duration-500",
            urgent ? "text-destructive" : "text-primary"
          )}
        />
      </svg>
      <span
        className={cn(
          "absolute font-mono text-[10px] font-semibold tabular-nums",
          urgent ? "text-destructive" : "text-foreground"
        )}
      >
        {remaining}
      </span>
    </div>
  );
}

export function MobileCodesTab({
  syncVersion,
  onGoToDeviceTab,
}: MobileCodesTabProps) {
  const [subTab, setSubTab] = useState<CodesSubTab>("totp");
  const [accounts, setAccounts] = useState<GoogleAccountView[]>([]);
  const [totpMap, setTotpMap] = useState<Record<string, TotpCodeView>>({});
  const [loadingAccounts, setLoadingAccounts] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [pinnedIds, setPinnedIds] = useState<string[]>(() => loadPinnedIds());
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [toastText, setToastText] = useState<string | null>(null);

  // Gmail verification code state
  const [gmailResult, setGmailResult] = useState<GmailFetchResult | null>(null);
  const [gmailLoading, setGmailLoading] = useState(false);
  const [gmailError, setGmailError] = useState<string | null>(null);
  const [expandedMailKey, setExpandedMailKey] = useState<string | null>(null);
  const [pullOffset, setPullOffset] = useState(0);
  const touchStartYRef = useRef<number | null>(null);

  const loadLocalAccountsAndTotp = useCallback(async () => {
    try {
      const [list, codes] = await Promise.all([
        api.listGoogleAccounts(),
        api.getTotpCodes(),
      ]);
      setAccounts(list);
      const map: Record<string, TotpCodeView> = {};
      for (const c of codes) {
        map[c.account_id] = c;
      }
      setTotpMap(map);
    } catch {
      // keep existing state on transient errors
    } finally {
      setLoadingAccounts(false);
    }
  }, []);

  useEffect(() => {
    void loadLocalAccountsAndTotp();
  }, [loadLocalAccountsAndTotp, syncVersion]);

  const totpAccounts = useMemo(
    () => accounts.filter((a) => a.has_totp),
    [accounts]
  );
  const imapAccounts = useMemo(
    () => accounts.filter((a) => a.has_imap_password),
    [accounts]
  );

  // Live 1-second offline TOTP refresh
  useEffect(() => {
    if (totpAccounts.length === 0) return;
    let active = true;
    const refreshCodes = async () => {
      try {
        const codes = await api.getTotpCodes();
        if (!active) return;
        const map: Record<string, TotpCodeView> = {};
        for (const c of codes) {
          map[c.account_id] = c;
        }
        setTotpMap(map);
      } catch {
        // ignore
      }
    };
    const timer = window.setInterval(() => {
      void refreshCodes();
    }, 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [totpAccounts.length]);

  const handleCopy = async (key: string, value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setToastText(`已复制 ${label}：${value}`);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
      window.setTimeout(() => {
        setToastText((prev) => (prev === `已复制 ${label}：${value}` ? null : prev));
      }, 2400);
    } catch {
      setToastText(`请手动复制：${value}`);
    }
  };

  const togglePin = (accountId: string) => {
    setPinnedIds((prev) => {
      const next = prev.includes(accountId)
        ? prev.filter((id) => id !== accountId)
        : [accountId, ...prev];
      savePinnedIds(next);
      return next;
    });
  };

  const filteredTotpAccounts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = totpAccounts.filter((acc) => {
      if (!q) return true;
      return (
        acc.label.toLowerCase().includes(q) ||
        acc.email.toLowerCase().includes(q) ||
        acc.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
    const pinnedSet = new Set(pinnedIds);
    return [...list].sort((a, b) => {
      const ap = pinnedSet.has(a.id) ? 0 : 1;
      const bp = pinnedSet.has(b.id) ? 0 : 1;
      if (ap !== bp) return ap - bp;
      if (ap === 0) {
        return pinnedIds.indexOf(a.id) - pinnedIds.indexOf(b.id);
      }
      return 0;
    });
  }, [totpAccounts, searchQuery, pinnedIds]);

  const handleFetchGmail = useCallback(async () => {
    setGmailLoading(true);
    setGmailError(null);
    try {
      const res = await api.fetchGmailInbox(12);
      setGmailResult(res);
    } catch (e) {
      setGmailError(String(e));
    } finally {
      setGmailLoading(false);
    }
  }, []);

  // Auto-fetch Gmail once when user first switches to Gmail subtab and has IMAP accounts
  useEffect(() => {
    if (
      subTab === "gmail" &&
      imapAccounts.length > 0 &&
      !gmailResult &&
      !gmailLoading
    ) {
      void handleFetchGmail();
    }
  }, [subTab, imapAccounts.length, gmailResult, gmailLoading, handleFetchGmail]);

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (subTab !== "gmail" || gmailLoading) return;
    if (window.scrollY <= 0) {
      touchStartYRef.current = e.touches[0]?.clientY ?? null;
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (touchStartYRef.current === null || gmailLoading) return;
    const delta = (e.touches[0]?.clientY ?? 0) - touchStartYRef.current;
    if (delta > 0) {
      setPullOffset(Math.min(72, delta * 0.45));
    } else {
      setPullOffset(0);
    }
  };

  const handleTouchEnd = () => {
    if (touchStartYRef.current !== null && pullOffset >= 48 && !gmailLoading) {
      void handleFetchGmail();
    }
    touchStartYRef.current = null;
    setPullOffset(0);
  };

  if (loadingAccounts) {
    return (
      <div className="flex items-center justify-center py-12 text-xs text-muted-foreground">
        <Spinner className="mr-2 h-4 w-4" />
        正在加载加密保险箱...
      </div>
    );
  }

  if (accounts.length === 0) {
    return (
      <Card>
        <CardHeader className="items-center text-center">
          <div className="mb-1 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
            <KeyRound className="h-6 w-6" />
          </div>
          <CardTitle className="text-sm">尚未同步 Google 账号</CardTitle>
          <CardDescription className="max-w-xs pt-1 text-xs leading-relaxed">
            前往「设备」页扫码配对或同步 Mac 端的 Google 账号快照，即可在手机离线查看 2FA 动态码与提取 Gmail 验证码。
          </CardDescription>
        </CardHeader>
        <CardContent className="flex justify-center pt-0">
          <Button size="sm" className="h-9 text-xs" onClick={onGoToDeviceTab}>
            前往设备页同步
          </Button>
        </CardContent>
      </Card>
    );
  }

  const verificationCodes = gmailResult?.verification_codes ?? [];
  const otherMessages = (gmailResult?.messages ?? []).filter(
    (m) => !m.extracted_code
  );

  return (
    <div
      className="space-y-3"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      {/* 顶部子模式切换 */}
      <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-border bg-muted/40 p-1">
        <button
          type="button"
          onClick={() => setSubTab("totp")}
          className={cn(
            "flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-medium transition-colors cursor-pointer",
            subTab === "totp"
              ? "bg-card text-foreground shadow-2xs"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          <KeyRound className="h-3.5 w-3.5" />
          <span>2FA 动态码</span>
          <Badge variant="secondary" className="px-1.5 py-0 text-[10px] tabular-nums">
            {totpAccounts.length}
          </Badge>
        </button>
        <button
          type="button"
          onClick={() => setSubTab("gmail")}
          className={cn(
            "flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-medium transition-colors cursor-pointer",
            subTab === "gmail"
              ? "bg-card text-foreground shadow-2xs"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          <Mail className="h-3.5 w-3.5" />
          <span>Gmail 验证码</span>
          <Badge variant="secondary" className="px-1.5 py-0 text-[10px] tabular-nums">
            {verificationCodes.length > 0
              ? verificationCodes.length
              : imapAccounts.length}
          </Badge>
        </button>
      </div>

      {/* 复制反馈条 */}
      {toastText && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">
          <Check className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{toastText}</span>
        </div>
      )}

      {/* 子视图 1：2FA TOTP 列表（完全离线可用） */}
      {subTab === "totp" && (
        <div className="space-y-3">
          {totpAccounts.length === 0 ? (
            <Card>
              <CardHeader className="items-center text-center">
                <CardTitle className="text-sm">已同步账号暂未配置 2FA</CardTitle>
                <CardDescription className="text-xs leading-relaxed">
                  在 Mac 版 OpenBox「Google 账号」中为账号填入 TOTP 密钥或 otpauth:// 链接后，再点击同步即可随身离线使用。
                </CardDescription>
              </CardHeader>
              <CardContent className="flex justify-center pt-0">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs"
                  onClick={onGoToDeviceTab}
                >
                  去设备页重新同步
                </Button>
              </CardContent>
            </Card>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索账号名称、邮箱或标签..."
                    className="h-9 w-full rounded-lg border border-input bg-card pl-8 pr-3 text-xs outline-none focus:border-primary"
                  />
                </div>
                <Badge
                  variant="outline"
                  className="h-9 shrink-0 gap-1 px-2.5 text-[10px] text-muted-foreground"
                >
                  <ShieldCheck className="h-3 w-3 text-emerald-500" />
                  离线可用
                </Badge>
              </div>

              {filteredTotpAccounts.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border py-8 text-center text-xs text-muted-foreground">
                  没有匹配「{searchQuery}」的 2FA 账号
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredTotpAccounts.map((acc) => {
                    const totp = totpMap[acc.id];
                    const isPinned = pinnedIds.includes(acc.id);
                    const codeVal = totp?.code ?? "------";
                    const isCopied = copiedKey === `totp:${acc.id}`;

                    return (
                      <div
                        key={acc.id}
                        className={cn(
                          "rounded-xl border bg-card p-3.5 transition-colors",
                          isPinned
                            ? "border-primary/40 bg-primary/[0.03]"
                            : "border-border"
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className="h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: acc.color || "#2563eb" }}
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-xs font-semibold text-foreground">
                                  {acc.label}
                                </span>
                                {isPinned && (
                                  <Badge
                                    variant="secondary"
                                    className="px-1.5 py-0 text-[9px]"
                                  >
                                    置顶
                                  </Badge>
                                )}
                              </div>
                              <div className="truncate text-[11px] text-muted-foreground">
                                {acc.email}
                              </div>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => togglePin(acc.id)}
                            aria-label={isPinned ? "取消置顶" : "置顶账号"}
                            className={cn(
                              "flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors cursor-pointer",
                              isPinned
                                ? "bg-primary/10 text-primary"
                                : "text-muted-foreground hover:bg-muted hover:text-foreground"
                            )}
                          >
                            <Pin className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        <div className="mt-3 flex items-center justify-between gap-3">
                          <button
                            type="button"
                            onClick={() =>
                              totp &&
                              void handleCopy(`totp:${acc.id}`, totp.code, acc.label)
                            }
                            className="group flex flex-1 items-center gap-2.5 rounded-lg bg-muted/40 px-3 py-2 text-left transition-colors hover:bg-muted/70 active:scale-[0.99] cursor-pointer"
                          >
                            <span className="font-mono text-2xl font-bold tracking-[0.18em] text-foreground tabular-nums">
                              {formatOtpCode(codeVal)}
                            </span>
                            <span className="ml-auto inline-flex items-center gap-1 text-[11px] text-muted-foreground group-hover:text-primary">
                              {isCopied ? (
                                <>
                                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                                  <span className="text-emerald-600 dark:text-emerald-400">
                                    已复制
                                  </span>
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3.5 w-3.5" />
                                  <span>复制</span>
                                </>
                              )}
                            </span>
                          </button>

                          {totp && (
                            <CountdownRing
                              remaining={totp.remaining_seconds}
                              period={totp.period}
                            />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* 子视图 2：Gmail 验证码聚合 */}
      {subTab === "gmail" && (
        <div className="space-y-3">
          {pullOffset > 6 && (
            <div
              className="flex items-center justify-center text-[11px] text-muted-foreground transition-all"
              style={{ height: `${Math.round(pullOffset * 0.6)}px` }}
            >
              {pullOffset >= 48 ? "松开立即刷新 Gmail 收件箱..." : "继续下拉刷新"}
            </div>
          )}

          {imapAccounts.length === 0 ? (
            <Card>
              <CardHeader className="items-center text-center">
                <CardTitle className="text-sm">暂未配置 Gmail IMAP 密码</CardTitle>
                <CardDescription className="text-xs leading-relaxed">
                  在 Mac 版 OpenBox「Google 账号」中填入 Gmail 应用专用密码并同步到本机，即可自动聚合提取 6 位登录验证码。
                </CardDescription>
              </CardHeader>
              <CardContent className="flex justify-center pt-0">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs"
                  onClick={onGoToDeviceTab}
                >
                  去设备页同步
                </Button>
              </CardContent>
            </Card>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2">
                <div className="min-w-0 text-[11px] text-muted-foreground">
                  <div className="truncate font-medium text-foreground">
                    已配置 {imapAccounts.length} 个 Gmail 收件箱
                  </div>
                  <div className="truncate text-[10px]">
                    通道：{gmailResult?.proxy_used || "直连或本机代理设置"}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 shrink-0 px-2.5 text-xs"
                  disabled={gmailLoading}
                  onClick={() => void handleFetchGmail()}
                >
                  {gmailLoading ? (
                    <Spinner className="h-3.5 w-3.5" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  {gmailLoading ? "拉取中" : "刷新收件箱"}
                </Button>
              </div>

              {gmailError && (
                <Alert variant="destructive">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <AlertDescription className="mt-0 space-y-1.5 text-xs">
                    <div>{gmailError}</div>
                    <button
                      type="button"
                      onClick={onGoToDeviceTab}
                      className="underline underline-offset-2 cursor-pointer"
                    >
                      前往「设备」页配置局域网代理 →
                    </button>
                  </AlertDescription>
                </Alert>
              )}

              {/* 各账号连接状态 */}
              {gmailResult && gmailResult.statuses.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {gmailResult.statuses.map((st) => (
                    <Badge
                      key={st.account_id}
                      variant={st.error ? "destructive" : "outline"}
                      className="max-w-full gap-1 text-[10px]"
                      title={st.error || undefined}
                    >
                      {st.error ? (
                        <WifiOff className="h-2.5 w-2.5 shrink-0" />
                      ) : null}
                      <span className="truncate">{st.label}</span>
                      {st.error ? (
                        <span>· 连接失败</span>
                      ) : (
                        <span className="tabular-nums text-muted-foreground">
                          · 未读 {st.unread_count}
                        </span>
                      )}
                    </Badge>
                  ))}
                </div>
              )}

              {/* 高亮提取的验证码卡片 */}
              {verificationCodes.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 px-0.5 text-xs font-semibold text-foreground">
                    <Sparkles className="h-3.5 w-3.5 text-primary" />
                    <span>自动提取的验证码</span>
                  </div>
                  {verificationCodes.map((mail) => (
                    <GmailCodeCard
                      key={`code-${mail.account_id}-${mail.uid}`}
                      mail={mail}
                      expanded={
                        expandedMailKey === `code-${mail.account_id}-${mail.uid}`
                      }
                      copied={
                        copiedKey === `mail-${mail.account_id}-${mail.uid}`
                      }
                      onToggleExpand={() =>
                        setExpandedMailKey((prev) =>
                          prev === `code-${mail.account_id}-${mail.uid}`
                            ? null
                            : `code-${mail.account_id}-${mail.uid}`
                        )
                      }
                      onCopyCode={() =>
                        mail.extracted_code &&
                        void handleCopy(
                          `mail-${mail.account_id}-${mail.uid}`,
                          mail.extracted_code,
                          "邮件验证码"
                        )
                      }
                    />
                  ))}
                </div>
              )}

              {/* 近期邮件摘要（可展开） */}
              {gmailResult && verificationCodes.length === 0 && !gmailLoading && (
                <div className="rounded-xl border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
                  近期邮件中未检测到 6 位验证码，可点击右上角「刷新收件箱」重新拉取
                </div>
              )}

              {otherMessages.length > 0 && (
                <div className="space-y-2 pt-1">
                  <div className="px-0.5 text-[11px] font-medium text-muted-foreground">
                    近期收件箱（点击展开摘要）
                  </div>
                  {otherMessages.slice(0, 12).map((mail) => {
                    const mKey = `msg-${mail.account_id}-${mail.uid}`;
                    const isOpen = expandedMailKey === mKey;
                    return (
                      <div
                        key={mKey}
                        className="rounded-xl border border-border bg-card p-3"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedMailKey((prev) =>
                              prev === mKey ? null : mKey
                            )
                          }
                          className="flex w-full items-start justify-between gap-2 text-left cursor-pointer"
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                              <span
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{
                                  backgroundColor:
                                    mail.account_color || "#2563eb",
                                }}
                              />
                              <span className="truncate font-medium text-foreground/80">
                                {mail.account_label}
                              </span>
                              <span>·</span>
                              <span className="shrink-0">
                                {formatMailTime(mail.date_iso)}
                              </span>
                            </div>
                            <div
                              className={cn(
                                "truncate text-xs",
                                mail.unread
                                  ? "font-semibold text-foreground"
                                  : "text-foreground/90"
                              )}
                            >
                              {mail.subject}
                            </div>
                            <div className="truncate text-[11px] text-muted-foreground">
                              {mail.from}
                            </div>
                          </div>
                          {isOpen ? (
                            <ChevronUp className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" />
                          ) : (
                            <ChevronDown className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" />
                          )}
                        </button>
                        {isOpen && (
                          <div className="mt-2.5 border-t border-border/70 pt-2 text-[11px] leading-relaxed text-muted-foreground whitespace-pre-wrap break-words">
                            {mail.snippet || "（无正文摘要）"}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function GmailCodeCard({
  mail,
  expanded,
  copied,
  onToggleExpand,
  onCopyCode,
}: {
  mail: MailSummary;
  expanded: boolean;
  copied: boolean;
  onToggleExpand: () => void;
  onCopyCode: () => void;
}) {
  return (
    <div className="rounded-xl border border-primary/35 bg-card p-3.5 shadow-2xs">
      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          onClick={onToggleExpand}
          className="min-w-0 flex-1 text-left cursor-pointer"
        >
          <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: mail.account_color || "#2563eb" }}
            />
            <span className="truncate font-medium text-foreground/80">
              {mail.account_label}
            </span>
            <span>·</span>
            <span className="shrink-0">{formatMailTime(mail.date_iso)}</span>
          </div>
          <div className="mt-0.5 line-clamp-2 text-xs font-semibold text-foreground">
            {mail.subject}
          </div>
          <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
            {mail.from}
          </div>
        </button>

        <button
          type="button"
          onClick={onToggleExpand}
          aria-label={expanded ? "收起邮件摘要" : "展开邮件摘要"}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted cursor-pointer"
        >
          {expanded ? (
            <ChevronUp className="h-4 w-4" />
          ) : (
            <ChevronDown className="h-4 w-4" />
          )}
        </button>
      </div>

      {mail.extracted_code && (
        <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg bg-primary/10 px-3 py-2">
          <span className="font-mono text-xl font-bold tracking-[0.2em] text-primary tabular-nums">
            {mail.extracted_code}
          </span>
          <Button
            size="sm"
            variant={copied ? "secondary" : "default"}
            className="h-8 px-3 text-xs"
            onClick={onCopyCode}
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-500" />
                已复制
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                一键复制
              </>
            )}
          </Button>
        </div>
      )}

      {expanded && (
        <div className="mt-2.5 space-y-1 border-t border-border/70 pt-2 text-[11px] text-muted-foreground">
          <div className="text-[10px] text-muted-foreground/80">
            收件箱：{mail.account_email}
          </div>
          <div className="leading-relaxed whitespace-pre-wrap break-words text-foreground/85">
            {mail.snippet || "（无正文摘要）"}
          </div>
        </div>
      )}
    </div>
  );
}
