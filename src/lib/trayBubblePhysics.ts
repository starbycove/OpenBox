import { computeEffectiveStaggerMs } from "./trayBubbleConfig.ts";
import type { BubbleAnchorPoint } from "./trayBubbleLayout.ts";

export const BUBBLE_DRAG_CLICK_THRESHOLD_PX = 6;
export const BUBBLE_HOVER_SCALE = 1.18;
export const BUBBLE_MAX_TILT_DEG = 15;

const MAX_DRAG_LEASH_PX = 64;
const COLLISION_MIN_GAP_PX = 3;
const COLLISION_RESTITUTION = 0.42;
const LAUNCH_INSET_PX = 20;
const LAUNCH_KICK_PX_PER_SEC = 260;
const LAUNCH_FADE_SEC = 0.12;

function outwardNormal(side: BubbleAnchorPoint["side"]): { nx: number; ny: number } {
  if (side === "left") return { nx: -1, ny: 0 };
  if (side === "right") return { nx: 1, ny: 0 };
  return { nx: 0, ny: 1 };
}

export interface BubbleBody {
  id: string;
  anchor: BubbleAnchorPoint;
  x: number;
  y: number;
  vx: number;
  vy: number;
  scale: number;
  tiltDeg: number;
  opacity: number;
  launched: boolean;
  delayMs: number;
  launchElapsedSec: number;
  dragging: boolean;
  dragTargetX: number;
  dragTargetY: number;
}

export interface PhysicsCallbacks {
  onLaunch?: (body: BubbleBody) => void;
  onCollide?: (impactSpeed: number) => void;
}

