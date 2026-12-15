"use client";

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import type { SavingsProjection } from "@/lib/utils/projection";
import { formatCurrencyCompact } from "@/lib/utils/format";

const HEIGHT = 260;
const M = { top: 20, right: 28, bottom: 30, left: 56 };

export interface PenProps {
  /** Monthly spend the trace is drawn for. */
  spend: number;
  ceiling: number;
  step: number;
  onSpendChange: (spend: number) => void;
  /** Spoken value: the spend and the runway it gives. */
  valueText: string;
}

interface RunwayProjectionProps {
  projection: SavingsProjection;
  /** Pre-computed labels indexed by point. Server-rendered. */
  monthLabels: string[];
  /** Top of the y-axis. Held at its drag-start value while the pen moves. */
  yMax: number;
  /** The real projection, drawn faintly while a different spend is tried. */
  baseline?: SavingsProjection | null;
  /** The projection at the recommended budget, drawn as a dashed ink rule. */
  budgetLine?: SavingsProjection | null;
  pen: PenProps;
  /** Plain-text reading of the chart for screen readers. */
  summary: string;
}

/**
 * The recorder: one pen-blue trace on the page's chart paper, an ink Today
 * line, and a red mark only where savings run out. Plain SVG so the pen at
 * the end of the trace can sit exactly on it.
 */
