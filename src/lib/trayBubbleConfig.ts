import type { BubbleSoundPreset, TrayBubbleSettings, WheelStyle } from "../types.ts";
import { sanitizeQuickSites } from "./quickSites.ts";

export const TRAY_BUBBLE_SETTINGS_CHANGED_EVENT = "tray-bubble-settings-changed";
export const TRAY_BUBBLE_STORAGE_KEY = "openbox-mock-tray-bubble-settings-v1";

export const MIN_BUBBLE_STAGGER_MS = 10;
export const MAX_BUBBLE_STAGGER_MS = 80;
export const DEFAULT_BUBBLE_STAGGER_MS = 30;

export const DEFAULT_TRAY_BUBBLE_SETTINGS: TrayBubbleSettings = {
  bubbleStaggerMs: DEFAULT_BUBBLE_STAGGER_MS,
  bubbleSoundEnabled: true,
  bubbleSoundPreset: "droplet",
  wheelStyle: "clockwise",
};

export interface TrayBubbleSpeedPreset {
  id: "turbo" | "brisk" | "gentle" | "slow";
  label: string;
  staggerMs: number;
  description: string;
  isDefault?: boolean;
}

export const TRAY_BUBBLE_SPEED_PRESETS: TrayBubbleSpeedPreset[] = [
  {
    id: "turbo",
    label: "极速",
    staggerMs: 14,
    description: "一瞬间全开",
  },
  {
    id: "brisk",
    label: "轻快",
    staggerMs: 30,
    description: "默认节奏",
    isDefault: true,
  },
  {
    id: "gentle",
    label: "舒缓",
    staggerMs: 50,
    description: "柔和绽放",
  },
  {
    id: "slow",
    label: "慢放",
    staggerMs: 72,
    description: "一层层看清",
  },
];

export interface TrayBubbleSoundPresetOption {
  id: BubbleSoundPreset;
  label: string;
  description: string;
}

export const TRAY_BUBBLE_SOUND_PRESETS: TrayBubbleSoundPresetOption[] = [
  {
    id: "droplet",
    label: "清脆水滴",
    description: "五声音阶上滑水泡音 · 清亮灵动",
  },
  {
    id: "marimba",
    label: "柔润木琴",
    description: "温润泛音敲击感 · 沉静悦耳",
  },
];

export const WHEEL_STYLES: { id: WheelStyle; label: string; description: string }[] = [
  { id: "clockwise", label: "顺时针", description: "像指针扫过一圈，图标依次旋出" },
  { id: "burst", label: "发散", description: "从圆心笔直向外，一圈接一圈炸开" },
];

export function clampBubbleStaggerMs(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_BUBBLE_STAGGER_MS;
  return Math.min(
    MAX_BUBBLE_STAGGER_MS,
    Math.max(MIN_BUBBLE_STAGGER_MS, Math.round(raw))
  );
}

export function isBubbleSoundPreset(value: unknown): value is BubbleSoundPreset {
  return value === "droplet" || value === "marimba";
}

export function sanitizeTrayBubbleSettings(
  raw?: Partial<TrayBubbleSettings> | null
): TrayBubbleSettings {
  const out: TrayBubbleSettings = {
    bubbleStaggerMs:
      typeof raw?.bubbleStaggerMs === "number"
        ? clampBubbleStaggerMs(raw.bubbleStaggerMs)
        : DEFAULT_BUBBLE_STAGGER_MS,
    bubbleSoundEnabled:
      typeof raw?.bubbleSoundEnabled === "boolean"
        ? raw.bubbleSoundEnabled
        : DEFAULT_TRAY_BUBBLE_SETTINGS.bubbleSoundEnabled,
    bubbleSoundPreset: isBubbleSoundPreset(raw?.bubbleSoundPreset)
      ? raw.bubbleSoundPreset
      : DEFAULT_TRAY_BUBBLE_SETTINGS.bubbleSoundPreset,
    wheelStyle: raw?.wheelStyle === "burst" ? "burst" : "clockwise",
  };
  if (Array.isArray(raw?.quickSites)) {
    out.quickSites = sanitizeQuickSites(raw.quickSites);
  }
  return out;
}

export function getSpeedPresetLabel(staggerMs: number): string {
  const clamped = clampBubbleStaggerMs(staggerMs);
  const match = TRAY_BUBBLE_SPEED_PRESETS.find((p) => p.staggerMs === clamped);
  return match ? match.label : "自定义";
}
