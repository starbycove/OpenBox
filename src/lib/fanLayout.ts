import { QUICK_SITE_GROUPS } from "./quickSites.ts";

export const TRAY_CARD_WIDTH = 340;
export const TRAY_STAGE_SIDE_PADDING = 180;
export const TRAY_STAGE_TOP_PADDING = 16;
export const TRAY_STAGE_WIDTH = TRAY_CARD_WIDTH + TRAY_STAGE_SIDE_PADDING * 2; // 700

/** Room under the fan for the hovered site's name. */
const STAGE_BOTTOM_PADDING = 28;
const HUB_GAP = 40;
/** How far the plate reaches above the hub. */
export const PLATE_TOP = 24;
const PLATE_MARGIN = 12;

const SPAN_DEG = 162;
const SPAN_RAD = (SPAN_DEG * Math.PI) / 180;
const FIRST_RADIUS = 92;
const RING_STEP = 56;
/** A shared arc needs a track underneath it for its group names. */
const SHARED_RING_STEP = 76;
const MAX_RADIUS = 304;
const LABEL_INSET = 44;

const SOLO = { diameter: 32, pitch: 37, gap: 0 };
const SHARED = { diameter: 27, pitch: 29.6, gap: 22 };

export interface FanRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FanSlot {
  /** Index of the site this slot belongs to. */
  index: number;
  groupId: string;
  /** Position among the visible layers, from the center. */
  ring: number;
  radius: number;
  /** Degrees; 90 points straight down, 180 to the left. */
  angle: number;
  diameter: number;
  /** Launch delay at normal speed. */
  delayMs: number;
  /** Position in the pop melody. */
  note: number;
}

export interface FanLabel {
  groupId: string;
  text: string;
  ring: number;
  /** Relative to the hub. */
  dx: number;
  dy: number;
}

export interface FanLayout {
  stageWidth: number;
  stageHeight: number;
  cardRect: FanRect;
  hub: { x: number; y: number };
  plateRadius: number;
  ringRadii: number[];
  slots: FanSlot[];
  labels: FanLabel[];
}

export function polar(radius: number, angleDeg: number): { x: number; y: number } {
  const rad = (angleDeg * Math.PI) / 180;
  return { x: radius * Math.cos(rad), y: radius * Math.sin(rad) };
}

/**
 * Lays the sites out as a downward half-circle fan below the tray card. Each layer is
 * an arc around the hub; groups on the same layer sit side by side with gaps between.
 */
export function computeFanLayout(
  sites: { group: string }[],
  cardHeight: number,
  maxStageHeight: number = Number.POSITIVE_INFINITY
): FanLayout {
  const cardRect: FanRect = {
    x: TRAY_STAGE_SIDE_PADDING,
    y: TRAY_STAGE_TOP_PADDING,
    width: TRAY_CARD_WIDTH,
    height: Math.max(240, Math.round(cardHeight)),
  };

  const groups = QUICK_SITE_GROUPS.map((g) => ({
    ...g,
    indices: sites.flatMap((s, i) => (s.group === g.id ? [i] : [])),
  })).filter((g) => g.indices.length > 0);
  const layerIds = [...new Set(groups.map((g) => g.layer))].sort((a, b) => a - b);
  const lastLayer = Math.max(...QUICK_SITE_GROUPS.map((g) => g.layer));

  let previous = 0;
  const rings = layerIds.map((layer, ring) => {
    const members = groups.filter((g) => g.layer === layer);
    const shared = layer === lastLayer;
    const spec = shared ? SHARED : SOLO;
    const count = members.reduce((n, g) => n + g.indices.length, 0);
    const length = (count - 1) * spec.pitch + (members.length - 1) * spec.gap;
    const step = shared ? SHARED_RING_STEP : RING_STEP;
    const radius = Math.max(ring === 0 ? FIRST_RADIUS : previous + step, length / SPAN_RAD);
    previous = radius;
    return { members, shared, spec, length, radius };
  });

  // Very long custom lists shrink as a whole so the fan never outgrows the window.
  const scale = Math.min(1, MAX_RADIUS / Math.max(previous, 1));

  const slots: FanSlot[] = [];
  const labels: FanLabel[] = [];
  rings.forEach(({ members, shared, spec, length, radius: rawRadius }, ring) => {
    const radius = rawRadius * scale;
    const toDeg = (arc: number) => ((arc / rawRadius) * 180) / Math.PI;
    let cursor = -length / 2; // arc position from the center; left to right
    members.forEach((group, g) => {
      const start = cursor;
      group.indices.forEach((index, i) => {
        const fromMiddle = Math.abs(i - (group.indices.length - 1) / 2);
        slots.push({
          index,
          groupId: group.id,
          ring,
          radius,
          angle: 90 - toDeg(cursor),
          diameter: spec.diameter * scale,
          delayMs: shared
            ? ring * 95 + Math.abs(g - (members.length - 1) / 2) * 70 + i * 20
            : ring * 95 + fromMiddle * 26,
          note: shared ? ring + 2 + g + (i % 3) : ring * 2 + i,
        });
        cursor += spec.pitch;
      });
      const middle = (start + cursor - spec.pitch) / 2;
      const at = shared
        ? polar(radius - LABEL_INSET * scale, 90 - toDeg(middle))
        : { x: -radius, y: 0 };
      labels.push({ groupId: group.id, text: group.label, ring, dx: at.x, dy: at.y });
      cursor += spec.gap;
    });
  });
  slots.sort((a, b) => a.index - b.index);

  const outer = rings.length > 0 ? previous * scale : FIRST_RADIUS;
  const plateRadius = outer + SOLO.diameter / 2 + PLATE_MARGIN;
  const wanted = cardRect.y + cardRect.height + HUB_GAP + plateRadius + STAGE_BOTTOM_PADDING;
  // On short screens the hub moves up over the card so the whole fan stays visible.
  const stageHeight = Math.ceil(Math.min(wanted, Math.max(maxStageHeight, plateRadius * 1.5)));

  return {
    stageWidth: TRAY_STAGE_WIDTH,
    stageHeight,
    cardRect,
    hub: { x: TRAY_STAGE_WIDTH / 2, y: stageHeight - STAGE_BOTTOM_PADDING - plateRadius },
    plateRadius,
    ringRadii: rings.map((r) => r.radius * scale),
    slots,
    labels,
  };
}

/** The area the pointer may cross without closing the fan: the card plus the plate. */
export function computeFanSafeZone(layout: FanLayout): FanRect {
  const { cardRect, hub, plateRadius } = layout;
  const pad = 16;
  const x = Math.max(0, Math.min(cardRect.x, hub.x - plateRadius) - pad);
  const right = Math.max(cardRect.x + cardRect.width, hub.x + plateRadius) + pad;
  const y = Math.max(0, cardRect.y - pad);
  return {
    x,
    y,
    width: Math.min(layout.stageWidth, right) - x,
    height: Math.min(layout.stageHeight, hub.y + plateRadius + pad) - y,
  };
}
