import { TOP, polar, type WheelLayout, type WheelSlot } from "./wheelLayout.ts";
import { DEFAULT_BUBBLE_STAGGER_MS, clampBubbleStaggerMs } from "./trayBubbleConfig.ts";
import type { WheelStyle } from "../types.ts";

const HOVER_SCALE = 1.36;
/** A hot icon moves outward by this many diameters, clear of the group name under it. */
const HOVER_LIFT = 0.12;
/** How far from an icon the pointer still selects it, in icon diameters. */
const HOVER_REACH = 0.66;
/** The most icons turn on their way out; those near the top set off from the top itself. */
const SWIRL_DEG: Record<WheelStyle, number> = { counterclockwise: 110, burst: 0 };
/** Counterclockwise: time for the sweep to go around once, and the lag of each ring behind it. */
const SWEEP_MS = 520;
const SWEEP_RING_LAG_MS = 20;
/** Burst: time between rings. */
const BURST_RING_MS = 105;
/** Icons start this long after the hub sets off, so they burst from it, not from the row. */
const LAUNCH_LEAD_MS = 60;
/** Delays are tuned for this multiplier at the default speed. */
const BASE_DELAY_SCALE = 0.65;

interface Spring {
  value: number;
  velocity: number;
}

function stepSpring(s: Spring, target: number, stiffness: number, damping: number, dt: number) {
  // Sub-steps keep stiff springs stable when a frame is late.
  const h = dt / 3;
  for (let i = 0; i < 3; i++) {
    s.velocity += ((target - s.value) * stiffness - s.velocity * damping) * h;
    s.value += s.velocity * h;
  }
}

const atRest = (s: Spring, target: number) =>
  Math.abs(s.velocity) < 0.01 && Math.abs(target - s.value) < 0.002;

export interface WheelBody {
  slot: WheelSlot;
  /** How far out along the radius, and how far turned into place. */
  reach: Spring;
  spread: Spring;
  launched: boolean;
  magnify: number;
  pushX: number;
  pushY: number;
  x: number;
  y: number;
  scale: number;
}

/** Multiplies launch delays; follows the speed slider. */
export function wheelDelayScale(staggerMs: number): number {
  return (BASE_DELAY_SCALE * clampBubbleStaggerMs(staggerMs)) / DEFAULT_BUBBLE_STAGGER_MS;
}

/** How far counterclockwise from the top a place on the wheel is; names may sit just before it. */
const turnFromTop = (angle: number) => Math.max(0, TOP - angle);

/** When something at this place on the wheel appears, before the speed setting is applied. */
export function wheelDelayMs(at: { ring: number; angle: number }, style: WheelStyle): number {
  if (style === "burst") return at.ring * BURST_RING_MS;
  return (turnFromTop(at.angle) / 360) * SWEEP_MS + at.ring * SWEEP_RING_LAG_MS;
}

/** Time until the last icon has been launched. */
export function wheelLaunchDurationMs(
  slots: WheelSlot[],
  staggerMs: number,
  style: WheelStyle
): number {
  const last = slots.reduce((max, s) => Math.max(max, wheelDelayMs(s, style)), 0);
  return Math.round(LAUNCH_LEAD_MS + last * wheelDelayScale(staggerMs));
}

/** Spring simulation of the wheel; the component only copies its state to the DOM. */
export class WheelMotion {
  bodies: WheelBody[] = [];
  hub = { x: 0, y: 0 };
  /** 0 = hub at the avatar in the account row, 1 = at the wheel's center. */
  travel: Spring = { value: 0, velocity: 0 };
  plate: Spring = { value: 0, velocity: 0 };
  hotIndex: number | null = null;
  open = false;

  private layout: WheelLayout | null = null;
  private origin = { x: 0, y: 0 };
  private staggerMs = DEFAULT_BUBBLE_STAGGER_MS;
  private style: WheelStyle = "counterclockwise";
  private reduced = false;
  private elapsedMs = 0;
  private pointer: { x: number; y: number } | null = null;
  private focusIndex: number | null = null;
  private onLaunch?: (slot: WheelSlot) => void;

