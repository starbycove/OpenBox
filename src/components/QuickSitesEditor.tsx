import { Fragment, useEffect, useState } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  Edit3,
  GripVertical,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { QuickSiteIcon } from "@/components/QuickSiteIcon";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  DEFAULT_QUICK_SITES,
  MAX_QUICK_SITES,
  OTHER_GROUP_ID,
  QUICK_SITE_GROUPS,
  QUICK_SITE_ICON_KEYS,
  moveItem,
  newQuickSiteId,
  normalizeQuickSiteUrl,
  quickSiteHost,
  sortSitesByGroup,
} from "@/lib/quickSites";
import { cn } from "@/lib/utils";
import type { QuickSite } from "@/types";

interface DraftForm {
  id: string | null; // null = adding a new site
  label: string;
  url: string;
  icon: string | null;
  supportsAuthUser: boolean;
  group: string;
}

const EMPTY_FORM: DraftForm = {
  id: null,
  label: "",
  url: "",
  icon: null,
  supportsAuthUser: false,
  group: OTHER_GROUP_ID,
};

/**
 * Modal for managing the shared quick-launch sites: drag or arrow to reorder,
 * add, edit and delete. Changes apply only when saved.
 */
export function QuickSitesEditor({
  open,
  sites,
  onClose,
  onSave,
}: {
  open: boolean;
  sites: QuickSite[];
  onClose: () => void;
  onSave: (next: QuickSite[] | null) => Promise<void>;
}) {
  const [draft, setDraft] = useState<QuickSite[]>(sites);
  const [form, setForm] = useState<DraftForm | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [resetToDefault, setResetToDefault] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  useEffect(() => {
    if (open) {
      setDraft(sites);
      setForm(null);
      setFormError(null);
      setSaveError(null);
      setResetToDefault(false);
    }
    // Only reset when the dialog opens, not on every upstream change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const updateDraft = (next: QuickSite[]) => {
    setDraft(sortSitesByGroup(next));
    setResetToDefault(false);
  };

  /** Dropping onto a site in another group also moves the dragged site into that group. */
  const dropOnto = (from: number, to: number) => {
    const group = draft[to].group;
    const moved = draft.map((s, i) => (i === from ? { ...s, group } : s));
    updateDraft(moveItem(moved, from, to));
  };

  const startAdd = () => {
    setForm({ ...EMPTY_FORM });
    setFormError(null);
  };

  const startEdit = (site: QuickSite) => {
    setForm({
      id: site.id,
      label: site.label,
      url: site.url,
      icon: site.icon,
      supportsAuthUser: site.supportsAuthUser,
      group: site.group,
    });
    setFormError(null);
  };

  const commitForm = () => {
    if (!form) return;
    const url = normalizeQuickSiteUrl(form.url);
    if (!url) {
      setFormError("请输入有效的网址，例如 https://example.com");
      return;
    }
    const label = form.label.trim() || quickSiteHost(url);
    if (form.id) {
      updateDraft(
        draft.map((s) =>
          s.id === form.id
            ? {
                ...s,
                label,
                url,
                icon: form.icon,
                supportsAuthUser: form.supportsAuthUser,
                group: form.group,
              }
            : s
        )
      );
    } else {
      if (draft.length >= MAX_QUICK_SITES) {
        setFormError(`最多添加 ${MAX_QUICK_SITES} 个网站`);
        return;
      }
      updateDraft([
        ...draft,
        {
          id: newQuickSiteId(),
          label,
          url,
          icon: form.icon,
          supportsAuthUser: form.supportsAuthUser,
          group: form.group,
        },
      ]);
    }
    setForm(null);
    setFormError(null);
  };

  const remove = (id: string) => {
    updateDraft(draft.filter((s) => s.id !== id));
    if (form?.id === id) setForm(null);
  };

  const restoreDefaults = () => {
    setDraft(DEFAULT_QUICK_SITES);
    setResetToDefault(true);
    setForm(null);
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(resetToDefault ? null : draft);
      onClose();
    } catch (e) {
      setSaveError(`保存失败：${String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const previewSite = form
    ? {
        label: form.label,
        url: normalizeQuickSiteUrl(form.url) ?? "",
        icon: form.icon,
      }
    : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      data-testid="quick-sites-editor"
    >
      <Card className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden shadow-2xl">
        <CardHeader className="flex flex-row items-center justify-between border-b border-border py-3.5">
          <div>
            <CardTitle className="text-base">管理快捷网站</CardTitle>
            <CardDescription>
              所有账号共用这份列表，菜单栏面板的圆盘也按这些分组和顺序展开
            </CardDescription>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </CardHeader>

        <div className="flex-1 space-y-3 overflow-y-auto p-4 text-xs">
          {draft.length === 0 && (
            <div className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-muted-foreground">
              还没有快捷网站，点下面的「添加网站」开始
            </div>
          )}

          <ul className="space-y-1.5">
            {draft.map((site, idx) => (
              <Fragment key={site.id}>
              {site.group !== draft[idx - 1]?.group && (
                <li className="px-1 pt-2 text-[11px] font-medium text-muted-foreground first:pt-0">
                  {QUICK_SITE_GROUPS.find((g) => g.id === site.group)?.label}
                </li>
              )}
              <li
                data-testid={`quick-site-row-${site.id}`}
                draggable
                onDragStart={(e) => {
                  setDragIndex(idx);
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", site.id);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  if (dragOverIndex !== idx) setDragOverIndex(idx);
                }}
                onDragLeave={() => {
                  if (dragOverIndex === idx) setDragOverIndex(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragIndex !== null) dropOnto(dragIndex, idx);
                  setDragIndex(null);
                  setDragOverIndex(null);
                }}
                onDragEnd={() => {
                  setDragIndex(null);
                  setDragOverIndex(null);
                }}
                className={cn(
                  "flex items-center gap-2 rounded-lg border bg-card px-2 py-1.5 transition-colors",
                  form?.id === site.id ? "border-primary/60 bg-primary/5" : "border-border",
                  dragIndex === idx && "opacity-50",
                  dragOverIndex === idx && dragIndex !== idx && "border-primary ring-2 ring-primary/20"
                )}
              >
                <GripVertical
                  className="h-4 w-4 shrink-0 cursor-grab text-muted-foreground/70"
                  aria-hidden="true"
                />
                <span className="w-5 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">
                  {idx + 1}
                </span>
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border/70 bg-muted/40">
                  <QuickSiteIcon site={site} className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium text-foreground">{site.label}</div>
                  <div className="truncate text-[11px] text-muted-foreground">
                    {quickSiteHost(site.url)}
                    {site.supportsAuthUser ? " · 带账号参数" : ""}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0"
                    title="上移"
                    aria-label={`上移 ${site.label}`}
                    disabled={site.group !== draft[idx - 1]?.group}
                    onClick={() => updateDraft(moveItem(draft, idx, idx - 1))}
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0"
                    title="下移"
                    aria-label={`下移 ${site.label}`}
                    disabled={site.group !== draft[idx + 1]?.group}
                    onClick={() => updateDraft(moveItem(draft, idx, idx + 1))}
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0"
                    title="编辑"
                    aria-label={`编辑 ${site.label}`}
                    onClick={() => startEdit(site)}
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                    title="删除"
                    aria-label={`删除 ${site.label}`}
                    onClick={() => remove(site.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </li>
              </Fragment>
            ))}
          </ul>

          {form ? (
            <div
              className="space-y-3 rounded-lg border border-primary/40 bg-primary/[0.03] p-3"
              data-testid="quick-site-form"
            >
              <div className="text-[13px] font-medium text-foreground">
                {form.id ? "编辑网站" : "添加网站"}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-muted-foreground">名称</span>
                  <Input
                    value={form.label}
                    placeholder="例如 Notion"
                    onChange={(e) => setForm({ ...form, label: e.target.value })}
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-muted-foreground">网址</span>
                  <Input
                    value={form.url}
                    placeholder="https://www.notion.so"
                    autoFocus
                    onChange={(e) => setForm({ ...form, url: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitForm();
                    }}
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-muted-foreground">分组</span>
                <select
                  value={form.group}
                  onChange={(e) => setForm({ ...form, group: e.target.value })}
                  className="block h-9 w-full rounded-md border border-border bg-card px-2 text-foreground"
                >
                  {QUICK_SITE_GROUPS.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="space-y-1">
                <span className="text-muted-foreground">图标</span>
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setForm({ ...form, icon: null })}
                    className={cn(
                      "flex h-8 items-center gap-1.5 rounded-md border px-2 cursor-pointer",
                      form.icon === null ? "border-primary bg-primary/10" : "border-border hover:bg-muted"
                    )}
                    title="使用网站自己的图标"
                  >
                    {previewSite && previewSite.url ? (
                      <QuickSiteIcon site={{ ...previewSite, icon: null }} className="h-4 w-4" />
                    ) : null}
                    <span>网站图标</span>
                  </button>
                  {QUICK_SITE_ICON_KEYS.map((key) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setForm({ ...form, icon: key })}
                      className={cn(
                        "flex h-8 w-8 items-center justify-center rounded-md border cursor-pointer",
                        form.icon === key ? "border-primary bg-primary/10" : "border-border hover:bg-muted"
                      )}
                      title={key}
                      aria-label={`使用 ${key} 图标`}
                    >
                      <QuickSiteIcon site={{ url: "", label: key, icon: key }} className="h-4 w-4" />
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={form.supportsAuthUser}
                  onChange={(e) => setForm({ ...form, supportsAuthUser: e.target.checked })}
                />
                <span>
                  打开时带上账号参数（authuser），适合 Google 系的网站
                </span>
              </label>

              {formError && (
                <div className="flex items-center gap-1.5 text-destructive">
                  <AlertCircle className="h-3.5 w-3.5" />
                  {formError}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => setForm(null)}>
                  取消
                </Button>
                <Button size="sm" onClick={commitForm}>
                  <Check className="mr-1 h-3.5 w-3.5" />
                  {form.id ? "更新" : "添加"}
                </Button>
              </div>
            </div>
          ) : (
            <Button
              size="sm"
              variant="outline"
              className="w-full"
              onClick={startAdd}
              disabled={draft.length >= MAX_QUICK_SITES}
            >
              <Plus className="mr-1 h-3.5 w-3.5" />
              添加网站
            </Button>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border px-4 py-3">
          <Button size="sm" variant="ghost" onClick={restoreDefaults} title={`恢复成内置的 ${DEFAULT_QUICK_SITES.length} 个网站`}>
            <RotateCcw className="mr-1 h-3.5 w-3.5" />
            恢复默认
          </Button>
          <div className="flex items-center gap-2">
            {saveError && <span className="text-xs text-destructive">{saveError}</span>}
            <Button size="sm" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button size="sm" onClick={() => void handleSave()} disabled={saving || form !== null}>
              {saving ? "保存中…" : "保存"}
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
}
