import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TRAY_BUBBLE_SETTINGS,
  DEFAULT_WHEEL_ICON_SIZE,
  MAX_BUBBLE_STAGGER_MS,
  MAX_WHEEL_ICON_SIZE,
  MIN_BUBBLE_STAGGER_MS,
  MIN_WHEEL_ICON_SIZE,
  clampBubbleStaggerMs,
  getSpeedPresetLabel,
  sanitizeTrayBubbleSettings,
} from "../src/lib/trayBubbleConfig.ts";
import {
  TOP,
  TRAY_STAGE_WIDTH,
  computeWheelLayout,
  computeWheelSafeZone,
  labelWidthPx,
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
  quickSiteFaviconUrl,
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

/** Names curve along their radius; checks points along each one, 11px tall. */
function assertLabelsReadable(layout: WheelLayout) {
  const at = layout.labels.map((label) => {
    const half = (labelWidthPx(label.text) / 2 / label.radius) * (180 / Math.PI);
    return Array.from({ length: 21 }, (_, i) =>
      polar(label.radius, label.angle + half * (i / 10 - 1))
    );
  });
  at.forEach((points, l) => {
    const { text } = layout.labels[l];
    for (const p of points) {
      for (const slot of layout.slots) {
        const c = polar(slot.radius, slot.angle);
        const d = Math.hypot(p.x - c.x, p.y - c.y) - slot.diameter / 2;
        assert.ok(d >= 5.5, `${text} touches slot ${slot.index} (${d.toFixed(1)})`);
      }
      for (const other of at.slice(l + 1).flat()) {
        assert.ok(Math.hypot(p.x - other.x, p.y - other.y) > 8, `${text} runs into another name`);
      }
    }
  });
}

test("Settings clamp, keep defaults and label presets", () => {
  assert.equal(clampBubbleStaggerMs(2), MIN_BUBBLE_STAGGER_MS);
  assert.equal(clampBubbleStaggerMs(500), MAX_BUBBLE_STAGGER_MS);
  assert.equal(clampBubbleStaggerMs(Number.NaN), 30);
  assert.deepEqual(sanitizeTrayBubbleSettings(null), DEFAULT_TRAY_BUBBLE_SETTINGS);
  const size = (wheelIconSize: unknown) =>
    sanitizeTrayBubbleSettings({ wheelIconSize: wheelIconSize as number }).wheelIconSize;
  assert.deepEqual(
    [1, 40, 999, Number.NaN, "big", undefined].map(size),
    [MIN_WHEEL_ICON_SIZE, 40, MAX_WHEEL_ICON_SIZE, ...Array(3).fill(DEFAULT_WHEEL_ICON_SIZE)]
  );
  assert.equal(getSpeedPresetLabel(30), "轻快");
  assert.equal(getSpeedPresetLabel(33), "自定义");
});

test("Preset sites are valid, unique and in the agreed order", () => {
  assert.equal(DEFAULT_QUICK_SITES.length, 40);
  assert.ok(DEFAULT_QUICK_SITES.length <= MAX_QUICK_SITES);
  assert.equal(new Set(DEFAULT_QUICK_SITES.map((s) => s.id)).size, 40);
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
  const count = (id: string) => DEFAULT_QUICK_SITES.filter((s) => s.group === id).length;
  assert.deepEqual(
    QUICK_SITE_GROUPS.filter((g) => g.id.startsWith("game_")).map((g) => [g.label, count(g.id)]),
    [
      ["小游戏", 4],
      ["互动创作", 4],
      ["手机厂商", 3],
      ["游戏社区", 2],
      ["PC 与独立游戏", 3],
      ["网页游戏与分发", 7],
      ["应用商店", 2],
      ["平台内游戏", 3],
    ]
  );
  // These developer sites have no icon of their own.
  assert.match(quickSiteFaviconUrl("https://developer.y8.com/")!, /domain=www\.y8\.com&/);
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
    ["bili", "https://www.bilibili.com"],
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
      ["bili", OTHER_GROUP_ID],
    ]
  );
});

const ALL_SIZES = Array.from(
  { length: MAX_WHEEL_ICON_SIZE - MIN_WHEEL_ICON_SIZE + 1 },
  (_, i) => MIN_WHEEL_ICON_SIZE + i
);

test("The preset wheel has four rings, nothing overlaps, and it fits the window", () => {
  for (const cardHeight of [422, 482, 542, 602, 660]) {
    for (const size of ALL_SIZES) {
      const layout = computeWheelLayout(DEFAULT_QUICK_SITES, cardHeight, size);
      assert.deepEqual(
        [0, 1, 2, 3].map((r) => layout.slots.filter((s) => s.ring === r).length),
        [7, 2, 3, 28]
      );
      assertNoOverlap(layout);
      assertLabelsReadable(layout);
      assert.ok(layout.hub.x - layout.plateRadius >= 8);
      assert.ok(layout.hub.x + layout.plateRadius < layout.cardRect.x);
      assert.ok(layout.hub.y - layout.plateRadius >= 0);
      assert.ok(layout.hub.y + layout.plateRadius < layout.stageHeight);
    }
  }
});

