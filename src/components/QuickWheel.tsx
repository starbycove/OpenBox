import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { QuickSiteIcon } from "@/components/QuickSiteIcon";
import { Spinner } from "@/components/ui/spinner";
import { LABEL_FONT_PX, labelWidthPx, polar, type WheelLabel, type WheelLayout } from "@/lib/wheelLayout";
import { WheelMotion, wheelDelayMs, wheelDelayScale } from "@/lib/wheelMotion";
import { playBubbleSound } from "@/lib/trayBubbleAudio";
import { cn } from "@/lib/utils";
import type { QuickSite, TrayBubbleSettings } from "@/types";

export interface WheelOwner {
  /** Changing the id replays the burst for the new owner. */
  id: string;
  name: string;
  /** Shown after the site name in the tooltip, e.g. the Chrome profile. */
  target: string;
  avatarUrl: string | null;
  color: string | null;
}

interface QuickWheelProps {
  /** Null folds the wheel away. */
  owner: WheelOwner | null;
  sites: QuickSite[];
  layout: WheelLayout;
  /** Center of the avatar the hub flies out of, in stage coordinates. */
  origin: { x: number; y: number };
  settings: TrayBubbleSettings;
  launchingSiteId?: string | null;
  onOpenSite?: (site: QuickSite) => void;
  onHubClick?: () => void;
  onHoverChange?: (hovered: boolean) => void;
}

function useReducedMotion(): boolean {
  const query = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const update = () => setReduced(mq.matches);
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return reduced;
}

/** An arc of `sweep` degrees around the label, running in the text's reading direction. */
function labelArc(label: WheelLabel, radius: number, sweep: number): string {
  const lower = isLower(label);
  const from = polar(radius, label.angle + (lower ? sweep : -sweep) / 2);
  const to = polar(radius, label.angle + (lower ? -sweep : sweep) / 2);
  return `M ${from.x} ${from.y} A ${radius} ${radius} 0 0 ${lower ? 0 : 1} ${to.x} ${to.y}`;
}

/** Names in the lower half read the other way around, so none are upside down. */
function isLower(label: WheelLabel): boolean {
  return Math.sin((label.angle * Math.PI) / 180) > 0;
}

