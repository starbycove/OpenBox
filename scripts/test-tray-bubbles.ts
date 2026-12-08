import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TRAY_BUBBLE_SETTINGS,
  MAX_BUBBLE_STAGGER_MS,
  MIN_BUBBLE_STAGGER_MS,
  clampBubbleStaggerMs,
  computeEffectiveStaggerMs,
  estimateBubbleLaunchDurationMs,
  formatBubbleLaunchSummary,
  getSpeedPresetLabel,
  sanitizeTrayBubbleSettings,
} from "../src/lib/trayBubbleConfig.ts";
import {
  TRAY_CARD_WIDTH,
  TRAY_STAGE_WIDTH,
  computeOrbitDistribution,
  computeSafeZoneRect,
  computeTrayBubbleLayout,
  getBubbleDiameter,
} from "../src/lib/trayBubbleLayout.ts";
import {
  BUBBLE_HOVER_SCALE,
  BUBBLE_MAX_TILT_DEG,
  TrayBubblePhysicsWorld,
} from "../src/lib/trayBubblePhysics.ts";
import {
  GOOGLE_BUILTIN_SERVICES,
  buildGoogleServiceUrl,
} from "../src/lib/googleServices.ts";

function distPointToRect(
  px: number,
  py: number,
  rect: { x: number; y: number; width: number; height: number }
): number {
  const cx = Math.max(rect.x, Math.min(px, rect.x + rect.width));
  const cy = Math.max(rect.y, Math.min(py, rect.y + rect.height));
  return Math.hypot(px - cx, py - cy);
}

test("Strategy 1: adaptive diameter scaling and U-ring distribution for 12/18/24/30 sites", () => {
  assert.equal(getBubbleDiameter(12), 44);
  assert.equal(getBubbleDiameter(13), 38);
  assert.equal(getBubbleDiameter(18), 38);
  assert.equal(getBubbleDiameter(19), 34);
  assert.equal(getBubbleDiameter(24), 34);
  assert.equal(getBubbleDiameter(25), 32);
  assert.equal(getBubbleDiameter(30), 32);

  const d12 = computeOrbitDistribution(12);
  assert.equal(d12.ringMode, "single");
  assert.deepEqual(d12.inner, { left: 3, bottom: 6, right: 3 });
  assert.equal(d12.outer, null);

  const d18 = computeOrbitDistribution(18);
  assert.equal(d18.ringMode, "single");
  assert.deepEqual(d18.inner, { left: 5, bottom: 8, right: 5 });
  assert.equal(d18.outer, null);

  const d24 = computeOrbitDistribution(24);
  assert.equal(d24.ringMode, "double");
  assert.deepEqual(d24.inner, { left: 4, bottom: 6, right: 4 });
  assert.ok(d24.outer);
  assert.equal(d24.outer.left + d24.outer.bottom + d24.outer.right, 10);

  const d30 = computeOrbitDistribution(30);
  assert.equal(d30.ringMode, "double");
  assert.deepEqual(d30.inner, { left: 4, bottom: 6, right: 4 });
  assert.ok(d30.outer);
  assert.equal(d30.outer.left + d30.outer.bottom + d30.outer.right, 16);
});