test("Every ring starts due north, runs counterclockwise and keeps its groups together", () => {
  for (const size of ALL_SIZES) {
    const layout = computeWheelLayout(DEFAULT_QUICK_SITES, 602, size);
    for (const ring of [0, 1, 2, 3]) {
      const slots = layout.slots.filter((s) => s.ring === ring);
      assert.ok(Math.abs(slots[0].angle - TOP) < 1e-6, `ring ${ring} starts at ${slots[0].angle}`);
      assert.ok(slots[slots.length - 1].angle > TOP - 360);
      for (let i = 1; i < slots.length; i++) {
        const [a, b] = [slots[i - 1], slots[i]];
        assert.ok(b.angle < a.angle);
        const gap = ((a.angle - b.angle) * Math.PI * a.radius) / 180 - a.diameter;
        if (a.groupId === b.groupId) assert.ok(gap <= 8.1, `gap ${gap} inside ${a.groupId}`);
        else assert.ok(gap >= 13, `gap ${gap} between ${a.groupId} and ${b.groupId}`);
      }
    }
  }
});

test("The wheel is exactly as tall as the card, and the size setting is honored in full", () => {
  for (const size of ALL_SIZES) {
    const layout = computeWheelLayout(DEFAULT_QUICK_SITES, 600, size);
    assert.equal(layout.plateRadius * 2, 600);
    assert.equal(layout.hub.y - layout.plateRadius, layout.cardRect.y);
    assert.ok(layout.slots.every((s) => s.diameter === size), `icons shrank at ${size}`);
    assert.ok(layout.stageHeight < 720, "fits the smallest MacBook screens");
  }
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
    QUICK_SITE_GROUPS.map((g) => ({ group: g.id })),
    [...many("google", 9), ...many("social", 1), ...many("ai", 2)],
  ]) {
    const layout = computeWheelLayout(sites, 440);
    assert.equal(layout.slots.length, sites.length);
    assertNoOverlap(layout);
    assertLabelsReadable(layout);
    const zone = computeWheelSafeZone(layout);
    assert.ok(zone.x >= 0 && zone.x + zone.width <= TRAY_STAGE_WIDTH);
  }
});

test("The wheel launches, lands on its slots, sleeps, and folds away", () => {
  const layout = computeWheelLayout(DEFAULT_QUICK_SITES, 602);
  const launched: number[] = [];
  const motion = new WheelMotion((slot) => launched.push(slot.index));
  motion.launch(layout, { x: 214, y: 420 }, 30, "counterclockwise", false);
  assert.ok(motion.bodies.every((b) => b.scale === 0));

  assert.ok(runToRest(motion) < 2.5);
  assert.equal(launched.length, 40);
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

test("Counterclockwise deals icons out from the top; burst sends whole rings straight out", () => {
  const layout = computeWheelLayout(DEFAULT_QUICK_SITES, 602);
  const order = (style: "counterclockwise" | "burst") => {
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

  const sweep = order("counterclockwise");
  const outer = sweep.launched.filter((s) => s.ring === 3).map((s) => s.angle);
  assert.deepEqual(outer, [...outer].sort((a, b) => b - a));
  assert.ok(sweep.turned > 5, "icons curve on their way out");

  const burst = order("burst");
  const rings = burst.launched.map((s) => s.ring);
  assert.deepEqual(rings, [...rings].sort((a, b) => a - b));
  assert.equal(burst.turned, 1);

  assert.equal(sanitizeTrayBubbleSettings({ wheelStyle: "burst" }).wheelStyle, "burst");
  assert.equal(sanitizeTrayBubbleSettings({ wheelStyle: "clockwise" as never }).wheelStyle, "counterclockwise");
});

test("A closed wheel can reopen and a half-open one can close", () => {
  const layout = computeWheelLayout(DEFAULT_QUICK_SITES, 440);
  const motion = new WheelMotion();
  motion.launch(layout, { x: 200, y: 300 }, 30, "counterclockwise", false);
  for (let i = 0; i < 8; i++) motion.step(FRAME);
  motion.close();
  assert.ok(runToRest(motion) < 1.5);
  assert.equal(motion.gone, true);
  motion.launch(layout, { x: 200, y: 300 }, 30, "counterclockwise", false);
  runToRest(motion);
  assert.ok(motion.bodies.every((b) => b.reach.value > 0.99));
});

test("Hovering magnifies one icon and pushes its neighbours aside", () => {
  const layout = computeWheelLayout(DEFAULT_QUICK_SITES, 440);
  const motion = new WheelMotion();
  motion.launch(layout, { x: 200, y: 300 }, 14, "counterclockwise", false);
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
  const at = (ms: number) => wheelLaunchDurationMs(layout.slots, ms, "counterclockwise");
  assert.ok(at(14) < at(30) && at(30) < at(50) && at(50) < at(72));
  assert.ok(at(30) < 520, `default takes ${at(30)}ms`);

  const motion = new WheelMotion();
  motion.launch(layout, { x: 200, y: 300 }, 72, "counterclockwise", true);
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
