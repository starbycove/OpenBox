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

  const sideBow = ring === 0 ? 6 : 8;
  const bottomBow = ring === 0 ? 8 : 10;

  const sideTopY = ring === 0 ? cardTop + 34 : cardTop + 14;
  const sideBotY = ring === 0 ? cardBottom - 18 : cardBottom + 14;
  const botLeftX = ring === 0 ? cardLeft + 14 : cardLeft - 20;
  const botRightX = ring === 0 ? cardRight - 14 : cardRight + 20;

  const baseLeftX = cardLeft - centerOffset;
  const baseRightX = cardRight + centerOffset;
  const baseBottomY = cardBottom + centerOffset;

  let seq = 0;

  // 1. Left column (top -> bottom)
  for (let i = 0; i < counts.left; i++) {
    const t = counts.left <= 1 ? 0.5 : i / (counts.left - 1);
    const y = sampleSpan(sideTopY, sideBotY, counts.left, i);
    const bow = Math.sin(t * Math.PI) * sideBow;
    const organic = Math.cos((i + 1) * 1.65 + ring * 0.9) * 1.6;
    out.push({
      index: startIndex + seq,
      launchOrder: startIndex + seq,
      ring,
      side: "left",
      x: Math.round((baseLeftX - bow + organic) * 10) / 10,
      y: Math.round(y * 10) / 10,
      diameter,
      iconSize,
    });
    seq += 1;
  }

  // 2. Bottom hammock arc (left -> right)
  for (let i = 0; i < counts.bottom; i++) {
    const t = counts.bottom <= 1 ? 0.5 : i / (counts.bottom - 1);
    const x = sampleSpan(botLeftX, botRightX, counts.bottom, i);
    const bow = Math.sin(t * Math.PI) * bottomBow;
    const organic = Math.sin((i + 1) * 1.45 + ring * 0.8) * 1.4;
    out.push({
      index: startIndex + seq,
      launchOrder: startIndex + seq,
      ring,
      side: "bottom",
      x: Math.round(x * 10) / 10,
      y: Math.round((baseBottomY + bow + organic) * 10) / 10,
      diameter,
      iconSize,
    });
    seq += 1;
  }

  // 3. Right column (bottom -> top for continuous U-flow)
  for (let i = 0; i < counts.right; i++) {
    const t = counts.right <= 1 ? 0.5 : i / (counts.right - 1);
    const y = sampleSpan(sideBotY, sideTopY, counts.right, i);
    const bow = Math.sin(t * Math.PI) * sideBow;
    const organic = Math.cos((i + 2) * 1.65 + ring * 0.9) * 1.6;
    out.push({
      index: startIndex + seq,
      launchOrder: startIndex + seq,
      ring,
      side: "right",
      x: Math.round((baseRightX + bow - organic) * 10) / 10,
      y: Math.round(y * 10) / 10,
      diameter,
      iconSize,
    });
    seq += 1;
  }

  return out;
}

export function computeTrayBubbleLayout(
  count: number,
  cardHeight: number
): TrayBubbleLayoutResult {
  const safeCount = Math.max(0, Math.floor(count));
  const safeCardHeight = Math.max(240, Math.round(cardHeight));
  const diameter = getBubbleDiameter(safeCount);
  const iconSize = getBubbleIconSize(diameter);
  const radius = diameter / 2;
  const distribution = computeOrbitDistribution(safeCount);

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

  const anchors: BubbleAnchorPoint[] = [];
  if (safeCount > 0) {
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