test("U-ring geometry has zero overlap, zero card collision, and stays inside stage bounds", () => {
  for (const count of [12, 18, 24, 30]) {
    for (const cardHeight of [320, 440, 540]) {
      const layout = computeTrayBubbleLayout(count, cardHeight);
      assert.equal(layout.anchors.length, count);
      assert.equal(layout.stageWidth, TRAY_STAGE_WIDTH);
      assert.equal(layout.cardRect.width, TRAY_CARD_WIDTH);

      const r = layout.diameter / 2;

      for (const a of layout.anchors) {
        assert.ok(
          a.x - r >= 7.5 && a.x + r <= layout.stageWidth - 7.5,
          `horizontal out-of-bounds for count=${count}, cardHeight=${cardHeight}, x=${a.x}`
        );
        assert.ok(
          a.y - r >= 7.5 && a.y + r <= layout.stageHeight - 27.5,
          `vertical out-of-bounds for count=${count}, cardHeight=${cardHeight}, y=${a.y}`
        );

        const cardClearance = distPointToRect(a.x, a.y, layout.cardRect);
        assert.ok(
          cardClearance >= r + 6,
          `bubble overlaps card for count=${count}, clearance=${cardClearance}, r=${r}`
        );
      }

      for (let i = 0; i < layout.anchors.length; i++) {
        for (let j = i + 1; j < layout.anchors.length; j++) {
          const p = layout.anchors[i];
          const q = layout.anchors[j];
          const d = Math.hypot(p.x - q.x, p.y - q.y);
          assert.ok(
            d >= layout.diameter + 4,
            `bubble collision for count=${count}, h=${cardHeight}: pair (${i},${j}) dist=${d.toFixed(2)} < ${layout.diameter + 4}`
          );
        }
      }

      if (layout.ringMode === "double") {
        const innerBottom = layout.anchors.find((a) => a.ring === 0 && a.side === "bottom");
        const outerBottom = layout.anchors.find((a) => a.ring === 1 && a.side === "bottom");
        assert.ok(innerBottom && outerBottom);
        const radialGap = outerBottom.y - innerBottom.y;
        assert.ok(
          radialGap >= layout.diameter + 7,
          `outer ring radial offset too small (${radialGap} < ${layout.diameter + 8})`
        );
      }

      const safeZone = computeSafeZoneRect(layout);
      assert.ok(safeZone.width > TRAY_CARD_WIDTH);
      assert.ok(safeZone.height > cardHeight);
    }
  }
});

test("Bubble config clamping, defaults, summary readout, and speed monotonicity", () => {
  assert.deepEqual(DEFAULT_TRAY_BUBBLE_SETTINGS, {
    bubbleStaggerMs: 30,
    bubbleSoundEnabled: true,
    bubbleSoundPreset: "droplet",
  });

  assert.equal(clampBubbleStaggerMs(2), MIN_BUBBLE_STAGGER_MS);
  assert.equal(clampBubbleStaggerMs(999), MAX_BUBBLE_STAGGER_MS);
  assert.equal(clampBubbleStaggerMs(Number.NaN), 30);

  const sanitized = sanitizeTrayBubbleSettings({
    bubbleStaggerMs: 5,
    bubbleSoundEnabled: false,
    bubbleSoundPreset: "invalid" as unknown as "droplet",
  });
  assert.deepEqual(sanitized, {
    bubbleStaggerMs: 10,
    bubbleSoundEnabled: false,
    bubbleSoundPreset: "droplet",
  });

  assert.equal(getSpeedPresetLabel(14), "极速");
  assert.equal(getSpeedPresetLabel(30), "轻快");
  assert.equal(getSpeedPresetLabel(50), "舒缓");
  assert.equal(getSpeedPresetLabel(72), "慢放");
  assert.equal(getSpeedPresetLabel(41), "自定义");

  assert.equal(formatBubbleLaunchSummary(30, 12), "30ms/个 · 12个约 0.33s");

  for (const count of [12, 18, 24, 30]) {
    const tTurbo = estimateBubbleLaunchDurationMs(14, count);
    const tBrisk = estimateBubbleLaunchDurationMs(30, count);
    const tGentle = estimateBubbleLaunchDurationMs(50, count);
    const tSlow = estimateBubbleLaunchDurationMs(72, count);
    assert.ok(
      tTurbo < tBrisk && tBrisk < tGentle && tGentle < tSlow,
      `monotonicity failed at count=${count}: ${tTurbo}, ${tBrisk}, ${tGentle}, ${tSlow}`
    );
    assert.ok(computeEffectiveStaggerMs(14, count) < computeEffectiveStaggerMs(72, count));
  }
});

