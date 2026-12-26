import { QUICK_SITE_GROUPS } from "./quickSites.ts";

export const TRAY_CARD_WIDTH = 340;
/** Room for the wheel. Keep in sync with TRAY_CARD_CENTER_X in src-tauri/src/lib.rs. */
export const TRAY_STAGE_LEFT_PADDING = 644;
const TRAY_STAGE_RIGHT_PADDING = 40;
export const TRAY_STAGE_TOP_PADDING = 16;
export const TRAY_STAGE_WIDTH =
  TRAY_STAGE_LEFT_PADDING + TRAY_CARD_WIDTH + TRAY_STAGE_RIGHT_PADDING; // 1024

/** Room under the card for its shadow and for the hovered site's name. */
const CARD_BOTTOM_PADDING = 40;
const CARD_GAP = 14;

/** The wheel is as tall as the card, within these limits. */
const MIN_PLATE_RADIUS = 240;
const MAX_PLATE_RADIUS = 310;

/** Sizes below are for this plate radius and scale with it. */
const DESIGN_RADIUS = 300;
const HUB_DIAMETER = 56;
const ICON_DIAMETER = 48;
const OUTER_ICON_DIAMETER = 42;
const RIM = 11;
const FIRST_RADIUS = 80;
const ICON_GAP = 8;
/** Arc kept free for a group's name on the shared ring; text does not scale, so in pixels. */
const LABEL_ARC_PX = 62;

/** Half the width of the longest group name. */
const LABEL_HALF_PX = 28;

/** Straight up. Angles are in degrees and run clockwise from the right. */
const TOP = 270;

export interface WheelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WheelSlot {
  /** Index of the site this slot belongs to. */
  index: number;
  groupId: string;
  /** Position among the visible layers, from the center. */
  ring: number;
  radius: number;
  angle: number;
  diameter: number;
  /** Launch delay before the speed setting is applied. */
  delayMs: number;
  /** Position in the pop melody. */
  note: number;
}

export interface WheelLabel {
  groupId: string;
  text: string;
  ring: number;
  /** Relative to the hub. */
  dx: number;
  dy: number;
}

export interface WheelLayout {
  stageWidth: number;
  stageHeight: number;
  cardRect: WheelRect;
  hub: { x: number; y: number };
  hubDiameter: number;
  plateRadius: number;
  ringRadii: number[];
  slots: WheelSlot[];
  labels: WheelLabel[];
}

export function polar(radius: number, angleDeg: number): { x: number; y: number } {
  const rad = (angleDeg * Math.PI) / 180;
  return { x: radius * Math.cos(rad), y: radius * Math.sin(rad) };
}

interface Ring {
  groups: { id: string; label: string; indices: number[] }[];
  /** The outermost layer, whose groups sit side by side on one ring. */
  shared: boolean;
  count: number;
}

/** Ring radii at the design size for icons shrunk by `fit`, or null when they don't fit. */
function fitRadii(rings: Ring[], fit: number, labelArc: number): number[] | null {
  const limit = DESIGN_RADIUS - RIM - (OUTER_ICON_DIAMETER * fit) / 2;
  const radii: number[] = [];
  for (let i = 0; i < rings.length; i++) {
    const { shared, count, groups } = rings[i];
    const pitch = (shared ? OUTER_ICON_DIAMETER : ICON_DIAMETER) * fit + ICON_GAP * fit;
    const arc = shared ? count * pitch + groups.length * labelArc : (count + 1) * pitch;
    const needed = arc / (2 * Math.PI);
    const even =
      rings.length === 1
        ? FIRST_RADIUS * 1.6
        : FIRST_RADIUS + ((limit - FIRST_RADIUS) * i) / (rings.length - 1);
    const clearOfPrevious = i === 0 ? 0 : radii[i - 1] + (ICON_DIAMETER + 6) * fit;
    const radius = Math.max(shared ? limit : even, needed, clearOfPrevious);
    if (radius > limit + 0.01) return null;
    radii.push(radius);
  }
  return radii;
}

/**
 * Lays the sites out as a wheel to the left of the tray card, as tall as the card. Each
 * layer is a ring around the hub. A group's name sits on its ring, followed clockwise by
 * its sites; the first group of every ring starts at the top.
 */
