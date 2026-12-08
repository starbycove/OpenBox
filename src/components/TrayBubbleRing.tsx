import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GoogleServiceIcon } from "@/components/GoogleServiceIcons";
import { Spinner } from "@/components/ui/spinner";
import { playBubbleSound, primeBubbleAudio } from "@/lib/trayBubbleAudio";
import type { GoogleBuiltinService, GoogleServiceKey } from "@/lib/googleServices";
import type { BubbleAnchorPoint, TrayBubbleLayoutResult } from "@/lib/trayBubbleLayout";
import {
  BUBBLE_DRAG_CLICK_THRESHOLD_PX,
  TrayBubblePhysicsWorld,
} from "@/lib/trayBubblePhysics";
import { cn } from "@/lib/utils";
import type { GoogleAccountView, ThemeMode, TrayBubbleSettings } from "@/types";

export interface BubbleLaunchItem {
  id: string;
  service: GoogleBuiltinService;
  iconKey?: GoogleServiceKey;
  displayLabel: string;
}

interface TrayBubbleRingProps {
  account: GoogleAccountView | null;
  items: BubbleLaunchItem[];
  layout: TrayBubbleLayoutResult;
  origin: { x: number; y: number };
  settings: TrayBubbleSettings;
  theme: ThemeMode;
  launchingKey: string | null;
  onOpenService: (acc: GoogleAccountView, svc: GoogleBuiltinService) => void;
  onBubbleHoverChange?: (hovered: boolean) => void;
  onDragStateChange?: (dragging: boolean) => void;
  stageRef: React.RefObject<HTMLDivElement | null>;
}

interface DragTracking {
  itemId: string;
  pointerId: number;
  startX: number;
  startY: number;
  maxDist: number;
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  return reduced;
}