export function RunwayProjection({
  projection,
  monthLabels,
  yMax,
  baseline = null,
  budgetLine = null,
  pen,
  summary,
}: RunwayProjectionProps) {
  // Measure the parent so the SVG is drawn at real pixels and its text isn't
  // stretched by a viewBox.
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const drag = useRef<{ y: number; spend: number } | null>(null);
  // The axis top at the start of a drag, so the scale holds still under the
  // pointer; a trace that rises past it is clipped until release.
  const [heldMax, setHeldMax] = useState<number | null>(null);
  const top = heldMax ?? yMax;

  useEffect(() => {
    if (!ref.current) return;
    const update = () => {
      if (ref.current) setWidth(ref.current.clientWidth);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);

  const plotW = Math.max(0, width - M.left - M.right);
  const plotH = HEIGHT - M.top - M.bottom;
  const last = projection.points.length - 1;
  const x = (i: number) => M.left + (last > 0 ? (i / last) * plotW : 0);
  const y = (v: number) => M.top + (1 - Math.min(v, top) / top) * plotH;
  const path = (p: SavingsProjection) =>
    p.points.map((pt, i) => `${i ? "L" : "M"}${x(i)},${y(pt.balance)}`).join("");

  // The trace is pen blue up to the point savings reach zero and red after
  // it; a trace that never gets there stays blue.
  const cross = projection.depletionIndex;
  const blue =
    cross === null
      ? path(projection)
      : projection.points
          .filter((_, i) => i <= cross)
          .map((pt, i) => `${i ? "L" : "M"}${x(i)},${y(pt.balance)}`)
          .join("") + `L${x(cross)},${y(0)}`;
  const red =
    cross === null
      ? null
      : `M${x(cross)},${y(0)}` +
        projection.points
          .map((pt, i) => (i > cross ? `L${x(i)},${y(pt.balance)}` : ""))
          .join("");

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((k) => k * top);
  // Keep x labels at least ~64px apart; the first and last always show.
  const every = Math.max(1, Math.ceil(last / Math.max(1, plotW / 64)));
  const penX = x(last);
  const penY = y(projection.points[last]?.balance ?? 0);

  // Dollars of spend per pixel of drag. While the end of the trace is above
  // zero this keeps the pen under the pointer (the end balance falls by the
  // window's length in months for each dollar); the floor keeps the full
  // range within two chart heights when the window is short.
  const windowMonths = last * projection.periodMonths;
  const perPx = Math.max(
    top / (plotH * Math.max(windowMonths, 1)),
    pen.ceiling / (plotH * 2)
  );
  const set = (v: number) =>
    pen.onSpendChange(
      Math.min(pen.ceiling, Math.max(0, Math.round(v / pen.step) * pen.step))
    );

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, spend: pen.spend };
    setHeldMax(yMax);
  }
  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    // Down the paper is more spending, up is less.
    set(drag.current.spend + (e.clientY - drag.current.y) * perPx);
  }
  function onPointerEnd() {
    drag.current = null;
    setHeldMax(null);
  }
  // Up and down move the pen the way it looks: up is less spending. Left and
  // right, Home and End follow the value.
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const moves: Record<string, number> = {
      ArrowUp: -pen.step,
      ArrowLeft: -pen.step,
      ArrowDown: pen.step,
      ArrowRight: pen.step,
      PageUp: -pen.step * 10,
      PageDown: pen.step * 10,
    };
    if (e.key in moves) set(pen.spend + moves[e.key]);
    else if (e.key === "Home") set(0);
    else if (e.key === "End") set(pen.ceiling);
    else return;
    e.preventDefault();
  }

  return (
    <div ref={ref} className="relative w-full" style={{ height: HEIGHT }}>
      {width === 0 ? (
        <ChartSkeleton />
      ) : (
        <>
          <svg
            width={width}
            height={HEIGHT}
            role="img"
            aria-label={summary}
            className="block overflow-visible"
          >
            {ticks.map((t) => (
              <g key={t}>
                <line
                  x1={M.left}
                  x2={M.left + plotW}
                  y1={y(t)}
                  y2={y(t)}
                  stroke={t === 0 ? "var(--color-foreground)" : "var(--color-border)"}
                  strokeWidth={1}
                />
                <text
                  x={M.left - 8}
                  y={y(t)}
                  dy="0.32em"
                  textAnchor="end"
                  className="fill-[var(--color-foreground-muted)] font-mono text-[11px]"
                >
                  {formatCurrencyCompact(t)}
                </text>
              </g>
            ))}
            {projection.points.map((_, i) =>
              (i % every === 0 && x(last) - x(i) >= 56) || i === last ? (
                <text
                  key={i}
                  x={x(i)}
                  y={HEIGHT - 8}
                  textAnchor={i === 0 ? "start" : i === last ? "end" : "middle"}
                  className="fill-[var(--color-foreground-muted)] font-mono text-[11px] uppercase"
                >
                  {monthLabels[i] ?? ""}
                </text>
              ) : null
            )}

            {/* Today, in ink. There is no recorded history yet, so the trace
                starts here. */}
            <line
              x1={x(0)}
              x2={x(0)}
              y1={M.top - 8}
              y2={M.top + plotH}
              stroke="var(--color-foreground)"
              strokeWidth={1.5}
            />

            {baseline && (
              <path
                d={path(baseline)}
                fill="none"
                stroke="var(--color-foreground-subtle)"
                strokeWidth={1.5}
                strokeDasharray="2 4"
              />
            )}
            {budgetLine && (
              <g>
                <path
                  d={path(budgetLine)}
                  fill="none"
                  stroke="var(--color-foreground)"
                  strokeOpacity={0.55}
                  strokeWidth={1}
                  strokeDasharray="10 4 2 4"
                />
                <text
                  // A quarter of the way in: the rule reaches zero at a year by
                  // definition, where the label would sit on the axis.
                  x={x(Math.round(last / 4))}
                  y={y(budgetLine.points[Math.round(last / 4)]?.balance ?? 0) - 8}
                  textAnchor="middle"
                  className="fill-[var(--color-foreground-muted)] font-mono text-[10px] uppercase tracking-[0.08em]"
                >
                  At budget
                </text>
              </g>
            )}
            {/* The trace inks in from the Today line once, when the chart
                first mounts. A clip, not a dash offset, so the dashes show
                while it draws. Later re-renders (pen, range, theme) keep the
                same element and don't replay it. */}
            <g className="t-trace-draw">
            <path
              d={blue}
              fill="none"
              stroke="var(--color-brand)"
              strokeWidth={2.25}
              strokeDasharray="7 5"
              strokeLinejoin="round"
            />
            {red && (
              <path
                d={red}
                fill="none"
                stroke="var(--color-status-red)"
                strokeWidth={2.25}
                strokeDasharray="7 5"
              />
            )}

            {projection.depletionIndex !== null ? (
              <g>
                <circle
                  cx={x(projection.depletionIndex)}
                  cy={y(0)}
                  r={5}
                  fill="var(--color-status-red)"
                  stroke="var(--color-background)"
                  strokeWidth={2}
                />
                <text
                  x={x(projection.depletionIndex)}
                  y={y(0) - 12}
                  textAnchor={
                    projection.depletionIndex < last * 0.15
                      ? "start"
                      : projection.depletionIndex > last * 0.85
                        ? "end"
                        : "middle"
                  }
                  className="fill-[var(--color-status-red)] font-mono text-[11px] uppercase"
                >
                  Runs out here
                </text>
              </g>
            ) : (
              <text
                x={penX - 18}
                y={Math.max(M.top + 4, penY - 14)}
                textAnchor="end"
                className="fill-[var(--color-foreground-muted)] font-mono text-[11px] uppercase"
              >
                No end in sight
              </text>
            )}
            </g>
          </svg>

          {/* The pen. An HTML element over the SVG so it gets a real focus
              ring and a 44px hit area; touch-action none on it alone keeps
              the rest of the chart scrollable on a phone. */}
          <div
            role="slider"
            tabIndex={0}
            aria-label="Monthly spending to try"
            aria-orientation="vertical"
            aria-valuemin={0}
            aria-valuemax={pen.ceiling}
            aria-valuenow={Math.round(pen.spend)}
            aria-valuetext={pen.valueText}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerEnd}
            onPointerCancel={onPointerEnd}
            onKeyDown={onKeyDown}
            className="pen absolute flex h-11 w-11 -translate-x-1/2 -translate-y-1/2 cursor-ns-resize items-center justify-center rounded-full"
            style={{ left: penX, top: penY, touchAction: "none" }}
          >
            <span className="pen-dot block h-3.5 w-3.5 rounded-full bg-[var(--color-brand)] ring-4 ring-[var(--color-brand-subtle)]" />
          </div>
        </>
      )}
    </div>
  );
}

function ChartSkeleton() {
  return (
    <svg
      className="t-chart-skeleton absolute inset-0 h-full w-full"
      viewBox="0 0 600 260"
      preserveAspectRatio="none"
      aria-hidden
    >
      <path
        d="M56 52 C 180 66, 300 96, 572 150"
        fill="none"
        stroke="var(--color-border-strong)"
        strokeWidth="2"
        strokeDasharray="7 5"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