  constructor(onLaunch?: (slot: WheelSlot) => void) {
    this.onLaunch = onLaunch;
  }

  /** Bursts open from the avatar at `origin`. */
  launch(
    layout: WheelLayout,
    origin: { x: number; y: number },
    staggerMs: number,
    style: WheelStyle,
    reducedMotion: boolean
  ): void {
    this.layout = layout;
    this.origin = origin;
    this.staggerMs = staggerMs;
    this.style = style;
    this.reduced = reducedMotion;
    this.elapsedMs = 0;
    this.open = true;
    this.hotIndex = null;
    const start = reducedMotion ? 1 : 0;
    this.travel = { value: start, velocity: 0 };
    this.plate = { value: start, velocity: 0 };
    this.bodies = layout.slots.map((slot) => ({
      slot,
      reach: { value: start, velocity: 0 },
      spread: { value: start, velocity: 0 },
      launched: reducedMotion,
      magnify: 1,
      pushX: 0,
      pushY: 0,
      x: 0,
      y: 0,
      scale: 0,
    }));
    this.place();
  }

  /** Adopts a changed layout (e.g. the card grew) without replaying the burst. */
  relayout(layout: WheelLayout): void {
    this.layout = layout;
    if (layout.slots.length !== this.bodies.length) {
      this.launch(layout, this.origin, this.staggerMs, this.style, true);
      return;
    }
    this.bodies.forEach((b, i) => {
      b.slot = layout.slots[i];
    });
    this.place();
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.elapsedMs = 0;
    this.pointer = null;
    this.focusIndex = null;
    this.hotIndex = null;
  }

  reset(): void {
    this.open = false;
    this.bodies = [];
    this.hotIndex = null;
    this.pointer = null;
    this.focusIndex = null;
  }

  setPointer(point: { x: number; y: number } | null): void {
    this.pointer = point;
    this.pickHot();
  }

  setFocus(index: number | null): void {
    this.focusIndex = index;
    this.pickHot();
  }

  /** Advances the simulation; returns false once everything is at rest. */
  step(rawDtSec: number): boolean {
    if (!this.layout || this.bodies.length === 0) return false;
    const dt = Math.min(0.033, Math.max(0.001, rawDtSec));
    this.elapsedMs += Math.min(0.1, Math.max(0.001, rawDtSec)) * 1000;
    if (this.reduced) return this.stepReduced(dt);

    const target = this.open ? 1 : 0;
    const maxRing = this.layout.ringRadii.length - 1;
    const delayScale = wheelDelayScale(this.staggerMs);
    let moving = false;

    for (const b of this.bodies) {
      let goal = target;
      if (this.open) {
        if (!b.launched) {
          if (this.elapsedMs < LAUNCH_LEAD_MS + wheelDelayMs(b.slot, this.style) * delayScale) {
            moving = true;
            continue;
          }
          b.launched = true;
          this.onLaunch?.(b.slot);
        }
      } else if (this.elapsedMs < (maxRing - b.slot.ring) * 30) {
        // Outer layers fold in first.
        goal = b.launched ? 1 : 0;
        moving = true;
      }
      const [k, c] = this.open ? [330, 25] : [520, 42];
      stepSpring(b.reach, goal, k, c, dt);
      // The turn lags behind the reach, which bends each path into a swirl.
      stepSpring(b.spread, goal, k * 0.55, c * 0.85, dt);
      if (!atRest(b.reach, target) || !atRest(b.spread, target)) moving = true;
    }

    const homeReady = this.open || this.elapsedMs > (maxRing + 1) * 30 + 60;
    const homeGoal = homeReady ? target : 1;
    stepSpring(this.travel, homeGoal, 420, 32, dt);
    stepSpring(this.plate, homeGoal, 380, 31, dt);
    if (!atRest(this.travel, target) || !atRest(this.plate, target)) moving = true;

    if (this.stepHover(dt)) moving = true;
    this.place();
    return moving;
  }

