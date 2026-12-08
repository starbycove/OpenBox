export const TRAY_CARD_WIDTH = 340;
export const TRAY_STAGE_SIDE_PADDING = 132;
export const TRAY_STAGE_TOP_PADDING = 16;
export const TRAY_STAGE_BOTTOM_PADDING = 144;
export const TRAY_STAGE_WIDTH = TRAY_CARD_WIDTH + TRAY_STAGE_SIDE_PADDING * 2; // 604

export type OrbitRingMode = "single" | "double";
export type OrbitSide = "left" | "bottom" | "right";

export interface OrbitRingCounts {
  left: number;
  bottom: number;
  right: number;
}

export interface OrbitDistribution {
  ringMode: OrbitRingMode;
  inner: OrbitRingCounts;
  outer: OrbitRingCounts | null;
}

export interface BubbleAnchorPoint {
  index: number;
  launchOrder: number;
  ring: 0 | 1;
  side: OrbitSide;
  x: number;
  y: number;
  diameter: number;
  iconSize: number;
}

export interface TrayRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TrayBubbleLayoutResult {
  count: number;
  diameter: number;
  iconSize: number;
  ringMode: OrbitRingMode;
  distribution: OrbitDistribution;
  stageWidth: number;
  stageHeight: number;
  cardRect: TrayRect;
  anchors: BubbleAnchorPoint[];
}

export function getBubbleDiameter(count: number): number {
  if (count <= 12) return 44;
  if (count <= 18) return 38;
  if (count <= 24) return 34;
  return 32;
}

export function getBubbleIconSize(diameter: number): number {
  if (diameter >= 44) return 20;
  if (diameter >= 38) return 18;
  if (diameter >= 34) return 16;
  return 15;
}

const SINGLE_RING_13_TO_18: Record<number, OrbitRingCounts> = {
  13: { left: 3, bottom: 7, right: 3 },
  14: { left: 4, bottom: 6, right: 4 },
  15: { left: 4, bottom: 7, right: 4 },
  16: { left: 4, bottom: 8, right: 4 },
  17: { left: 5, bottom: 7, right: 5 },
  18: { left: 5, bottom: 8, right: 5 },
};

export function computeOrbitDistribution(count: number): OrbitDistribution {
  const safeCount = Math.max(0, Math.floor(count));
  if (safeCount <= 12) {
    const side = Math.floor(safeCount / 4);
    const bottom = safeCount - side * 2;
    return {
      ringMode: "single",
      inner: { left: side, bottom, right: side },
      outer: null,
    };
  }

  if (safeCount <= 18) {
    return {
      ringMode: "single",
      inner: SINGLE_RING_13_TO_18[safeCount],
      outer: null,
    };
  }

  const inner: OrbitRingCounts = { left: 4, bottom: 6, right: 4 }; // 14 high-frequency slots
  const outerCount = safeCount - 14;
  let outerBottom = Math.max(1, Math.round(outerCount * 0.42));
  if ((outerCount - outerBottom) % 2 !== 0) {
    if (outerBottom + 1 <= outerCount) {
      outerBottom += 1;
    } else {
      outerBottom = Math.max(0, outerBottom - 1);
    }
  }
  const outerSide = Math.max(0, (outerCount - outerBottom) / 2);

  return {
    ringMode: "double",
    inner,
    outer: { left: outerSide, bottom: outerBottom, right: outerSide },
  };
}

function sampleSpan(start: number, end: number, count: number, index: number): number {
  if (count <= 1) return (start + end) / 2;
  return start + ((end - start) * index) / (count - 1);
}