export function computeWheelLayout(sites: { group: string }[], cardHeight: number): WheelLayout {
  const cardRect: WheelRect = {
    x: TRAY_STAGE_LEFT_PADDING,
    y: TRAY_STAGE_TOP_PADDING,
    width: TRAY_CARD_WIDTH,
    height: Math.max(240, Math.round(cardHeight)),
  };
  const plateRadius = Math.min(MAX_PLATE_RADIUS, Math.max(MIN_PLATE_RADIUS, cardRect.height / 2));
  const scale = plateRadius / DESIGN_RADIUS;

  const lastLayer = Math.max(...QUICK_SITE_GROUPS.map((g) => g.layer));
  const rings: Ring[] = [];
  for (let layer = 0; layer <= lastLayer; layer++) {
    const groups = QUICK_SITE_GROUPS.filter((g) => g.layer === layer)
      .map((g) => ({
        id: g.id,
        label: g.label,
        indices: sites.flatMap((s, i) => (s.group === g.id ? [i] : [])),
      }))
      .filter((g) => g.indices.length > 0);
    if (groups.length === 0) continue;
    rings.push({
      groups,
      shared: layer === lastLayer,
      count: groups.reduce((n, g) => n + g.indices.length, 0),
    });
  }

  // Long custom lists get smaller icons until every ring fits.
  const labelArc = LABEL_ARC_PX / scale;
  let fit = 1;
  let radii = fitRadii(rings, fit, labelArc);
  while (!radii && fit > 0.3) {
    fit -= 0.04;
    radii = fitRadii(rings, fit, labelArc);
  }
  const ringRadii = (radii ?? rings.map(() => FIRST_RADIUS)).map((r) => r * scale);

  const slots: WheelSlot[] = [];
  const labels: WheelLabel[] = [];
  rings.forEach(({ groups, shared, count }, ring) => {
    const radius = ringRadii[ring];
    const diameter = (shared ? OUTER_ICON_DIAMETER : ICON_DIAMETER) * fit * scale;
    // Names take a fixed arc on the shared ring, and one icon's place on the others.
    const labelStep = shared
      ? Math.min(180 / groups.length, (LABEL_ARC_PX / (radius * 2 * Math.PI)) * 360)
      : 360 / (count + 1);
    const spare = shared ? 360 - groups.length * labelStep : 360 - labelStep;
    const step = spare / count;
    let angle = TOP;
    groups.forEach((group, g) => {
      const at = polar(radius, angle);
      // Names near the sides lie across the rim, so keep them inside the plate.
      const maxX = Math.sqrt(Math.max(0, (plateRadius - 3) ** 2 - at.y ** 2)) - LABEL_HALF_PX;
      labels.push({
        groupId: group.id,
        text: group.label,
        ring,
        dx: Math.max(-maxX, Math.min(maxX, at.x)),
        dy: at.y,
      });
      angle += (labelStep + step) / 2;
      group.indices.forEach((index, i) => {
        slots.push({
          index,
          groupId: group.id,
          ring,
          radius,
          angle,
          diameter,
          delayMs: ring * 90 + (shared ? g * 42 + i * 14 : i * 24),
          note: shared ? ring + 2 + g + (i % 3) : ring * 2 + i,
        });
        angle += step;
      });
      angle += (labelStep - step) / 2;
    });
  });
  slots.sort((a, b) => a.index - b.index);

  const hubY = Math.max(
    TRAY_STAGE_TOP_PADDING + plateRadius,
    cardRect.y + cardRect.height / 2
  );
  return {
    stageWidth: TRAY_STAGE_WIDTH,
    stageHeight: Math.ceil(
      Math.max(cardRect.y + cardRect.height, hubY + plateRadius) + CARD_BOTTOM_PADDING
    ),
    cardRect,
    hub: { x: cardRect.x - CARD_GAP - plateRadius, y: hubY },
    hubDiameter: HUB_DIAMETER * scale,
    plateRadius,
    ringRadii,
    slots,
    labels,
  };
}

/** The area the pointer may cross without closing the wheel: the card plus the plate. */
export function computeWheelSafeZone(layout: WheelLayout): WheelRect {
  const { cardRect, hub, plateRadius } = layout;
  const pad = 16;
  const x = Math.max(0, hub.x - plateRadius - pad);
  const right = cardRect.x + cardRect.width + pad;
  const y = Math.max(0, Math.min(cardRect.y, hub.y - plateRadius) - pad);
  const bottom = Math.max(cardRect.y + cardRect.height, hub.y + plateRadius) + pad;
  return {
    x,
    y,
    width: Math.min(layout.stageWidth, right) - x,
    height: Math.min(layout.stageHeight, bottom) - y,
  };
}
