import type { TrayClockFormatPreset, TrayClockSettings } from "@/types";

export const TRAY_CLOCK_SETTINGS_CHANGED_EVENT = "tray-clock-settings-changed";
export const DEFAULT_CUSTOM_CLOCK_FORMAT = "HH:mm";
export const MAX_CUSTOM_FORMAT_CHARS = 40;
export const MAX_RENDERED_TITLE_CHARS = 48;
export const BEIJING_UTC_OFFSET_MS = 8 * 3600 * 1000;

export const DEFAULT_TRAY_CLOCK_SETTINGS: TrayClockSettings = {
  show_beijing_clock: true,
  format_preset: "hm",
  custom_format: DEFAULT_CUSTOM_CLOCK_FORMAT,
  center_in_menu_bar: false,
};

export interface TrayClockPresetOption {
  id: TrayClockFormatPreset;
  label: string;
  description: string;
  template: string | null;
}

export const TRAY_CLOCK_PRESETS: TrayClockPresetOption[] = [
  {
    id: "hm",
    label: "精简 24 小时",
    description: "HH:mm",
    template: "HH:mm",
  },
  {
    id: "hms",
    label: "带秒 24 小时",
    description: "HH:mm:ss",
    template: "HH:mm:ss",
  },
  {
    id: "md_hm",
    label: "日期 + 时间",
    description: "MM/DD HH:mm",
    template: "MM/DD HH:mm",
  },
  {
    id: "weekday_hm",
    label: "星期 + 时间",
    description: "EEE HH:mm",
    template: "EEE HH:mm",
  },
  {
    id: "md_weekday_hm",
    label: "日期 + 星期",
    description: "MM/DD EEE HH:mm",
    template: "MM/DD EEE HH:mm",
  },
  {
    id: "prefix_hm",
    label: "北京前缀",
    description: "北京 HH:mm",
    template: "北京 HH:mm",
  },
  {
    id: "h12_hm",
    label: "12 小时制",
    description: "A h:mm · 上午/下午",
    template: "A h:mm",
  },
  {
    id: "custom",
    label: "自定义模板",
    description: "自由组合占位符",
    template: null,
  },
];

export interface TrayClockTokenChip {
  token: string;
  label: string;
}

export const TRAY_CLOCK_TOKEN_CHIPS: TrayClockTokenChip[] = [
  { token: "YYYY", label: "年" },
  { token: "MM", label: "月" },
  { token: "DD", label: "日" },
  { token: "EEE", label: "周几" },
  { token: "EEEE", label: "星期几" },
  { token: "HH", label: "24时" },
  { token: "hh", label: "12时" },
  { token: "mm", label: "分" },
  { token: "ss", label: "秒" },
  { token: "A", label: "上午/下午" },
  { token: "a", label: "AM/PM" },
  { token: "北京 ", label: "北京前缀" },
];

const FORMAT_TOKENS = [
  "YYYY",
  "EEEE",
  "EEE",
  "MM",
  "DD",
  "HH",
  "hh",
  "mm",
  "ss",
  "M",
  "D",
  "H",
  "h",
  "A",
  "a",
] as const;

const WEEKDAYS_SHORT = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;
const WEEKDAYS_LONG = [
  "星期日",
  "星期一",
  "星期二",
  "星期三",
  "星期四",
  "星期五",
  "星期六",
] as const;

const VALID_PRESETS = new Set<TrayClockFormatPreset>([
  "hm",
  "hms",
  "md_hm",
  "weekday_hm",
  "md_weekday_hm",
  "prefix_hm",
  "h12_hm",
  "custom",
]);

function stripControlChars(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001F\u007F-\u009F]/g, "");
}

export function countUnicodeChars(text: string): number {
  return Array.from(text).length;
}

export function sanitizeCustomFormat(raw: string): string {
  const withoutCtrl = stripControlChars(raw);
  return Array.from(withoutCtrl).slice(0, MAX_CUSTOM_FORMAT_CHARS).join("");
}

export function isTrayClockFormatPreset(value: unknown): value is TrayClockFormatPreset {
  return typeof value === "string" && VALID_PRESETS.has(value as TrayClockFormatPreset);
}

export function sanitizeTrayClockSettings(
  raw: Partial<TrayClockSettings> | null | undefined
): TrayClockSettings {
  return {
    show_beijing_clock:
      typeof raw?.show_beijing_clock === "boolean"
        ? raw.show_beijing_clock
        : DEFAULT_TRAY_CLOCK_SETTINGS.show_beijing_clock,
    format_preset: isTrayClockFormatPreset(raw?.format_preset)
      ? raw.format_preset
      : DEFAULT_TRAY_CLOCK_SETTINGS.format_preset,
    custom_format:
      typeof raw?.custom_format === "string"
        ? sanitizeCustomFormat(raw.custom_format)
        : DEFAULT_TRAY_CLOCK_SETTINGS.custom_format,
    center_in_menu_bar: raw?.center_in_menu_bar === true,
  };
}

export function presetTemplate(preset: TrayClockFormatPreset): string | null {
  const found = TRAY_CLOCK_PRESETS.find((item) => item.id === preset);
  return found?.template ?? null;
}

export function getEffectiveClockTemplate(settings: TrayClockSettings): string {
  const presetTpl = presetTemplate(settings.format_preset);
  if (presetTpl !== null) {
    return presetTpl;
  }
  const cleaned = sanitizeCustomFormat(settings.custom_format).trim();
  return cleaned.length > 0 ? cleaned : DEFAULT_CUSTOM_CLOCK_FORMAT;
}