function buildRingAnchors(params: {
  counts: OrbitRingCounts;
  ring: 0 | 1;
  cardRect: TrayRect;
  centerOffset: number;
  diameter: number;
  iconSize: number;
  startIndex: number;
}): BubbleAnchorPoint[] {
  const { counts, ring, cardRect, centerOffset, diameter, iconSize, startIndex } = params;
  const out: BubbleAnchorPoint[] = [];
  const cardLeft = cardRect.x;
  const cardRight = cardRect.x + cardRect.width;
  const cardTop = cardRect.y;
  const cardBottom = cardRect.y + cardRect.height;

  const sideTopY = ring === 0 ? cardTop + 34 : cardTop + 14;
  const sideBotY = ring === 0 ? cardBottom - 18 : cardBottom + 14;
  const botLeftX = ring === 0 ? cardLeft + 14 : cardLeft - 20;
  const botRightX = ring === 0 ? cardRight - 14 : cardRight + 20;

  // Straight U: every bubble on a side shares the same x (columns) or y (row),
  // and bubbles are evenly spaced along each side.
  const round = (v: number) => Math.round(v * 10) / 10;
  const leftX = round(cardLeft - centerOffset);
  const rightX = round(cardRight + centerOffset);
  const bottomY = round(cardBottom + centerOffset);

  let seq = 0;
  const push = (side: OrbitSide, x: number, y: number) => {
    out.push({
      index: startIndex + seq,
      launchOrder: startIndex + seq,
      ring,
      side,
      x,
      y,
      diameter,
      iconSize,
    });
    seq += 1;
  };

  // 1. Left column (top -> bottom)
  for (let i = 0; i < counts.left; i++) {
    push("left", leftX, round(sampleSpan(sideTopY, sideBotY, counts.left, i)));
  }

  // 2. Bottom row (left -> right)
  for (let i = 0; i < counts.bottom; i++) {
    push("bottom", round(sampleSpan(botLeftX, botRightX, counts.bottom, i)), bottomY);
  }

  // 3. Right column (bottom -> top, so the U flows continuously)
  for (let i = 0; i < counts.right; i++) {
    push("right", rightX, round(sampleSpan(sideBotY, sideTopY, counts.right, i)));
  }

  return out;
}

const PACKED_GAP_PX = 8;

/**
 * Packs bubbles shoulder to shoulder along one continuous U chain that starts at
 * the card's top-left corner: down the left side, along the bottom row left to
 * right, then up the right side. Bubbles fill the chain in order, so there are
 * no empty slots between them. Returns null when they don't fit on one chain.
 */
function buildPackedUAnchors(params: {
  count: number;
  cardRect: TrayRect;
  centerOffset: number;
  diameter: number;
  iconSize: number;
  /** Distance from the card's top edge where the chain's first bubble starts. */
  chainTopOffset?: number;
}): { anchors: BubbleAnchorPoint[]; counts: OrbitRingCounts } | null {
  const { count, cardRect, centerOffset, diameter, iconSize } = params;
  const chainTopOffset = Math.max(0, params.chainTopOffset ?? 0);
  const counts: OrbitRingCounts = { left: 0, bottom: 0, right: 0 };
  if (count <= 0) return { anchors: [], counts };

  const round = (v: number) => Math.round(v * 10) / 10;
  const radius = diameter / 2;
  const pitch = diameter + PACKED_GAP_PX;
  const leftX = cardRect.x - centerOffset;
  const rightX = cardRect.x + cardRect.width + centerOffset;
  const bottomY = cardRect.y + cardRect.height + centerOffset;
  // First bubble's top lines up with the card's top (or with chainTopOffset below it).
  const topY = Math.min(cardRect.y + chainTopOffset + radius, bottomY - pitch);

  // Side columns: evenly spaced from the top down to just above the corner.
  const sideIntervals = Math.max(1, Math.floor((bottomY - topY) / pitch));
  const sideStep = (bottomY - topY) / sideIntervals;
  // Bottom row: corner to corner, both corners included.
  const bottomIntervals = Math.max(1, Math.floor((rightX - leftX) / pitch));
  const bottomStep = (rightX - leftX) / bottomIntervals;

  const slots: { side: OrbitSide; x: number; y: number }[] = [];
  for (let i = 0; i < sideIntervals; i++) slots.push({ side: "left", x: leftX, y: topY + i * sideStep });
  for (let i = 0; i <= bottomIntervals; i++) slots.push({ side: "bottom", x: leftX + i * bottomStep, y: bottomY });
  for (let i = sideIntervals - 1; i >= 0; i--) slots.push({ side: "right", x: rightX, y: topY + i * sideStep });

  if (count > slots.length) return null;

  const anchors: BubbleAnchorPoint[] = slots.slice(0, count).map((slot, seq) => {
    counts[slot.side] += 1;
    return {
      index: seq,
      launchOrder: seq,
      ring: 0,
      side: slot.side,
      x: round(slot.x),
      y: round(slot.y),
      diameter,
      iconSize,
    };
  });
  return { anchors, counts };
}