export interface ConfigurePhysicsOptions {
  reducedMotion: boolean;
  preserveExistingPositions?: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export class TrayBubblePhysicsWorld {
  bodies: BubbleBody[] = [];
  elapsedMs = 0;
  originX = 0;
  originY = 0;
  reducedMotion = false;
  hoveredId: string | null = null;
  callbacks: PhysicsCallbacks;

  constructor(callbacks: PhysicsCallbacks = {}) {
    this.callbacks = callbacks;
  }

  configure(
    ids: string[],
    anchors: BubbleAnchorPoint[],
    origin: { x: number; y: number },
    staggerMs: number,
    options: ConfigurePhysicsOptions
  ): void {
    const prevById = new Map(this.bodies.map((b) => [b.id, b]));
    const effectiveStagger = computeEffectiveStaggerMs(staggerMs, anchors.length);
    this.originX = origin.x;
    this.originY = origin.y;
    this.reducedMotion = options.reducedMotion;
    this.elapsedMs = 0;

    this.bodies = anchors.map((anchor, idx) => {
      const id = ids[idx] ?? `bubble-${idx}`;
      const prev = options.preserveExistingPositions ? prevById.get(id) : undefined;
      if (options.reducedMotion) {
        return {
          id,
          anchor,
          x: anchor.x,
          y: anchor.y,
          vx: 0,
          vy: 0,
          scale: this.hoveredId === id ? BUBBLE_HOVER_SCALE : 1,
          tiltDeg: 0,
          opacity: 1,
          launched: true,
          delayMs: 0,
          launchElapsedSec: 1,
          dragging: false,
          dragTargetX: anchor.x,
          dragTargetY: anchor.y,
        };
      }

      if (prev && prev.launched) {
        return {
          ...prev,
          anchor,
          delayMs: 0,
        };
      }

      return {
        id,
        anchor,
        x: origin.x,
        y: origin.y,
        vx: 0,
        vy: 0,
        scale: 0.35,
        tiltDeg: 0,
        opacity: 0,
        launched: false,
        delayMs: anchor.launchOrder * effectiveStagger,
        launchElapsedSec: 0,
        dragging: false,
        dragTargetX: anchor.x,
        dragTargetY: anchor.y,
      };
    });
  }

  setHovered(id: string | null): void {
    if (this.hoveredId === id) return;
    this.hoveredId = id;
    if (id) {
      const body = this.bodies.find((b) => b.id === id);
      if (body && !this.reducedMotion) {
        // Immediately damp velocity on hover enter so magnetic lock feels steady
        body.vx *= 0.25;
        body.vy *= 0.25;
      }
    }
  }

  startDrag(id: string, stageX: number, stageY: number): void {
    const body = this.bodies.find((b) => b.id === id);
    if (!body) return;
    body.launched = true;
    body.opacity = 1;
    body.launchElapsedSec = Math.max(body.launchElapsedSec, LAUNCH_FADE_SEC);
    body.dragging = true;
    this.moveDrag(id, stageX, stageY);
  }

  moveDrag(id: string, stageX: number, stageY: number): void {
    const body = this.bodies.find((b) => b.id === id);
    if (!body || !body.dragging) return;
    const dx = stageX - body.anchor.x;
    const dy = stageY - body.anchor.y;
    const dist = Math.hypot(dx, dy);
    if (dist > MAX_DRAG_LEASH_PX && dist > 0) {
      const scale = MAX_DRAG_LEASH_PX / dist;
      body.dragTargetX = body.anchor.x + dx * scale;
      body.dragTargetY = body.anchor.y + dy * scale;
    } else {
      body.dragTargetX = stageX;
      body.dragTargetY = stageY;
    }
  }

  endDrag(id: string): void {
    const body = this.bodies.find((b) => b.id === id);
    if (!body) return;
    body.dragging = false;
  }

  private launchBody(body: BubbleBody): void {
    body.launched = true;
    body.launchElapsedSec = 0;

    // Pop out right next to its own slot (just inside the panel edge) instead of
    // flying in from the avatar, so bubbles visibly appear one by one in U order:
    // left column top -> bottom, bottom row left -> right, right column bottom -> top.
    const { nx, ny } = outwardNormal(body.anchor.side);
    body.x = body.anchor.x - nx * LAUNCH_INSET_PX;
    body.y = body.anchor.y - ny * LAUNCH_INSET_PX;
    body.vx = nx * LAUNCH_KICK_PX_PER_SEC;
    body.vy = ny * LAUNCH_KICK_PX_PER_SEC;
    body.scale = 0.2;
    body.opacity = 0;
    this.callbacks.onLaunch?.(body);
  }

  step(rawDtSec: number): boolean {
    if (this.bodies.length === 0) return false;

    const dt = clamp(rawDtSec, 0.001, 0.032);
    this.elapsedMs += Math.min(Math.max(rawDtSec, 0.001), 0.25) * 1000;

    if (this.reducedMotion) {
      let needsMore = false;
      for (const b of this.bodies) {
        const targetScale = this.hoveredId === b.id ? BUBBLE_HOVER_SCALE : 1;
        b.x = b.anchor.x;
        b.y = b.anchor.y;
        b.vx = 0;
        b.vy = 0;
        b.tiltDeg = 0;
        b.opacity = 1;
        b.launched = true;
        b.scale += (targetScale - b.scale) * Math.min(1, dt * 18);
        if (Math.abs(targetScale - b.scale) > 0.004) {
          needsMore = true;
        } else {
          b.scale = targetScale;
        }
      }
      return needsMore;
    }

    // 1. Trigger staggered launches & integrate spring + gravity forces
    for (const b of this.bodies) {
      if (!b.launched) {
        if (this.elapsedMs >= b.delayMs) {
          this.launchBody(b);
        } else {
          continue;
        }
      }

      b.launchElapsedSec += dt;
      b.opacity = Math.min(1, b.launchElapsedSec / LAUNCH_FADE_SEC);

      if (b.dragging) {
        const prevX = b.x;
        const prevY = b.y;
        const follow = Math.min(1, dt * 28);
        b.x += (b.dragTargetX - b.x) * follow;
        b.y += (b.dragTargetY - b.y) * follow;
        b.vx = clamp((b.x - prevX) / dt, -900, 900);
        b.vy = clamp((b.y - prevY) / dt, -900, 900);
        b.scale += (1.1 - b.scale) * Math.min(1, dt * 16);
        const targetTilt = clamp(b.vx * 0.028, -BUBBLE_MAX_TILT_DEG, BUBBLE_MAX_TILT_DEG);
        b.tiltDeg += (targetTilt - b.tiltDeg) * Math.min(1, dt * 16);
        continue;
      }

      const isHovered = this.hoveredId === b.id;
      const stiffness = isHovered ? 460 : 210;
      const damping = isHovered ? 44 : 15.5;

      const ax = (b.anchor.x - b.x) * stiffness - b.vx * damping;
      const ay = (b.anchor.y - b.y) * stiffness - b.vy * damping;

      b.vx += ax * dt;
      b.vy += ay * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;

      const targetScale = isHovered ? BUBBLE_HOVER_SCALE : 1;
      b.scale += (targetScale - b.scale) * Math.min(1, dt * (isHovered ? 22 : 14));

      const rawTilt = isHovered
        ? 0
        : clamp(b.vx * 0.032 + b.vy * 0.008, -BUBBLE_MAX_TILT_DEG, BUBBLE_MAX_TILT_DEG);
      b.tiltDeg += (rawTilt - b.tiltDeg) * Math.min(1, dt * 15);
    }

    // 2. Circle-circle elastic collision among launched bubbles
    let maxImpactSpeed = 0;
    for (let i = 0; i < this.bodies.length; i++) {
      const a = this.bodies[i];
      if (!a.launched) continue;

      for (let j = i + 1; j < this.bodies.length; j++) {
        const b = this.bodies[j];
        if (!b.launched) continue;

        const rA = (a.anchor.diameter / 2) * (a.id === this.hoveredId ? 1.06 : 1);
        const rB = (b.anchor.diameter / 2) * (b.id === this.hoveredId ? 1.06 : 1);
        const minDist = rA + rB + COLLISION_MIN_GAP_PX;

        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.hypot(dx, dy);
        if (dist >= minDist) continue;

        if (dist < 0.001) {
          dx = 1;
          dy = 0;
          dist = 1;
        }

        const nx = dx / dist;
        const ny = dy / dist;
        const overlap = minDist - dist;

        const aLocked = a.id === this.hoveredId || a.dragging;
        const bLocked = b.id === this.hoveredId || b.dragging;

        if (aLocked && !bLocked) {
          b.x += nx * overlap;
          b.y += ny * overlap;
        } else if (bLocked && !aLocked) {
          a.x -= nx * overlap;
          a.y -= ny * overlap;
        } else if (!aLocked && !bLocked) {
          a.x -= nx * overlap * 0.5;
          a.y -= ny * overlap * 0.5;
          b.x += nx * overlap * 0.5;
          b.y += ny * overlap * 0.5;
        }

        const relVx = b.vx - a.vx;
        const relVy = b.vy - a.vy;
        const closingVel = relVx * nx + relVy * ny;
        if (closingVel < 0) {
          const impulse = -(1 + COLLISION_RESTITUTION) * closingVel * 0.5;
          if (!aLocked) {
            a.vx -= impulse * nx;
            a.vy -= impulse * ny;
          }
          if (!bLocked) {
            b.vx += impulse * nx;
            b.vy += impulse * ny;
          }
          maxImpactSpeed = Math.max(maxImpactSpeed, Math.abs(closingVel));
        }
      }
    }

    if (maxImpactSpeed > 95) {
      this.callbacks.onCollide?.(maxImpactSpeed);
    }

    // 3. Check rest state for zero-CPU idle sleep
    if (this.isSettled()) {
      for (const b of this.bodies) {
        const targetScale = this.hoveredId === b.id ? BUBBLE_HOVER_SCALE : 1;
        b.x = b.anchor.x;
        b.y = b.anchor.y;
        b.vx = 0;
        b.vy = 0;
        b.scale = targetScale;
        b.tiltDeg = 0;
      }
      return false;
    }

    return true;
  }

  isSettled(): boolean {
    if (this.bodies.length === 0) return true;
    for (const b of this.bodies) {
      if (!b.launched || b.dragging) return false;
      const targetScale = this.hoveredId === b.id ? BUBBLE_HOVER_SCALE : 1;
      if (
        Math.abs(b.x - b.anchor.x) > 0.22 ||
        Math.abs(b.y - b.anchor.y) > 0.22 ||
        Math.abs(b.vx) > 2.5 ||
        Math.abs(b.vy) > 2.5 ||
        Math.abs(b.scale - targetScale) > 0.004 ||
        Math.abs(b.tiltDeg) > 0.25
      ) {
        return false;
      }
    }
    return true;
  }
}
