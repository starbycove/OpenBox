import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TRAY_BUBBLE_SETTINGS,
  MAX_BUBBLE_STAGGER_MS,
  MIN_BUBBLE_STAGGER_MS,
  clampBubbleStaggerMs,
  getSpeedPresetLabel,
  sanitizeTrayBubbleSettings,
} from "../src/lib/trayBubbleConfig.ts";
import {
  TRAY_STAGE_WIDTH,
  computeWheelLayout,
  computeWheelSafeZone,
  polar,
  type WheelLayout,
  type WheelSlot,
} from "../src/lib/wheelLayout.ts";
import { WheelMotion, wheelLaunchDurationMs } from "../src/lib/wheelMotion.ts";
import {
  DEFAULT_QUICK_SITES,
  MAX_QUICK_SITES,
  OTHER_GROUP_ID,
  QUICK_SITE_GROUPS,
  QUICK_SITE_ICON_KEYS,
  sanitizeQuickSites,
} from "../src/lib/quickSites.ts";
import { GOOGLE_BUILTIN_SERVICES, buildGoogleServiceUrl } from "../src/lib/googleServices.ts";

const FRAME = 1 / 60;

function runToRest(motion: WheelMotion, maxSec = 6): number {
  let t = 0;
  while (motion.step(FRAME) && t < maxSec) t += FRAME;
  return t;
}

function assertNoOverlap(layout: WheelLayout) {
  const pts = layout.slots.map((s) => ({ ...polar(s.radius, s.angle), r: s.diameter / 2 }));
  for (let i = 0; i < pts.length; i++) {
    assert.ok(Math.hypot(pts[i].x, pts[i].y) + pts[i].r <= layout.plateRadius, `slot ${i} outside`);
    assert.ok(
      Math.hypot(pts[i].x, pts[i].y) - pts[i].r > layout.hubDiameter / 2,
      `slot ${i} covers the hub`
    );
    for (let j = i + 1; j < pts.length; j++) {
      const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
      assert.ok(d > pts[i].r + pts[j].r, `slots ${i} and ${j} overlap (${d.toFixed(1)})`);
    }
  }
}

/** Names are about 11px per CJK character and 6.5px per Latin one, 16px tall. */
function assertLabelsReadable(layout: WheelLayout) {
  for (const label of layout.labels) {
    const half = [...label.text].reduce((w, c) => w + (c.charCodeAt(0) > 255 ? 11 : 6.5), 0) / 2;
    for (const slot of layout.slots) {
      const p = polar(slot.radius, slot.angle);
      const dx = Math.max(0, Math.abs(p.x - label.dx) - half);
      const dy = Math.max(0, Math.abs(p.y - label.dy) - 7);
      assert.ok(Math.hypot(dx, dy) >= slot.diameter / 2, `${label.text} touches slot ${slot.index}`);
    }
    assert.ok(Math.hypot(Math.abs(label.dx) + half, label.dy) <= layout.plateRadius, `${label.text} sticks out`);
  }
}

test("Settings clamp, keep defaults and label presets", () => {
  assert.equal(clampBubbleStaggerMs(2), MIN_BUBBLE_STAGGER_MS);
  assert.equal(clampBubbleStaggerMs(500), MAX_BUBBLE_STAGGER_MS);
  assert.equal(clampBubbleStaggerMs(Number.NaN), 30);
  assert.deepEqual(sanitizeTrayBubbleSettings(null), DEFAULT_TRAY_BUBBLE_SETTINGS);
  assert.equal(getSpeedPresetLabel(30), "轻快");
  assert.equal(getSpeedPresetLabel(33), "自定义");
});

test("Preset sites are valid, unique and in the agreed order", () => {
  assert.equal(DEFAULT_QUICK_SITES.length, 38);
  assert.ok(DEFAULT_QUICK_SITES.length <= MAX_QUICK_SITES);
  assert.equal(new Set(DEFAULT_QUICK_SITES.map((s) => s.id)).size, 38);
  assert.equal(DEFAULT_QUICK_SITES[0].id, "gmail");
  assert.deepEqual(
    [...new Set(DEFAULT_QUICK_SITES.map((s) => s.group))],
    QUICK_SITE_GROUPS.map((g) => g.id).filter((id) => id !== OTHER_GROUP_ID)
  );
  assert.equal(DEFAULT_QUICK_SITES.find((s) => s.group === "ai")?.id, "claude");
  for (const s of DEFAULT_QUICK_SITES) {
    assert.equal(new URL(s.url).protocol, "https:");
    if (s.icon) assert.ok(QUICK_SITE_ICON_KEYS.includes(s.icon), `unknown icon ${s.icon}`);
  }
  // Saving and reloading the presets changes nothing.
  assert.deepEqual(sanitizeQuickSites(DEFAULT_QUICK_SITES), DEFAULT_QUICK_SITES);
});