export function computeTrayBubbleLayout(
  count: number,
  cardHeight: number,
  chainTopOffset: number = 0
): TrayBubbleLayoutResult {
  const safeCount = Math.max(0, Math.floor(count));
  const safeCardHeight = Math.max(240, Math.round(cardHeight));
  const diameter = getBubbleDiameter(safeCount);
  const iconSize = getBubbleIconSize(diameter);
  const radius = diameter / 2;
  let distribution = computeOrbitDistribution(safeCount);

  const stageWidth = TRAY_STAGE_WIDTH;
  const stageHeight = TRAY_STAGE_TOP_PADDING + safeCardHeight + TRAY_STAGE_BOTTOM_PADDING;
  const cardRect: TrayRect = {
    x: TRAY_STAGE_SIDE_PADDING,
    y: TRAY_STAGE_TOP_PADDING,
    width: TRAY_CARD_WIDTH,
    height: safeCardHeight,
  };

  const innerEdgeGap = distribution.ringMode === "single" ? 16 : 14;
  const innerCenterOffset = innerEdgeGap + radius;
  const outerCenterOffset = innerCenterOffset + diameter + 8;

  const packedParams = { count: safeCount, cardRect, centerOffset: 16 + radius, diameter, iconSize };
  // Start the chain at chainTopOffset (e.g. level with the accounts section); if the
  // bubbles don't fit from there, fall back to starting at the card's top edge.
  const packed =
    (chainTopOffset > 0 ? buildPackedUAnchors({ ...packedParams, chainTopOffset }) : null) ??
    buildPackedUAnchors(packedParams);
  if (packed) {
    distribution = { ringMode: "single", inner: packed.counts, outer: null };
  }

  const anchors: BubbleAnchorPoint[] = packed ? packed.anchors : [];
  if (!packed && safeCount > 0) {
    anchors.push(
      ...buildRingAnchors({
        counts: distribution.inner,
        ring: 0,
        cardRect,
        centerOffset: innerCenterOffset,
        diameter,
        iconSize,
        startIndex: 0,
      })
    );

    if (distribution.outer) {
      anchors.push(
        ...buildRingAnchors({
          counts: distribution.outer,
          ring: 1,
          cardRect,
          centerOffset: outerCenterOffset,
          diameter,
          iconSize,
          startIndex: anchors.length,
        })
      );
    }
  }

  // Clamp strictly inside stage bounds leaving bottom tooltip breathing room
  const minX = 8 + radius;
  const maxX = stageWidth - 8 - radius;
  const minY = 8 + radius;
  const maxY = stageHeight - 28 - radius;

  for (const pt of anchors) {
    pt.x = Math.min(maxX, Math.max(minX, pt.x));
    pt.y = Math.min(maxY, Math.max(minY, pt.y));
  }

  return {
    count: safeCount,
    diameter,
    iconSize,
    ringMode: distribution.ringMode,
    distribution,
    stageWidth,
    stageHeight,
    cardRect,
    anchors,
  };
}

export function computeSafeZoneRect(layout: TrayBubbleLayoutResult): TrayRect {
  const { cardRect, anchors, stageWidth, stageHeight } = layout;
  let minX = cardRect.x;
  let minY = cardRect.y;
  let maxX = cardRect.x + cardRect.width;
  let maxY = cardRect.y + cardRect.height;

  for (const pt of anchors) {
    const r = pt.diameter / 2;
    minX = Math.min(minX, pt.x - r);
    minY = Math.min(minY, pt.y - r);
    maxX = Math.max(maxX, pt.x + r);
    maxY = Math.max(maxY, pt.y + r);
  }

  const bridgePad = 24;
  const clampedMinX = Math.max(0, minX - bridgePad);
  const clampedMinY = Math.max(0, minY - bridgePad);
  const clampedMaxX = Math.min(stageWidth, maxX + bridgePad);
  const clampedMaxY = Math.min(stageHeight, maxY + bridgePad);

  return {
    x: clampedMinX,
    y: clampedMinY,
    width: Math.max(0, clampedMaxX - clampedMinX),
    height: Math.max(0, clampedMaxY - clampedMinY),
  };
}