test("2D elastic gravity physics launches sequentially, clamps tilt, locks hover, and sleeps at rest", () => {
  const layout = computeTrayBubbleLayout(12, 440);
  const ids = layout.anchors.map((_, idx) => `svc-${idx}`);
  const origin = { x: 166, y: 260 };

  const launchedOrder: string[] = [];
  const world = new TrayBubblePhysicsWorld({
    onLaunch: (body) => launchedOrder.push(body.id),
  });

  world.configure(ids, layout.anchors, origin, 30, { reducedMotion: false });

  // Initially unlaunched
  assert.equal(world.bodies.every((b) => !b.launched), true);

  let settled = false;
  let maxTiltSeen = 0;
  for (let frame = 0; frame < 400; frame++) {
    const active = world.step(0.016);
    for (const b of world.bodies) {
      maxTiltSeen = Math.max(maxTiltSeen, Math.abs(b.tiltDeg));
      assert.ok(
        Math.abs(b.tiltDeg) <= BUBBLE_MAX_TILT_DEG + 0.001,
        `tilt exceeded 15deg: ${b.tiltDeg}`
      );
    }
    if (!active) {
      settled = true;
      break;
    }
  }

  assert.equal(settled, true, "physics world should settle and stop rAF loop");
  assert.equal(launchedOrder.length, 12);
  assert.deepEqual(launchedOrder, ids);
  assert.ok(maxTiltSeen > 0.5, "expected visible dynamic tilt during flight");

  for (const b of world.bodies) {
    assert.ok(Math.abs(b.x - b.anchor.x) < 0.01);
    assert.ok(Math.abs(b.y - b.anchor.y) < 0.01);
  }

  // Hover magnetic lock enlarges scale to 1.18 and zeroes tilt
  world.setHovered("svc-4");
  for (let f = 0; f < 60; f++) {
    world.step(0.016);
  }
  const hovered = world.bodies.find((b) => b.id === "svc-4")!;
  assert.ok(Math.abs(hovered.scale - BUBBLE_HOVER_SCALE) < 0.02);
  assert.equal(hovered.tiltDeg, 0);

  // Reduced motion snaps immediately with zero tilt
  const reducedWorld = new TrayBubblePhysicsWorld();
  reducedWorld.configure(ids, layout.anchors, origin, 30, { reducedMotion: true });
  const reducedActive = reducedWorld.step(0.016);
  assert.equal(reducedActive, false);
  for (const b of reducedWorld.bodies) {
    assert.equal(b.x, b.anchor.x);
    assert.equal(b.y, b.anchor.y);
    assert.equal(b.tiltDeg, 0);
    assert.equal(b.opacity, 1);
  }
});

test("Google services attach authuser while non-Google services keep clean URLs", () => {
  assert.equal(GOOGLE_BUILTIN_SERVICES.length, 12);
  const email = "alex.dev@gmail.com";

  const googleKeys = new Set([
    "gmail",
    "gemini",
    "aistudio",
    "notebooklm",
    "youtube",
    "drive",
    "calendar",
    "cloud",
  ]);
  const nonGoogleKeys = new Set(["chatgpt", "claude", "github", "x"]);

  for (const svc of GOOGLE_BUILTIN_SERVICES) {
    const built = buildGoogleServiceUrl(svc, email);
    if (googleKeys.has(svc.key)) {
      assert.equal(svc.supportsAuthUser, true);
      assert.ok(
        built.includes("authuser=alex.dev%40gmail.com"),
        `expected authuser on ${svc.key}, got ${built}`
      );
    } else if (nonGoogleKeys.has(svc.key)) {
      assert.equal(svc.supportsAuthUser, false);
      assert.equal(built, svc.url);
      assert.equal(built.includes("authuser"), false);
    } else {
      assert.fail(`unexpected service key ${svc.key}`);
    }
  }
});
