import { api } from "@/api";
import type { BubbleSoundEventKind, BubbleSoundPreset, TrayBubbleSettings } from "@/types";

const PENTATONIC_FREQS = [
  523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.51, 1567.98,
];

let sharedAudioCtx: AudioContext | null = null;
const lastPlayedAt: Record<BubbleSoundEventKind, number> = {
  pop: 0,
  hover: 0,
  collide: 0,
  click: 0,
};

const THROTTLE_MS: Record<BubbleSoundEventKind, number> = {
  pop: 8,
  hover: 45,
  collide: 65,
  click: 20,
};

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function canCreateBrowserAudioContext(fromUserGesture?: boolean): boolean {
  if (isTauriRuntime()) return true;
  if (fromUserGesture) return true;
  const userActivation = (
    navigator as Navigator & { userActivation?: { hasBeenActive?: boolean } }
  ).userActivation;
  return Boolean(userActivation?.hasBeenActive);
}

function getOrCreateAudioContext(fromUserGesture?: boolean): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!sharedAudioCtx) {
    if (!canCreateBrowserAudioContext(fromUserGesture)) {
      return null;
    }
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      sharedAudioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  return sharedAudioCtx;
}

/**
 * Unlocks/resumes WebAudio safely: eagerly in Tauri (where autoplay is allowed),
 * and strictly post-user-activation in plain browser preview so Chromium logs 0 warnings.
 */
export function primeBubbleAudio(options?: { fromUserGesture?: boolean }): boolean {
  const ctx = getOrCreateAudioContext(options?.fromUserGesture);
  if (!ctx) return false;
  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => {});
  }
  return ctx.state === "running";
}

function playWebAudioNote(
  ctx: AudioContext,
  kind: BubbleSoundEventKind,
  preset: BubbleSoundPreset,
  stepIndex: number,
  intensity: number
): void {
  const now = ctx.currentTime;
  const baseFreq = PENTATONIC_FREQS[Math.abs(stepIndex) % PENTATONIC_FREQS.length];
  const gainScale = Math.min(1.25, Math.max(0.25, intensity));

  if (preset === "droplet") {
    if (kind === "pop") {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(baseFreq * 0.78, now);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.24, now + 0.052);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.11 * gainScale, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.088);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.092);
      return;
    }

    if (kind === "hover") {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(980, now);
      osc.frequency.exponentialRampToValueAtTime(1220, now + 0.028);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.055 * gainScale, now + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.036);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.04);
      return;
    }

    if (kind === "collide") {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(740, now);
      osc.frequency.exponentialRampToValueAtTime(920, now + 0.03);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.045 * gainScale, now + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.04);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.045);
      return;
    }

    // click
    const osc1 = ctx.createOscillator();
    const g1 = ctx.createGain();
    osc1.type = "sine";
    osc1.frequency.setValueAtTime(784, now);
    osc1.frequency.exponentialRampToValueAtTime(1046.5, now + 0.046);
    g1.gain.setValueAtTime(0.0001, now);
    g1.gain.linearRampToValueAtTime(0.11 * gainScale, now + 0.003);
    g1.gain.exponentialRampToValueAtTime(0.0001, now + 0.078);
    osc1.connect(g1);
    g1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.082);

    const osc2 = ctx.createOscillator();
    const g2 = ctx.createGain();
    osc2.type = "sine";
    osc2.frequency.setValueAtTime(1174.66, now + 0.028);
    g2.gain.setValueAtTime(0.0001, now + 0.028);
    g2.gain.linearRampToValueAtTime(0.095 * gainScale, now + 0.031);
    g2.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
    osc2.connect(g2);
    g2.connect(ctx.destination);
    osc2.start(now + 0.028);
    osc2.stop(now + 0.115);
    return;
  }

  // Marimba timbre: warm fundamental + rapid-decay 4th harmonic
  if (kind === "pop") {
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const g1 = ctx.createGain();
    const g2 = ctx.createGain();
    osc1.type = "sine";
    osc2.type = "sine";
    osc1.frequency.setValueAtTime(baseFreq, now);
    osc2.frequency.setValueAtTime(baseFreq * 3.98, now);
    g1.gain.setValueAtTime(0.0001, now);
    g1.gain.linearRampToValueAtTime(0.11 * gainScale, now + 0.003);
    g1.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
    g2.gain.setValueAtTime(0.0001, now);
    g2.gain.linearRampToValueAtTime(0.04 * gainScale, now + 0.002);
    g2.gain.exponentialRampToValueAtTime(0.0001, now + 0.028);
    osc1.connect(g1);
    osc2.connect(g2);
    g1.connect(ctx.destination);
    g2.connect(ctx.destination);
    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.135);
    osc2.stop(now + 0.032);
    return;
  }

  if (kind === "hover" || kind === "collide") {
    const freq = kind === "hover" ? 660 : 520;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.05 * gainScale, now + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.044);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.048);
    return;
  }

  // Marimba click dual fifth
  for (const [offset, freq, amp] of [
    [0, 659.25, 0.1],
    [0.026, 987.77, 0.09],
  ] as const) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, now + offset);
    gain.gain.setValueAtTime(0.0001, now + offset);
    gain.gain.linearRampToValueAtTime(amp * gainScale, now + offset + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.115);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + offset);
    osc.stop(now + offset + 0.12);
  }
}

export function playBubbleSound(params: {
  kind: BubbleSoundEventKind;
  settings: TrayBubbleSettings;
  stepIndex?: number;
  intensity?: number;
  fromUserGesture?: boolean;
}): void {
  const { kind, settings, stepIndex = 0, intensity = 1, fromUserGesture = false } = params;
  if (!settings.bubbleSoundEnabled) return;

  const nowMs = performance.now();
  if (nowMs - lastPlayedAt[kind] < THROTTLE_MS[kind]) {
    return;
  }
  lastPlayedAt[kind] = nowMs;

  primeBubbleAudio({ fromUserGesture });
  const ctx = sharedAudioCtx;
  if (ctx && ctx.state === "running") {
    try {
      playWebAudioNote(ctx, kind, settings.bubbleSoundPreset, stepIndex, intensity);
      return;
    } catch {
      // fall through to native sound in Tauri
    }
  }

  // First-hover fallback on macOS WKWebView when AudioContext is not yet running
  if (isTauriRuntime()) {
    void api
      .playTrayBubbleSound({
        kind,
        preset: settings.bubbleSoundPreset,
        stepIndex,
        intensity,
      })
      .catch(() => {});
  }
}