/** The wheel of quick sites that bursts out of an account's avatar. */
export function QuickWheel({
  owner,
  sites,
  layout,
  origin,
  settings,
  launchingSiteId = null,
  onOpenSite,
  onHubClick,
  onHoverChange,
}: QuickWheelProps) {
  const reducedMotion = useReducedMotion();
  const idPrefix = useId();
  // Outlives `owner` so the wheel can fold away before it unmounts.
  const [shown, setShown] = useState<WheelOwner | null>(owner);
  const [hotIndex, setHotIndex] = useState<number | null>(null);
  const [labelsVisible, setLabelsVisible] = useState(false);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const plateRef = useRef<SVGGElement | null>(null);
  const hubRef = useRef<HTMLButtonElement | null>(null);
  const iconRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const frameRef = useRef<number | null>(null);
  const lastFrameRef = useRef(0);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const reportedHotRef = useRef<number | null>(null);

  const motionRef = useRef<WheelMotion | null>(null);
  if (!motionRef.current) {
    motionRef.current = new WheelMotion((slot) =>
      playBubbleSound({ kind: "pop", settings: settingsRef.current, stepIndex: slot.note })
    );
  }

  const paint = useCallback(() => {
    const motion = motionRef.current!;
    for (const b of motion.bodies) {
      const el = iconRefs.current.get(b.slot.index);
      if (!el) continue;
      const r = b.slot.diameter / 2;
      el.style.transform = `translate3d(${(b.x - r).toFixed(2)}px, ${(b.y - r).toFixed(2)}px, 0) scale(${b.scale.toFixed(4)})`;
      el.style.visibility = b.scale < 0.04 ? "hidden" : "visible";
      el.style.zIndex = b.slot.index === motion.hotIndex ? "30" : String(12 - b.slot.ring);
    }
    if (hubRef.current) {
      const t = motion.travel.value;
      const half = hubRef.current.offsetWidth / 2;
      hubRef.current.style.transform = `translate3d(${(motion.hub.x - half).toFixed(2)}px, ${(motion.hub.y - half).toFixed(2)}px, 0) scale(${(0.72 + 0.28 * t).toFixed(4)})`;
      hubRef.current.style.opacity = Math.min(1, Math.max(0, t * 4)).toFixed(3);
    }
    if (plateRef.current) {
      const p = Math.max(0, motion.plate.value);
      plateRef.current.setAttribute(
        "transform",
        `translate(${motion.hub.x.toFixed(2)} ${motion.hub.y.toFixed(2)}) scale(${p.toFixed(4)})`
      );
      plateRef.current.style.opacity = Math.min(1, p * 1.6).toFixed(3);
    }
    if (motion.hotIndex !== reportedHotRef.current) {
      reportedHotRef.current = motion.hotIndex;
      setHotIndex(motion.hotIndex);
      if (motion.hotIndex !== null) {
        const slot = motion.bodies.find((b) => b.slot.index === motion.hotIndex)?.slot;
        playBubbleSound({
          kind: "hover",
          settings: settingsRef.current,
          stepIndex: slot?.note ?? 0,
        });
      }
    }
  }, []);

  const wake = useCallback(() => {
    if (frameRef.current !== null) return;
    lastFrameRef.current = performance.now();
    const tick = (now: number) => {
      const motion = motionRef.current!;
      const active = motion.step((now - lastFrameRef.current) / 1000);
      lastFrameRef.current = now;
      paint();
      if (motion.gone) {
        frameRef.current = null;
        motion.reset();
        setShown(null);
        return;
      }
      frameRef.current = active ? window.requestAnimationFrame(tick) : null;
    };
    frameRef.current = window.requestAnimationFrame(tick);
  }, [paint]);

  useEffect(
    () => () => {
      if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    },
    []
  );

  const ownerId = owner?.id ?? null;
  useEffect(() => {
    if (owner) setShown(owner);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerId, owner?.name, owner?.target, owner?.avatarUrl]);

  // Burst open for a new owner, fold away without one.
  const latest = useRef({ layout, origin });
  latest.current = { layout, origin };
  const launchedForRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const motion = motionRef.current!;
    if (!ownerId) {
      launchedForRef.current = null;
      setLabelsVisible(false);
      motion.close();
      wake();
      return;
    }
    if (shown?.id !== ownerId || launchedForRef.current === ownerId) return;
    launchedForRef.current = ownerId;
    motion.launch(
      latest.current.layout,
      latest.current.origin,
      settingsRef.current.bubbleStaggerMs,
      settingsRef.current.wheelStyle,
      reducedMotion
    );
    paint();
    wake();
    setLabelsVisible(false);
    const id = window.requestAnimationFrame(() => setLabelsVisible(true));
    return () => {
      window.cancelAnimationFrame(id);
      setLabelsVisible(true);
    };
  }, [ownerId, shown?.id, reducedMotion, paint, wake]);

  useLayoutEffect(() => {
    const motion = motionRef.current!;
    if (!motion.open) return;
    motion.relayout(layout);
    paint();
    wake();
  }, [layout, paint, wake]);

  if (!shown) return null;

  const interactive = Boolean(onOpenSite);
  const hotSlot = hotIndex === null ? undefined : layout.slots.find((s) => s.index === hotIndex);
  const hotSite = hotIndex === null ? undefined : sites[hotIndex];
  const delayScale = wheelDelayScale(settings.bubbleStaggerMs);

  let tooltip: { left: number; top: number } | null = null;
  if (hotSlot && hotSite) {
    const rad = (hotSlot.angle * Math.PI) / 180;
    tooltip = {
      left: Math.min(
        layout.stageWidth - 100,
        Math.max(100, layout.hub.x + hotSlot.radius * Math.cos(rad))
      ),
      top: layout.hub.y + hotSlot.radius * Math.sin(rad) + hotSlot.diameter * 0.68 + 5,
    };
  }

  const toStage = (e: React.PointerEvent) => {
    const rect = rootRef.current!.getBoundingClientRect();
    const zoom = rect.width / layout.stageWidth || 1;
    return { x: (e.clientX - rect.left) / zoom, y: (e.clientY - rect.top) / zoom };
  };

  return (
    <div
      ref={rootRef}
      data-testid="quick-wheel"
      data-owner-id={shown.id}
      className="pointer-events-none absolute inset-0 z-20"
    >
      <svg
        className="absolute inset-0 overflow-visible"
        width={layout.stageWidth}
        height={layout.stageHeight}
        aria-hidden="true"
      >
        <g ref={plateRef} style={{ opacity: 0 }}>
          <circle
            r={layout.plateRadius}
            data-tray-bubble="true"
            data-testid="quick-wheel-plate"
            className="pointer-events-auto fill-popover stroke-border"
            strokeWidth={1}
            onPointerEnter={() => onHoverChange?.(true)}
            onPointerMove={(e) => {
              motionRef.current!.setPointer(toStage(e));
              wake();
            }}
            onPointerLeave={(e) => {
              // Moving onto an icon is still inside the wheel.
              if (rootRef.current?.contains(e.relatedTarget as Node | null)) return;
              motionRef.current!.setPointer(null);
              onHoverChange?.(false);
              wake();
            }}
          />
          {layout.ringRadii.map((r) => (
            <circle
              key={r}
              r={r}
              className="fill-none stroke-border"
              strokeWidth={1}
              strokeDasharray="2 5"
            />
          ))}
        </g>
      </svg>

      <svg
        className="absolute inset-0 z-[13] overflow-visible"
        width={layout.stageWidth}
        height={layout.stageHeight}
        aria-hidden="true"
      >
        <g transform={`translate(${layout.hub.x} ${layout.hub.y})`}>
          {layout.labels.map((label) => {
            const pathId = `${idPrefix}-${label.groupId}`;
            const delay = (wheelDelayMs(label, settings.wheelStyle) + 120) * delayScale;
            // Moves the baseline so the letters are centered on the radius.
            const baseline = label.radius + (isLower(label) ? 1 : -1) * LABEL_FONT_PX * 0.36;
            const width = ((labelWidthPx(label.text) + 8) / label.radius) * (180 / Math.PI);
            return (
              <g
                key={label.groupId}
                style={{ transitionDelay: labelsVisible ? `${delay}ms` : "0ms" }}
                className={cn(
                  "transition-opacity duration-150",
                  labelsVisible && owner ? "opacity-100" : "opacity-0"
                )}
              >
                {/* Interrupts the dashed ring behind the name. */}
                {layout.ringRadii[label.ring] === label.radius && (
                  <path
                    d={labelArc(label, label.radius, width)}
                    className="fill-none stroke-popover"
                    strokeWidth={4}
                  />
                )}
                <path id={pathId} d={labelArc(label, baseline, 160)} fill="none" />
                <text
                  data-testid={`wheel-label-${label.groupId}`}
                  textAnchor="middle"
                  fontSize={LABEL_FONT_PX}
                  className={cn(
                    "transition-[fill] duration-150",
                    hotSlot?.groupId === label.groupId
                      ? "fill-foreground font-semibold"
                      : "fill-muted-foreground"
                  )}
                >
                  <textPath href={`#${pathId}`} startOffset="50%">
                    {label.text}
                  </textPath>
                </text>
              </g>
            );
          })}
        </g>
      </svg>

      {layout.slots.map((slot) => {
        const site = sites[slot.index];
        if (!site) return null;
        const dimmed = hotSlot !== undefined && hotSlot.groupId !== slot.groupId;
        return (
          <button
            key={site.id}
            ref={(el) => {
              if (el) iconRefs.current.set(slot.index, el);
              else iconRefs.current.delete(slot.index);
            }}
            type="button"
            tabIndex={interactive ? 0 : -1}
            data-tray-bubble="true"
            data-testid={`wheel-site-${site.id}`}
            data-group={slot.groupId}
            disabled={Boolean(launchingSiteId)}
            aria-label={`${site.label} · ${shown.target}`}
            style={{
              width: slot.diameter,
              height: slot.diameter,
              visibility: "hidden",
              willChange: "transform",
            }}
            onPointerEnter={() => onHoverChange?.(true)}
            onPointerMove={(e) => {
              motionRef.current!.setPointer(toStage(e));
              wake();
            }}
            onPointerLeave={(e) => {
              if (rootRef.current?.contains(e.relatedTarget as Node | null)) return;
              motionRef.current!.setPointer(null);
              onHoverChange?.(false);
              wake();
            }}
            onFocus={(e) => {
              if (!e.currentTarget.matches(":focus-visible")) return;
              motionRef.current!.setFocus(slot.index);
              wake();
            }}
            onBlur={() => {
              motionRef.current!.setFocus(null);
              wake();
            }}
            onClick={() => {
              if (!onOpenSite || launchingSiteId) return;
              playBubbleSound({ kind: "click", settings, fromUserGesture: true });
              onOpenSite(site);
            }}
            className={cn(
              "absolute left-0 top-0 flex cursor-pointer select-none items-center justify-center rounded-full border border-border bg-card text-foreground shadow-soft outline-none transition-[opacity,border-color] duration-150",
              owner ? "pointer-events-auto" : "pointer-events-none",
              dimmed && "opacity-45",
              hotIndex === slot.index && "border-primary/60"
            )}
          >
            {launchingSiteId === site.id ? (
              <Spinner className="h-[56%] w-[56%] text-primary" />
            ) : (
              <QuickSiteIcon site={site} className="h-[56%] w-[56%]" />
            )}
          </button>
        );
      })}

      <button
        ref={hubRef}
        type="button"
        tabIndex={-1}
        data-tray-bubble="true"
        data-testid="quick-wheel-hub"
        aria-label={`收起 ${shown.name} 的快捷网站`}
        style={{ width: layout.hubDiameter, height: layout.hubDiameter, opacity: 0, willChange: "transform" }}
        onPointerEnter={() => onHoverChange?.(true)}
        onPointerLeave={(e) => {
          if (!rootRef.current?.contains(e.relatedTarget as Node | null)) onHoverChange?.(false);
        }}
        onClick={onHubClick}
        className={cn(
          "absolute left-0 top-0 z-20 cursor-pointer overflow-hidden rounded-full border-2 border-popover bg-popover ring-2 ring-primary",
          owner ? "pointer-events-auto" : "pointer-events-none"
        )}
      >
        {shown.avatarUrl ? (
          <img src={shown.avatarUrl} alt="" draggable={false} className="h-full w-full object-cover" />
        ) : (
          <span
            className="flex h-full w-full items-center justify-center text-sm font-semibold text-white"
            style={{ backgroundColor: shown.color || "#4f5bf0" }}
          >
            {shown.name.trim().slice(0, 1).toUpperCase() || "G"}
          </span>
        )}
      </button>

      {tooltip && hotSite && (
        <div
          data-testid="quick-wheel-tooltip"
          style={tooltip}
          className="absolute z-40 flex max-w-[220px] -translate-x-1/2 items-center gap-1 whitespace-nowrap rounded-md bg-foreground px-2 py-0.5 text-[11px] text-background"
        >
          <span className="font-semibold">{hotSite.label}</span>
          <span className="truncate opacity-70">{shown.target}</span>
        </div>
      )}
    </div>
  );
}
