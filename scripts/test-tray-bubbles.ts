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
  PLATE_BACK,
  TRAY_STAGE_WIDTH,
  computeFanLayout,
  computeFanSafeZone,
  polar,
  type FanLayout,
} from "../src/lib/fanLayout.ts";
import { FanMotion, fanLaunchDurationMs } from "../src/lib/fanMotion.ts";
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

function runToRest(motion: FanMotion, maxSec = 6): number {
  let t = 0;
  while (motion.step(FRAME) && t < maxSec) t += FRAME;
  return t;
}

function assertNoOverlap(layout: FanLayout) {
  const pts = layout.slots.map((s) => ({ ...polar(s.radius, s.angle), r: s.diameter / 2, s }));
  for (let i = 0; i < pts.length; i++) {
    assert.ok(pts[i].x + pts[i].r < PLATE_BACK, `slot ${i} sticks out towards the card`);
    assert.ok(Math.hypot(pts[i].x, pts[i].y) + pts[i].r <= layout.plateRadius, `slot ${i} outside`);
    for (let j = i + 1; j < pts.length; j++) {
      const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
      assert.ok(d > pts[i].r + pts[j].r, `slots ${i} and ${j} overlap (${d.toFixed(1)})`);
    }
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

test("The preset fan has four layers, nothing overlaps, and it fits the window", () => {
  for (const cardHeight of [320, 440, 602]) {
    const layout = computeFanLayout(DEFAULT_QUICK_SITES, cardHeight);
    assert.equal(layout.ringRadii.length, 4);
    assert.deepEqual(
      [0, 1, 2, 3].map((r) => layout.slots.filter((s) => s.ring === r).length),
      [7, 2, 3, 26]
    );
    assertNoOverlap(layout);
    assert.ok(layout.hub.x - layout.plateRadius >= 8);
    assert.ok(layout.hub.x + PLATE_BACK < layout.cardRect.x);
    assert.ok(layout.hub.y - layout.plateRadius >= 0);
    assert.ok(layout.hub.y + layout.plateRadius <= layout.stageHeight);
    // Groups on the shared arc read top to bottom.
    const outer = layout.slots.filter((s) => s.ring === 3);
    for (let i = 1; i < outer.length; i++) assert.ok(outer[i].angle < outer[i - 1].angle);
  }
});

test("Odd custom lists still produce a usable fan", () => {
  const many = (group: string, n: number) => Array.from({ length: n }, () => ({ group }));
  for (const sites of [
    [],
    many("google", 1),
    many("google", MAX_QUICK_SITES),
    many(OTHER_GROUP_ID, MAX_QUICK_SITES),
    [...many("google", 20), ...many("ai", 20)],
  ]) {
    const layout = computeFanLayout(sites, 440);
    assert.equal(layout.slots.length, sites.length);
    assertNoOverlap(layout);
    assert.ok(layout.hub.x - layout.plateRadius >= 8);
    const zone = computeFanSafeZone(layout);
    assert.ok(zone.width > 0 && zone.x + zone.width <= TRAY_STAGE_WIDTH);
  }
});

test("The hub follows the hovered avatar without leaving the window", () => {
  const small = DEFAULT_QUICK_SITES.filter((s) => s.group === "google");
  const at = (y: number) => computeFanLayout(small, 602, y);
  assert.equal(at(380).hub.y, 380);
  for (const y of [0, 380, 9999]) {
    const layout = at(y);
    assert.ok(layout.hub.y - layout.plateRadius >= 0);
    assert.ok(layout.hub.y + layout.plateRadius <= layout.stageHeight);
  }
  // The full fan fits the smallest MacBook screens.
  assert.ok(computeFanLayout(DEFAULT_QUICK_SITES, 602).stageHeight < 720);
});

test("The fan launches layer by layer, lands on its slots, sleeps, and folds away", () => {
  const layout = computeFanLayout(DEFAULT_QUICK_SITES, 602);
  const launched: number[] = [];
  const motion = new FanMotion((slot) => launched.push(slot.index));
  motion.launch(layout, { x: 214, y: 420 }, 30, false);
  assert.ok(motion.bodies.every((b) => b.scale === 0));

  assert.ok(runToRest(motion) < 2.5);
  assert.equal(launched.length, 38);
  assert.equal(launched[0], 3); // the middle of the innermost layer
  for (const b of motion.bodies) {
    const p = polar(b.slot.radius, b.slot.angle);
    assert.ok(Math.hypot(b.x - layout.hub.x - p.x, b.y - layout.hub.y - p.y) < 1);
  }
  assert.equal(motion.step(FRAME), false);

  motion.close();
  assert.ok(runToRest(motion) < 1.2);
  assert.equal(motion.gone, true);
});

test("A closed fan can reopen and a half-open one can close", () => {
  const layout = computeFanLayout(DEFAULT_QUICK_SITES, 440);
  const motion = new FanMotion();
  motion.launch(layout, { x: 200, y: 300 }, 30, false);
  for (let i = 0; i < 8; i++) motion.step(FRAME);
  motion.close();
  assert.ok(runToRest(motion) < 1.5);
  assert.equal(motion.gone, true);
  motion.launch(layout, { x: 200, y: 300 }, 30, false);
  runToRest(motion);
  assert.ok(motion.bodies.every((b) => b.reach.value > 0.99));
});

test("Hovering magnifies one icon and pushes its neighbours aside", () => {
  const layout = computeFanLayout(DEFAULT_QUICK_SITES, 440);
  const motion = new FanMotion();
  motion.launch(layout, { x: 200, y: 300 }, 14, false);
  runToRest(motion);
  const target = layout.slots[20];
  const p = polar(target.radius, target.angle);
  motion.setPointer({ x: layout.hub.x + p.x, y: layout.hub.y + p.y });
  runToRest(motion);
  assert.equal(motion.hotIndex, 20);
  assert.ok(motion.bodies[20].magnify > 1.55);
  const gap = Math.hypot(motion.bodies[21].x - motion.bodies[20].x, motion.bodies[21].y - motion.bodies[20].y);
  assert.ok(gap > 36, `neighbour stayed at ${gap.toFixed(1)}`);
  motion.setPointer(null);
  runToRest(motion);
  assert.equal(motion.hotIndex, null);
  assert.ok(Math.abs(motion.bodies[20].magnify - 1) < 0.01);
});

test("The speed slider changes the pace, and reduced motion skips the burst", () => {
  const layout = computeFanLayout(DEFAULT_QUICK_SITES, 440);
  const at = (ms: number) => fanLaunchDurationMs(layout.slots, ms);
  assert.ok(at(14) < at(30) && at(30) < at(50) && at(50) < at(72));
  assert.ok(at(30) < 520, `default takes ${at(30)}ms`);

  const motion = new FanMotion();
  motion.launch(layout, { x: 200, y: 300 }, 72, true);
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
