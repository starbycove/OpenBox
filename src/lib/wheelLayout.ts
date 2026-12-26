import { QUICK_SITE_GROUPS } from "./quickSites.ts";
import { DEFAULT_WHEEL_ICON_SIZE, clampWheelIconSize } from "./trayBubbleConfig.ts";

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
const RIM = 6;
const FIRST_RADIUS = 80;
const ICON_GAP = 8;
/** Icons may move this close together on the outer ring before they have to shrink. */
const MIN_ICON_GAP = 4;
/** Extra room between two groups on the outer ring, on top of the icon gap. */
const MIN_GROUP_GAP = 10;
const MAX_GROUP_GAP = 100;

/** Group names curve along the rings. Text does not scale, so these are in pixels. */
export const LABEL_FONT_PX = 11;
const LABEL_GAP_PX = 7;
/** Room under the outer ring's icons for the names of its groups. */
const LABEL_BAND_PX = 17;

/**
 * Straight up, where every ring starts. Angles are in degrees and grow clockwise from the
 * right, so rings run counterclockwise from TOP down to TOP - 360.
 */
export const TOP = 270;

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
  /** Position in the pop melody. */
  note: number;
}

export interface WheelLabel {
  groupId: string;
  text: string;
  ring: number;
  /** Middle of the text, which curves around the hub at this radius. */
  radius: number;
  angle: number;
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

export function labelWidthPx(text: string): number {
  return [...text].reduce((w, c) => w + LABEL_FONT_PX * (c.charCodeAt(0) > 255 ? 1 : 0.62), 0);
}

const toDeg = (arc: number, radius: number) => (arc / radius) * (180 / Math.PI);

interface Group {
  id: string;
  label: string;
  indices: number[];
}

interface Ring {
  radius: number;
  slots: { index: number; groupId: string; group: number; angle: number }[];
  labels: { group: Group; radius: number; angle: number }[];
}

/** The outermost ring: groups side by side, each with its name curving underneath. */
function layoutOuterRing(groups: Group[], icon: number, scale: number): Ring | null {
  const radius = DESIGN_RADIUS - RIM - icon / 2;
  const labelRadius = radius - icon / 2 - LABEL_BAND_PX / scale / 2;
  const circumference = 2 * Math.PI * radius;
  const count = groups.reduce((n, g) => n + g.indices.length, 0);
  const iconGap = Math.min(
    ICON_GAP,
    (circumference - count * icon - groups.length * MIN_GROUP_GAP) / count
  );
  if (iconGap < MIN_ICON_GAP) return null;

  const pitch = icon + iconGap;
  const arcs = groups.map((g) =>
    Math.max(
      g.indices.length * pitch - iconGap,
      (labelWidthPx(g.label) / scale) * (radius / labelRadius)
    )
  );
  const spare = circumference - arcs.reduce((a, b) => a + b, 0);
  const groupGap = Math.min(MAX_GROUP_GAP, spare / groups.length);
  if (groupGap < iconGap) return null;

  const ring: Ring = { radius, slots: [], labels: [] };
  // The very first icon sits exactly at the top.
  let cursor = -(arcs[0] - (groups[0].indices.length - 1) * pitch) / 2;
  groups.forEach((group, g) => {
    const middle = cursor + arcs[g] / 2;
    ring.labels.push({ group, radius: labelRadius, angle: TOP - toDeg(middle, radius) });
    group.indices.forEach((index, i) => {
      const at = middle + (i - (group.indices.length - 1) / 2) * pitch;
      ring.slots.push({ index, groupId: group.id, group: g, angle: TOP - toDeg(at, radius) });
    });
    cursor += arcs[g] + groupGap;
  });
  return ring;
}

/** An inner ring: one group packed together from the top, its name just before it. */
function layoutInnerRing(group: Group, icon: number, scale: number, minRadius: number): Ring {
  const pitch = icon + ICON_GAP;
  const label = (labelWidthPx(group.label) + LABEL_GAP_PX * 2) / scale;
  const radius = Math.max(minRadius, (group.indices.length * pitch + label) / (2 * Math.PI));
  return {
    radius,
    slots: group.indices.map((index, i) => ({
      index,
      groupId: group.id,
      group: 0,
      angle: TOP - toDeg(i * pitch, radius),
    })),
    labels: [{ group, radius, angle: TOP + toDeg((icon + label) / 2, radius) }],
  };
}

/** All rings at the design size, or null when icons this large don't fit. */
function layoutRings(inner: Group[], outer: Group[], icon: number, scale: number): Ring[] | null {
  const outerRing = outer.length > 0 ? layoutOuterRing(outer, icon, scale) : null;
  if (outer.length > 0 && !outerRing) return null;
  const limit = outerRing
    ? outerRing.radius - icon - LABEL_BAND_PX / scale
    : DESIGN_RADIUS - RIM - icon / 2;
  const first = Math.max(FIRST_RADIUS, HUB_DIAMETER / 2 + ICON_GAP / 2 + icon / 2);
  const rings: Ring[] = [];
  inner.forEach((group, i) => {
    const even =
      inner.length === 1 ? first * 1.6 : first + ((limit - first) * i) / (inner.length - 1);
    const clearOfPrevious = i === 0 ? 0 : rings[i - 1].radius + icon + 4;
    rings.push(layoutInnerRing(group, icon, scale, Math.max(even, clearOfPrevious)));
  });
  if (rings.some((r) => r.radius > limit + 0.01)) return null;
  return outerRing ? [...rings, outerRing] : rings;
}

/**
 * Lays the sites out as a wheel to the left of the tray card, as tall as the card. Each
 * layer is a ring around the hub that starts at the top and runs counterclockwise with its
 * icons packed together. The last layer holds several groups. Icons are `iconSize` wide on
 * a 600px tall wheel, or smaller when a long list needs the room.
 */
export function computeWheelLayout(
  sites: { group: string }[],
  cardHeight: number,
  iconSize: number = DEFAULT_WHEEL_ICON_SIZE
): WheelLayout {
  const cardRect: WheelRect = {
    x: TRAY_STAGE_LEFT_PADDING,
    y: TRAY_STAGE_TOP_PADDING,
    width: TRAY_CARD_WIDTH,
    height: Math.max(240, Math.round(cardHeight)),
  };
  const plateRadius = Math.min(MAX_PLATE_RADIUS, Math.max(MIN_PLATE_RADIUS, cardRect.height / 2));
  const scale = plateRadius / DESIGN_RADIUS;

  const lastLayer = Math.max(...QUICK_SITE_GROUPS.map((g) => g.layer));
  const inner: Group[] = [];
  const outer: Group[] = [];
  for (const { id, label, layer } of QUICK_SITE_GROUPS) {
    const indices = sites.flatMap((s, i) => (s.group === id ? [i] : []));
    if (indices.length > 0) (layer === lastLayer ? outer : inner).push({ id, label, indices });
  }

  let icon = clampWheelIconSize(iconSize);
  let rings = layoutRings(inner, outer, icon, scale);
  while (!rings && icon > 8) {
    icon -= 1;
    rings = layoutRings(inner, outer, icon, scale);
  }

  const slots: WheelSlot[] = [];
  const labels: WheelLabel[] = [];
  (rings ?? []).forEach((r, ring) => {
    const shared = outer.length > 0 && ring === inner.length;
    r.slots.forEach(({ index, groupId, group, angle }, i) =>
      slots.push({
        index,
        groupId,
        ring,
        radius: r.radius * scale,
        angle,
        diameter: icon * scale,
        note: shared ? ring + 2 + group + (i % 3) : ring * 2 + i,
      })
    );
    r.labels.forEach(({ group, radius, angle }) =>
      labels.push({ groupId: group.id, text: group.label, ring, radius: radius * scale, angle })
    );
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
    ringRadii: (rings ?? []).map((r) => r.radius * scale),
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