function scanTemplate(template: string): { hasSeconds: boolean; hasTokens: boolean } {
  const cleaned = sanitizeCustomFormat(template).trim();
  if (!cleaned) {
    return { hasSeconds: false, hasTokens: false };
  }
  let hasSeconds = false;
  let hasTokens = false;
  let idx = 0;
  while (idx < cleaned.length) {
    let matched: string | null = null;
    for (const tok of FORMAT_TOKENS) {
      if (cleaned.startsWith(tok, idx)) {
        matched = tok;
        break;
      }
    }
    if (matched) {
      hasTokens = true;
      if (matched === "ss") {
        hasSeconds = true;
      }
      idx += matched.length;
    } else {
      const cp = cleaned.codePointAt(idx);
      idx += cp !== undefined && cp > 0xffff ? 2 : 1;
    }
  }
  return { hasSeconds, hasTokens };
}

export function templateHasSeconds(template: string): boolean {
  return scanTemplate(template).hasSeconds;
}

export function needsSecondTicks(settings: TrayClockSettings): boolean {
  return settings.show_beijing_clock && templateHasSeconds(getEffectiveClockTemplate(settings));
}

function renderTemplateRaw(template: string, now: Date): string {
  const cleaned = sanitizeCustomFormat(template).trim();
  const effective = cleaned.length > 0 ? cleaned : DEFAULT_CUSTOM_CLOCK_FORMAT;

  const bj = new Date(now.getTime() + BEIJING_UTC_OFFSET_MS);
  const year = bj.getUTCFullYear();
  const month = bj.getUTCMonth() + 1;
  const day = bj.getUTCDate();
  const hour24 = bj.getUTCHours();
  const minute = bj.getUTCMinutes();
  const second = bj.getUTCSeconds();
  const weekday = bj.getUTCDay();
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;

  let out = "";
  let idx = 0;
  while (idx < effective.length) {
    let matched: (typeof FORMAT_TOKENS)[number] | null = null;
    for (const tok of FORMAT_TOKENS) {
      if (effective.startsWith(tok, idx)) {
        matched = tok;
        break;
      }
    }
    if (matched) {
      switch (matched) {
        case "YYYY":
          out += String(year).padStart(4, "0");
          break;
        case "EEEE":
          out += WEEKDAYS_LONG[weekday];
          break;
        case "EEE":
          out += WEEKDAYS_SHORT[weekday];
          break;
        case "MM":
          out += String(month).padStart(2, "0");
          break;
        case "M":
          out += String(month);
          break;
        case "DD":
          out += String(day).padStart(2, "0");
          break;
        case "D":
          out += String(day);
          break;
        case "HH":
          out += String(hour24).padStart(2, "0");
          break;
        case "H":
          out += String(hour24);
          break;
        case "hh":
          out += String(hour12).padStart(2, "0");
          break;
        case "h":
          out += String(hour12);
          break;
        case "mm":
          out += String(minute).padStart(2, "0");
          break;
        case "ss":
          out += String(second).padStart(2, "0");
          break;
        case "A":
          out += hour24 < 12 ? "上午" : "下午";
          break;
        case "a":
          out += hour24 < 12 ? "AM" : "PM";
          break;
      }
      idx += matched.length;
    } else {
      const cp = effective.codePointAt(idx);
      const step = cp !== undefined && cp > 0xffff ? 2 : 1;
      out += effective.slice(idx, idx + step);
      idx += step;
    }
  }
  return out;
}

export function formatBeijingTemplate(template: string, now: Date = new Date()): string {
  const out = renderTemplateRaw(template, now);
  const capped = Array.from(out).slice(0, MAX_RENDERED_TITLE_CHARS).join("").trim();
  if (capped.length > 0) {
    return capped;
  }
  return renderTemplateRaw(DEFAULT_CUSTOM_CLOCK_FORMAT, now);
}

export function formatBeijingClock(
  settings: TrayClockSettings,
  now: Date = new Date()
): string {
  return formatBeijingTemplate(getEffectiveClockTemplate(settings), now);
}

export function formatBeijingTooltip(
  settings: TrayClockSettings,
  now: Date = new Date()
): string {
  if (!settings.show_beijing_clock) {
    return "OpenBox";
  }
  const tpl = needsSecondTicks(settings) ? "YYYY-MM-DD HH:mm:ss" : "YYYY-MM-DD HH:mm";
  return `OpenBox · 北京时间 ${formatBeijingTemplate(tpl, now)} (UTC+8)`;
}

export interface CustomTemplateValidation {
  charCount: number;
  isEmpty: boolean;
  hasTokens: boolean;
  hasSeconds: boolean;
  isOutputTruncated: boolean;
}

export function validateCustomTemplate(
  raw: string,
  now: Date = new Date()
): CustomTemplateValidation {
  const cleaned = sanitizeCustomFormat(raw);
  const charCount = countUnicodeChars(cleaned);
  const trimmed = cleaned.trim();
  const isEmpty = trimmed.length === 0;
  const scanned = scanTemplate(cleaned);
  const rawRendered = isEmpty ? "" : renderTemplateRaw(cleaned, now).trim();
  const isOutputTruncated = countUnicodeChars(rawRendered) > MAX_RENDERED_TITLE_CHARS;

  return {
    charCount,
    isEmpty,
    hasTokens: scanned.hasTokens,
    hasSeconds: scanned.hasSeconds,
    isOutputTruncated,
  };
}