test("Lists saved before groups existed keep every site and get groups by address", () => {
  const legacy = [
    ["gmail", "https://mail.google.com/mail/u/0/#inbox"],
    ["claude", "https://claude.ai"],
    ["site-1", "https://www.flowmusic.app/"],
    ["notebooklm", "https://notebooklm.google.com"],
    ["x", "https://x.com"],
    ["mine", "https://example.com/a"],
  ].map(([id, url]) => ({ id, url, label: id, icon: null, supportsAuthUser: false }));
  const out = sanitizeQuickSites(legacy);
  assert.deepEqual(
    out.map((s) => [s.id, s.group]),
    [
      ["gmail", "google"],
      ["site-1", "google"],
      ["notebooklm", "google"],
      ["x", "social"],
      ["claude", "ai"],
      ["mine", OTHER_GROUP_ID],
    ]
  );
});

test("The preset wheel has four rings, nothing overlaps, and it fits the window", () => {
  for (const cardHeight of [422, 482, 542, 602, 660]) {
    const layout = computeWheelLayout(DEFAULT_QUICK_SITES, cardHeight);
    assert.deepEqual(
      [0, 1, 2, 3].map((r) => layout.slots.filter((s) => s.ring === r).length),
      [7, 2, 3, 26]
    );
    assertNoOverlap(layout);
    assertLabelsReadable(layout);
    assert.ok(layout.hub.x - layout.plateRadius >= 8);
    assert.ok(layout.hub.x + layout.plateRadius < layout.cardRect.x);
    assert.ok(layout.hub.y - layout.plateRadius >= 0);
    assert.ok(layout.hub.y + layout.plateRadius < layout.stageHeight);
    // Every ring reads clockwise from its name at the top.
    for (const ring of [0, 1, 2, 3]) {
      const angles = layout.slots.filter((s) => s.ring === ring).map((s) => s.angle);
      for (let i = 1; i < angles.length; i++) assert.ok(angles[i] > angles[i - 1]);
      assert.ok(angles[0] > 270 && angles[angles.length - 1] < 630);
    }
  }
});

test("The wheel is exactly as tall as the card, with icons much larger than before", () => {
  const layout = computeWheelLayout(DEFAULT_QUICK_SITES, 602);
  assert.equal(layout.plateRadius * 2, 602);
  assert.equal(layout.hub.y - layout.plateRadius, layout.cardRect.y);
  assert.ok(layout.slots.every((s) => s.diameter >= 40));
  assert.ok(layout.stageHeight < 720, "fits the smallest MacBook screens");
});

test("Odd custom lists still produce a usable wheel", () => {
  const many = (group: string, n: number) => Array.from({ length: n }, () => ({ group }));
  for (const sites of [
    [],
    many("google", 1),
    many("google", MAX_QUICK_SITES),
    many(OTHER_GROUP_ID, 1),
    many(OTHER_GROUP_ID, MAX_QUICK_SITES),
    [...many("google", 20), ...many("ai", 20)],
    [...many("google", 10), ...many("social", 10), ...many("ai", 10), ...many("game_cn", 10)],
    [...many("google", 9), ...many("social", 1), ...many("ai", 2)],
  ]) {
    const layout = computeWheelLayout(sites, 440);
    assert.equal(layout.slots.length, sites.length);
    assertNoOverlap(layout);
    const zone = computeWheelSafeZone(layout);
    assert.ok(zone.x >= 0 && zone.x + zone.width <= TRAY_STAGE_WIDTH);
  }
});

test("The wheel launches ring by ring, lands on its slots, sleeps, and folds away", () => {
  const layout = computeWheelLayout(DEFAULT_QUICK_SITES, 602);
  const launched: number[] = [];
  const motion = new WheelMotion((slot) => launched.push(slot.index));
  motion.launch(layout, { x: 214, y: 420 }, 30, "clockwise", false);
  assert.ok(motion.bodies.every((b) => b.scale === 0));

  assert.ok(runToRest(motion) < 2.5);
  assert.equal(launched.length, 38);
  assert.equal(launched[0], 0); // Gmail
  for (const b of motion.bodies) {
    const p = polar(b.slot.radius, b.slot.angle);
    assert.ok(Math.hypot(b.x - layout.hub.x - p.x, b.y - layout.hub.y - p.y) < 1);
  }
  assert.equal(motion.step(FRAME), false);

  motion.close();
  assert.ok(runToRest(motion) < 1.2);
  assert.equal(motion.gone, true);
});