export function TrayBubbleRing({
  account,
  items,
  layout,
  origin,
  settings,
  theme,
  launchingKey,
  onOpenService,
  onBubbleHoverChange,
  onDragStateChange,
  stageRef,
}: TrayBubbleRingProps) {
  const reducedMotion = useReducedMotion();
  const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const accountRef = useRef(account);
  accountRef.current = account;
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;

  const bubbleElsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
  const rafIdRef = useRef<number | null>(null);
  const lastFrameTsRef = useRef<number>(0);
  const dragRef = useRef<DragTracking | null>(null);
  const suppressClickItemRef = useRef<string | null>(null);
  const lastConfiguredKeyRef = useRef<string | null>(null);

  const worldRef = useRef<TrayBubblePhysicsWorld | null>(null);
  if (!worldRef.current) {
    worldRef.current = new TrayBubblePhysicsWorld({
      onLaunch: (body) => {
        if (!accountRef.current || reducedMotionRef.current) return;
        playBubbleSound({
          kind: "pop",
          settings: settingsRef.current,
          stepIndex: body.anchor.launchOrder,
        });
      },
      onCollide: (impactSpeed) => {
        if (!accountRef.current || reducedMotionRef.current) return;
        playBubbleSound({
          kind: "collide",
          settings: settingsRef.current,
          intensity: Math.min(1, Math.max(0.3, impactSpeed / 360)),
        });
      },
    });
  }

  const applyBodyTransforms = useCallback(() => {
    const world = worldRef.current;
    if (!world) return;
    for (const body of world.bodies) {
      const el = bubbleElsRef.current.get(body.id);
      if (!el) continue;
      const r = body.anchor.diameter / 2;
      const x = (body.x - r).toFixed(2);
      const y = (body.y - r).toFixed(2);
      const scale = body.scale.toFixed(4);
      const tilt = body.tiltDeg.toFixed(2);
      el.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scale}) rotate(${tilt}deg)`;
      el.style.opacity = body.opacity.toFixed(3);
      el.style.pointerEvents = body.launched ? "auto" : "none";
      el.style.zIndex =
        world.hoveredId === body.id || body.dragging
          ? "35"
          : body.anchor.ring === 0
          ? "25"
          : "22";
    }
  }, []);

  const stopLoop = useCallback(() => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const wakeLoop = useCallback(() => {
    if (rafIdRef.current !== null) return;
    lastFrameTsRef.current = performance.now();

    const tick = (now: number) => {
      const world = worldRef.current;
      if (!world || !accountRef.current) {
        rafIdRef.current = null;
        return;
      }
      const dtSec = Math.max(0.001, (now - lastFrameTsRef.current) / 1000);
      lastFrameTsRef.current = now;
      const active = world.step(dtSec);
      applyBodyTransforms();
      if (active) {
        rafIdRef.current = window.requestAnimationFrame(tick);
      } else {
        rafIdRef.current = null;
      }
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  }, [applyBodyTransforms]);

  useEffect(() => {
    return () => stopLoop();
  }, [stopLoop]);

  // Configure or update physics world when active account, items, or layout changes
  useEffect(() => {
    const world = worldRef.current;
    if (!world) return;

    if (!account || items.length === 0) {
      stopLoop();
      lastConfiguredKeyRef.current = null;
      dragRef.current = null;
      world.setHovered(null);
      setHoveredItemId(null);
      onBubbleHoverChange?.(false);
      onDragStateChange?.(false);
      return;
    }

    const burstKey = `${account.id}:${items.length}`;
    const isSameBurst = lastConfiguredKeyRef.current === burstKey;
    lastConfiguredKeyRef.current = burstKey;

    if (!isSameBurst) {
      world.setHovered(null);
      setHoveredItemId(null);
      onBubbleHoverChange?.(false);
    }

    const ids = items.map((item) => item.id);
    world.configure(ids, layout.anchors, origin, settings.bubbleStaggerMs, {
      reducedMotion,
      preserveExistingPositions: isSameBurst,
    });

    if (reducedMotion) {
      world.step(0.016);
      applyBodyTransforms();
    } else {
      // Immediately render frame 0 at origin so bubbles don't flash before first rAF
      applyBodyTransforms();
      wakeLoop();
    }
  }, [
    account,
    applyBodyTransforms,
    items,
    layout.anchors,
    onBubbleHoverChange,
    onDragStateChange,
    origin,
    reducedMotion,
    settings.bubbleStaggerMs,
    stopLoop,
    wakeLoop,
  ]);

  const toStageCoords = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect) return { x: clientX, y: clientY };
      return {
        x: clientX - rect.left,
        y: clientY - rect.top,
      };
    },
    [stageRef]
  );

  const activateBubble = useCallback(
    (item: BubbleLaunchItem, fromUserGesture: boolean) => {
      const currentAcc = accountRef.current;
      if (!currentAcc || launchingKey) return;
      playBubbleSound({
        kind: "click",
        settings: settingsRef.current,
        fromUserGesture,
      });
      onOpenService(currentAcc, item.service);
    },
    [launchingKey, onOpenService]
  );

  const bubbleGlassClass = useMemo(() => {
    if (theme === "dark") {
      return "bg-[#262630]/88 border-white/18 ring-1 ring-white/10 text-[#f4f4f8] shadow-[0_10px_24px_-4px_rgba(0,0,0,0.52),0_2px_6px_-1px_rgba(0,0,0,0.32),inset_0_1px_0_rgba(255,255,255,0.14)] hover:border-primary/70 hover:bg-[#2f2f3c]/95";
    }
    if (theme === "warm") {
      return "bg-[#fffdf7]/90 border-[#fffcf5]/95 ring-1 ring-[#6c553b]/[0.11] text-[#1c1b18] shadow-[0_8px_20px_-4px_rgba(68,46,24,0.18),0_2px_6px_-1px_rgba(68,46,24,0.08),inset_0_1px_0_rgba(255,255,255,0.92)] hover:border-primary/55 hover:bg-[#fffef9]";
    }
    return "bg-white/88 border-white/95 ring-1 ring-black/[0.06] text-zinc-900 shadow-[0_8px_20px_-4px_rgba(15,23,42,0.18),0_2px_6px_-1px_rgba(15,23,42,0.08),inset_0_1px_0_rgba(255,255,255,0.95)] hover:border-primary/55 hover:bg-white";
  }, [theme]);

  const tooltipClass = useMemo(() => {
    if (theme === "dark") {
      return "bg-[#f4f4f7]/96 text-[#141419] border-white/80 shadow-[0_8px_24px_rgba(0,0,0,0.45)]";
    }
    if (theme === "warm") {
      return "bg-[#241f1a]/94 text-[#fffdf7] border-[#473d33]/70 shadow-[0_8px_24px_rgba(36,28,18,0.28)]";
    }
    return "bg-zinc-900/94 text-white border-white/15 shadow-[0_8px_24px_rgba(15,23,42,0.24)]";
  }, [theme]);

  const hoveredInfo = useMemo<{
    item: BubbleLaunchItem;
    anchor: BubbleAnchorPoint;
  } | null>(() => {
    if (!hoveredItemId || !account) return null;
    const idx = items.findIndex((i) => i.id === hoveredItemId);
    if (idx < 0 || idx >= layout.anchors.length) return null;
    return { item: items[idx], anchor: layout.anchors[idx] };
  }, [account, hoveredItemId, items, layout.anchors]);

  if (!account) {
    return null;
  }

  const profileLabel = account.chrome_profile_dir
    ? account.chrome_profile_name || account.chrome_profile_dir
    : "默认浏览器";

  let tooltipStyle: React.CSSProperties | undefined;
  if (hoveredInfo) {
    const r = hoveredInfo.anchor.diameter / 2;
    const { cardRect, stageWidth } = layout;
    if (hoveredInfo.anchor.side === "bottom") {
      const tooltipLeft = Math.min(stageWidth - 96, Math.max(96, hoveredInfo.anchor.x));
      tooltipStyle = {
        left: `${tooltipLeft}px`,
        top: `${hoveredInfo.anchor.y + r + 8}px`,
        transform: "translateX(-50%)",
      };
    } else if (hoveredInfo.anchor.side === "left") {
      const top =
        hoveredInfo.anchor.y - r - 32 >= 6
          ? hoveredInfo.anchor.y - r - 30
          : hoveredInfo.anchor.y + r + 8;
      tooltipStyle = {
        right: `${stageWidth - cardRect.x + 6}px`,
        top: `${top}px`,
        maxWidth: `${Math.max(96, cardRect.x - 14)}px`,
      };
    } else {
      const top =
        hoveredInfo.anchor.y - r - 32 >= 6
          ? hoveredInfo.anchor.y - r - 30
          : hoveredInfo.anchor.y + r + 8;
      tooltipStyle = {
        left: `${cardRect.x + cardRect.width + 6}px`,
        top: `${top}px`,
        maxWidth: `${Math.max(96, stageWidth - (cardRect.x + cardRect.width) - 14)}px`,
      };
    }
  }

  return (
    <div
      data-testid="tray-bubble-ring"
      data-account-id={account.id}
      data-ring-mode={layout.ringMode}
      className="pointer-events-none absolute inset-0 z-20"
    >
      {items.map((item, idx) => {
        const anchor = layout.anchors[idx];
        if (!anchor) return null;
        const actionKey = `${account.id}:${item.service.key}`;
        const isLaunching = launchingKey === actionKey;
        const isHovered = hoveredItemId === item.id;
        const ariaLabel = `${item.displayLabel} · ${profileLabel}`;

        return (
          <button
            key={item.id}
            ref={(el) => {
              if (el) {
                bubbleElsRef.current.set(item.id, el);
              } else {
                bubbleElsRef.current.delete(item.id);
              }
            }}
            type="button"
            data-tray-bubble="true"
            data-testid={`tray-bubble-${item.service.key}`}
            data-service-key={item.service.key}
            data-ring={anchor.ring}
            data-side={anchor.side}
            disabled={Boolean(launchingKey)}
            aria-label={ariaLabel}
            style={{
              width: `${anchor.diameter}px`,
              height: `${anchor.diameter}px`,
              left: 0,
              top: 0,
              willChange: "transform, opacity",
              backdropFilter: "saturate(180%) blur(18px)",
              WebkitBackdropFilter: "saturate(180%) blur(18px)",
            }}
            onMouseEnter={() => {
              setHoveredItemId(item.id);
              onBubbleHoverChange?.(true);
              worldRef.current?.setHovered(item.id);
              wakeLoop();
              playBubbleSound({
                kind: "hover",
                settings: settingsRef.current,
                stepIndex: anchor.launchOrder,
              });
            }}
            onMouseLeave={() => {
              setHoveredItemId((curr) => (curr === item.id ? null : curr));
              if (worldRef.current?.hoveredId === item.id) {
                worldRef.current.setHovered(null);
              }
              onBubbleHoverChange?.(false);
              wakeLoop();
            }}
            onPointerDown={(e) => {
              if (e.button !== 0 || launchingKey) return;
              primeBubbleAudio({ fromUserGesture: true });
              try {
                e.currentTarget.setPointerCapture?.(e.pointerId);
              } catch {
                // ignore synthetic pointer errors
              }
              dragRef.current = {
                itemId: item.id,
                pointerId: e.pointerId,
                startX: e.clientX,
                startY: e.clientY,
                maxDist: 0,
              };
              const pt = toStageCoords(e.clientX, e.clientY);
              worldRef.current?.startDrag(item.id, pt.x, pt.y);
              onDragStateChange?.(true);
              wakeLoop();
            }}
            onPointerMove={(e) => {
              const drag = dragRef.current;
              if (!drag || drag.itemId !== item.id || drag.pointerId !== e.pointerId) {
                return;
              }
              const dist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
              if (dist > drag.maxDist) {
                drag.maxDist = dist;
              }
              const pt = toStageCoords(e.clientX, e.clientY);
              worldRef.current?.moveDrag(item.id, pt.x, pt.y);
              wakeLoop();
            }}
            onPointerUp={(e) => {
              const drag = dragRef.current;
              if (!drag || drag.itemId !== item.id || drag.pointerId !== e.pointerId) {
                return;
              }
              try {
                if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              } catch {
                // ignore
              }
              const dist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
              const maxDist = Math.max(drag.maxDist, dist);
              dragRef.current = null;
              worldRef.current?.endDrag(item.id);
              onDragStateChange?.(false);
              wakeLoop();

              if (maxDist < BUBBLE_DRAG_CLICK_THRESHOLD_PX) {
                suppressClickItemRef.current = item.id;
                window.setTimeout(() => {
                  if (suppressClickItemRef.current === item.id) {
                    suppressClickItemRef.current = null;
                  }
                }, 80);
                activateBubble(item, true);
              }
            }}
            onPointerCancel={(e) => {
              const drag = dragRef.current;
              if (!drag || drag.itemId !== item.id || drag.pointerId !== e.pointerId) {
                return;
              }
              dragRef.current = null;
              worldRef.current?.endDrag(item.id);
              onDragStateChange?.(false);
              wakeLoop();
            }}
            onClick={() => {
              if (suppressClickItemRef.current === item.id) {
                suppressClickItemRef.current = null;
                return;
              }
              activateBubble(item, true);
            }}
            className={cn(
              "absolute flex items-center justify-center rounded-full border transition-[border-color,background-color,box-shadow] duration-150 cursor-pointer select-none focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60",
              bubbleGlassClass,
              isHovered && "ring-2 ring-primary/55 border-primary/75"
            )}
          >
            {isLaunching ? (
              <span
                className="flex items-center justify-center"
                style={{
                  width: `${anchor.iconSize}px`,
                  height: `${anchor.iconSize}px`,
                }}
              >
                <Spinner className="h-full w-full text-primary" />
              </span>
            ) : (
              <span
                className="flex items-center justify-center"
                style={{
                  width: `${anchor.iconSize}px`,
                  height: `${anchor.iconSize}px`,
                }}
              >
                <GoogleServiceIcon
                  service={item.iconKey ?? item.service.key}
                  className="h-full w-full"
                />
              </span>
            )}
          </button>
        );
      })}

      {hoveredInfo && tooltipStyle && (
        <div
          data-testid="tray-bubble-tooltip"
          style={tooltipStyle}
          className={cn(
            "pointer-events-none absolute z-40 flex max-w-[220px] items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-medium",
            tooltipClass
          )}
        >
          <span className="font-semibold">{hoveredInfo.item.displayLabel}</span>
          <span className="opacity-45">·</span>
          <span className="truncate opacity-85">{profileLabel}</span>
        </div>
      )}
    </div>
  );
}