  /** True once a closed wheel has fully folded away. */
  get gone(): boolean {
    return !this.open && this.travel.value < 0.02 && this.bodies.every((b) => b.reach.value < 0.02);
  }

  private stepReduced(dt: number): boolean {
    const target = this.open ? 1 : 0;
    this.travel.value = target;
    this.plate.value = target;
    for (const b of this.bodies) {
      b.launched = true;
      b.reach.value = target;
      b.spread.value = 1;
    }
    const moving = this.stepHover(dt);
    this.place();
    return moving;
  }

  private restPoint(b: WheelBody): { x: number; y: number } {
    const p = polar(b.slot.radius, b.slot.angle);
    const hub = this.layout?.hub ?? this.hub;
    return { x: hub.x + p.x, y: hub.y + p.y };
  }

  private pickHot(): void {
    if (!this.open) {
      this.hotIndex = null;
      return;
    }
    let best = Number.POSITIVE_INFINITY;
    let hot: number | null = null;
    if (this.pointer) {
      for (const b of this.bodies) {
        if (!b.launched || b.reach.value < 0.8) continue;
        const rest = this.restPoint(b);
        const d = Math.hypot(this.pointer.x - rest.x, this.pointer.y - rest.y);
        if (d < best && d < b.slot.diameter * HOVER_REACH) {
          best = d;
          hot = b.slot.index;
        }
      }
    }
    this.hotIndex = hot ?? this.focusIndex;
  }

  /** Dock-style magnification: the hot icon grows and its neighbours make room. */
  private stepHover(dt: number): boolean {
    this.pickHot();
    const hot = this.bodies.find((b) => b.slot.index === this.hotIndex);
    const center = hot ? this.restPoint(hot) : null;
    const follow = 1 - Math.exp(-dt * 17);
    let moving = false;
    for (const b of this.bodies) {
      let magnify = 1;
      let pushX = 0;
      let pushY = 0;
      if (center && b === hot) {
        magnify = HOVER_SCALE;
        const lift = polar(b.slot.diameter * HOVER_LIFT, b.slot.angle);
        pushX = lift.x;
        pushY = lift.y;
      } else if (center && !this.reduced) {
        const rest = this.restPoint(b);
        const dx = rest.x - center.x;
        const dy = rest.y - center.y;
        const d = Math.max(1, Math.hypot(dx, dy));
        magnify = 1 + 0.08 * Math.exp(-((d / 60) ** 2));
        const push = 13 * Math.exp(-((d / 62) ** 2));
        pushX = (dx / d) * push;
        pushY = (dy / d) * push;
      }
      b.magnify += (magnify - b.magnify) * follow;
      b.pushX += (pushX - b.pushX) * follow;
      b.pushY += (pushY - b.pushY) * follow;
      if (
        Math.abs(magnify - b.magnify) > 0.004 ||
        Math.abs(pushX - b.pushX) + Math.abs(pushY - b.pushY) > 0.05
      ) {
        moving = true;
      }
    }
    return moving;
  }

  private place(): void {
    if (!this.layout) return;
    const { hub } = this.layout;
    const t = this.travel.value;
    this.hub = {
      x: this.origin.x + (hub.x - this.origin.x) * t,
      y: this.origin.y + (hub.y - this.origin.y) * t,
    };
    for (const b of this.bodies) {
      const swirl = Math.min(SWIRL_DEG[this.style], turnFromTop(b.slot.angle));
      const p = polar(b.slot.radius * b.reach.value, b.slot.angle + swirl * (1 - b.spread.value));
      b.x = this.hub.x + p.x + b.pushX;
      b.y = this.hub.y + p.y + b.pushY;
      b.scale = Math.max(0, Math.min(1.25, b.reach.value * 1.05)) * b.magnify;
    }
  }
}