test("Clockwise sweeps around like a clock hand; burst sends whole rings straight out", () => {
  const layout = computeWheelLayout(DEFAULT_QUICK_SITES, 602);
  const order = (style: "clockwise" | "burst") => {
    const launched: WheelSlot[] = [];
    const angles = new Set<number>();
    const motion = new WheelMotion((slot) => launched.push(slot));
    motion.launch(layout, layout.hub, 72, style, false);
    const watched = motion.bodies[1];
    let moving = true;
    for (let i = 0; i < 400 && moving; i++) {
      moving = motion.step(FRAME);
      if (watched.launched && watched.reach.value > 0.1) {
        const a = Math.atan2(watched.y - motion.hub.y, watched.x - motion.hub.x);
        angles.add(Math.round((a * 180) / Math.PI));
      }
    }
    return { launched, turned: angles.size };
  };

  const clockwise = order("clockwise");
  const outer = clockwise.launched.filter((s) => s.ring === 3).map((s) => s.angle);
  assert.deepEqual(outer, [...outer].sort((a, b) => a - b));
  assert.ok(clockwise.turned > 5, "icons curve on their way out");

  const burst = order("burst");
  const rings = burst.launched.map((s) => s.ring);
  assert.deepEqual(rings, [...rings].sort((a, b) => a - b));
  assert.equal(burst.turned, 1);

  assert.equal(sanitizeTrayBubbleSettings({ wheelStyle: "burst" }).wheelStyle, "burst");
  assert.equal(sanitizeTrayBubbleSettings({ wheelStyle: "???" as never }).wheelStyle, "clockwise");
});

test("A closed wheel can reopen and a half-open one can close", () => {
  const layout = computeWheelLayout(DEFAULT_QUICK_SITES, 440);
  const motion = new WheelMotion();
  motion.launch(layout, { x: 200, y: 300 }, 30, "clockwise", false);
  for (let i = 0; i < 8; i++) motion.step(FRAME);
  motion.close();
  assert.ok(runToRest(motion) < 1.5);
  assert.equal(motion.gone, true);
  motion.launch(layout, { x: 200, y: 300 }, 30, "clockwise", false);
  runToRest(motion);
  assert.ok(motion.bodies.every((b) => b.reach.value > 0.99));
});

test("Hovering magnifies one icon and pushes its neighbours aside", () => {
  const layout = computeWheelLayout(DEFAULT_QUICK_SITES, 440);
  const motion = new WheelMotion();
  motion.launch(layout, { x: 200, y: 300 }, 14, "clockwise", false);
  runToRest(motion);
  const target = layout.slots[20];
  const p = polar(target.radius, target.angle);
  motion.setPointer({ x: layout.hub.x + p.x, y: layout.hub.y + p.y });
  runToRest(motion);
  assert.equal(motion.hotIndex, 20);
  assert.ok(motion.bodies[20].magnify > 1.34);
  const gap = Math.hypot(motion.bodies[21].x - motion.bodies[20].x, motion.bodies[21].y - motion.bodies[20].y);
  const touching = (layout.slots[20].diameter * motion.bodies[20].magnify + layout.slots[21].diameter * motion.bodies[21].magnify) / 2;
  assert.ok(gap > touching, `neighbour at ${gap.toFixed(1)} is covered (${touching.toFixed(1)})`);
  motion.setPointer(null);
  runToRest(motion);
  assert.equal(motion.hotIndex, null);
  assert.ok(Math.abs(motion.bodies[20].magnify - 1) < 0.01);
});

test("The speed slider changes the pace, and reduced motion skips the burst", () => {
  const layout = computeWheelLayout(DEFAULT_QUICK_SITES, 440);
  const at = (ms: number) => wheelLaunchDurationMs(layout.slots, ms, "clockwise");
  assert.ok(at(14) < at(30) && at(30) < at(50) && at(50) < at(72));
  assert.ok(at(30) < 520, `default takes ${at(30)}ms`);

  const motion = new WheelMotion();
  motion.launch(layout, { x: 200, y: 300 }, 72, "clockwise", true);
  motion.step(FRAME);
  assert.ok(motion.bodies.every((b) => b.reach.value === 1 && b.scale >= 1));
  motion.close();
  motion.step(FRAME);
  assert.equal(motion.gone, true);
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
