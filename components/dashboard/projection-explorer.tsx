"use client";

import { useMemo, useState } from "react";
import { RotateCcw, TrendingDown } from "lucide-react";
import { RunwayProjection } from "@/components/charts/runway-projection";
import { formatCurrency } from "@/lib/utils/format";
import { calculateRunway } from "@/lib/utils/runway";
import {
  projectSavings,
  type ProjectionScale,
  type SavingsProjection,
} from "@/lib/utils/projection";
import {
  formatMonthSpan,
  runwayDelta,
  sliderCeiling,
  sliderStep,
  tightSpend,
} from "@/lib/utils/scenario";

interface ProjectionExplorerProps {
  savings: number;
  /** This month's income. Drives the slider range and the copy. */
  monthlyIncome: number;
  /**
   * Income for each month of the window. The projection walks this, so a
   * contract ending in month 4 bends the line — which the flat figure
   * above can't express.
   */
  incomeSchedule: number[];
  /** The real burn rate. The slider starts here and resets back to it. */
  monthlyAvgSpend: number;
  /**
   * Window and step, picked once on the server from the real projection and
   * held constant while the slider moves so the axis doesn't rescale.
   */
  scale: ProjectionScale;
  /** Pre-computed month labels, server-rendered so first paint is stable. */
  monthLabels: string[];
  hasSpendingData: boolean;
}

/**
 * "What if I spent less?" — the question the rest of the dashboard answers
 * only for today's numbers.
 *
 * All the maths is the same pure code the server uses (projectSavings,
 * calculateRunway), so dragging the slider is just re-running it with a
 * different spend figure. Nothing is persisted and nothing is fetched.
 */
export function ProjectionExplorer({
  savings,
  monthlyIncome,
  incomeSchedule,
  monthlyAvgSpend,
  scale,
  monthLabels,
  hasSpendingData,
}: ProjectionExplorerProps) {
  const [spend, setSpend] = useState(monthlyAvgSpend);

  const ceiling = useMemo(
    () => sliderCeiling(monthlyAvgSpend, monthlyIncome),
    [monthlyAvgSpend, monthlyIncome]
  );
  const step = useMemo(() => sliderStep(ceiling), [ceiling]);

  // Within half a step counts as "not moved", so the reset affordance and the
  // ghost line don't flicker on a rounding artefact.
  const isExploring = Math.abs(spend - monthlyAvgSpend) > step / 2;

  const baseRunway = calculateRunway(savings, monthlyIncome, monthlyAvgSpend);
  const baseProjection = projectSavings(
    savings,
    incomeSchedule,
    monthlyAvgSpend,
    scale
  );

  const runway = isExploring
    ? calculateRunway(savings, monthlyIncome, spend)
    : baseRunway;
  const projection = isExploring
    ? projectSavings(savings, incomeSchedule, spend, scale)
    : baseProjection;

  const delta = runwayDelta(
    baseRunway.months_remaining,
    runway.months_remaining
  );
  const spendDiff = spend - monthlyAvgSpend;
  const tight = Math.min(
    ceiling,
    Math.round(tightSpend(savings, monthlyIncome, monthlyAvgSpend) / step) * step
  );

  return (
    <section className="rounded border border-[var(--color-border)] bg-[var(--color-surface-raised)] p-4 sm:p-6">
      <div className="mb-2 flex flex-col gap-2 sm:flex-row sm:items-baseline sm:justify-between">
        <h2 className="font-display text-h1 text-[var(--color-foreground)]">
          Savings projection
        </h2>
        {hasSpendingData || isExploring ? (
          <Caption projection={projection} />
        ) : (
          <span className="text-xs font-medium uppercase tracking-widest text-[var(--color-foreground-muted)]">
            Needs spending data
          </span>
        )}
      </div>

      <p className="mb-4 text-xs text-[var(--color-foreground-muted)]">
        {isExploring ? (
          <>
            Hypothetical: {formatCurrency(monthlyIncome)}/mo income and{" "}
            {formatCurrency(spend)}/mo spending. The faint line is where you
            actually stand.
          </>
        ) : hasSpendingData ? (
          <>
            Based on {formatCurrency(monthlyIncome)}/mo income and{" "}
            {formatCurrency(monthlyAvgSpend)}/mo average spending.
          </>
        ) : (
          <>
            Assumes {formatCurrency(monthlyIncome)}/mo income and no spending
            yet — log expenses to see a real curve.
          </>
        )}
      </p>

      <RunwayProjection
        projection={projection}
        monthLabels={monthLabels}
        baseline={isExploring ? baseProjection : null}
        lineColor={
          projection.depletionMonth !== null
            ? "var(--color-status-red)"
            : "var(--color-status-green)"
        }
      />

      <div className="border-t border-[var(--color-border)] pt-4">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <label
            htmlFor="what-if-spend"
            className="text-xs font-medium uppercase tracking-widest text-[var(--color-foreground-muted)]"
          >
            What if I spent
          </label>
          <div className="flex items-center gap-1">
            {spend !== tight && (
              <button
                type="button"
                onClick={() => setSpend(tight)}
                title="Jump to a spending level that leaves about two months of savings"
                className="touch-target inline-flex items-center gap-1.5 rounded px-2 text-xs font-medium text-[var(--color-foreground-muted)] transition-colors hover:bg-[var(--color-surface)] hover:text-[var(--color-foreground)]"
              >
                <TrendingDown size={12} aria-hidden />
                Try tighter spending
              </button>
            )}
            {isExploring && (
              <button
                type="button"
                onClick={() => setSpend(monthlyAvgSpend)}
                className="touch-target inline-flex items-center gap-1.5 rounded px-2 text-xs font-medium text-[var(--color-foreground-muted)] transition-colors hover:bg-[var(--color-surface)] hover:text-[var(--color-foreground)]"
              >
                <RotateCcw size={12} aria-hidden />
                Reset
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <p className="text-2xl font-bold tabular-nums text-[var(--color-foreground)]">
            {/* Untouched, show the real figure. A range input snaps its value
                to the step, so `spend` starts a few dollars off the true burn
                rate and would disagree with the runway card. */}
            {formatCurrency(isExploring ? spend : monthlyAvgSpend, {
              showCents: false,
            })}
            <span className="ml-1 text-sm font-normal text-[var(--color-foreground-muted)]">
              /mo
            </span>
          </p>
          {isExploring && (
            <span
              className="text-sm font-medium tabular-nums"
              style={{
                color:
                  spendDiff < 0
                    ? "var(--color-status-green)"
                    : "var(--color-status-red)",
              }}
            >
              {spendDiff < 0 ? "−" : "+"}
              {formatCurrency(Math.abs(spendDiff), { showCents: false })}
            </span>
          )}
        </div>

        <input
          id="what-if-spend"
          type="range"
          min={0}
          max={ceiling}
          step={step}
          value={spend}
          onChange={(e) => setSpend(Number(e.target.value))}
          aria-describedby="what-if-result"
          className="mt-3 w-full"
        />
        <div
          className="mt-1 flex justify-between text-[10px] uppercase tracking-widest text-[var(--color-foreground-muted)]"
          aria-hidden
        >
          <span>{formatCurrency(0, { showCents: false })}</span>
          <span>{formatCurrency(ceiling, { showCents: false })}</span>
        </div>

        {/* aria-live so a screen reader hears the outcome, not just the value */}
        <p
          id="what-if-result"
          aria-live="polite"
          className="mt-3 text-sm leading-relaxed text-[var(--color-foreground-muted)]"
        >
          {!hasSpendingData && !isExploring ? (
            <>Drag to see how a spending habit would shape your runway.</>
          ) : (
            <>
              {/* Keyed on the label so the sentence fades in when the runway
                  changes, not on every pixel of the drag. */}
              <span
                key={runway.label}
                className="t-fade-in font-medium text-[var(--color-foreground)]"
              >
                {runway.label}
              </span>
              {delta.kind === "gain" && (
                <>
                  {" — "}
                  <span className="font-medium text-[var(--color-status-green)]">
                    {formatMonthSpan(delta.months)} longer
                  </span>{" "}
                  than your current pace.
                </>
              )}
              {delta.kind === "loss" && (
                <>
                  {" — "}
                  <span className="font-medium text-[var(--color-status-red)]">
                    {formatMonthSpan(delta.months)} shorter
                  </span>{" "}
                  than your current pace.
                </>
              )}
              {delta.kind === "becomes-indefinite" && (
                <>
                  {" — "}you&apos;d be saving rather than drawing down.
                </>
              )}
              {delta.kind === "loses-indefinite" && (
                <>
                  {" — "}you&apos;d start drawing down instead of saving.
                </>
              )}
              {delta.kind === "both-indefinite" && isExploring && (
                <>
                  {" — "}
                  <span
                    className="font-medium"
                    style={{
                      color:
                        spendDiff < 0
                          ? "var(--color-status-green)"
                          : "var(--color-status-red)",
                    }}
                  >
                    {formatCurrency(Math.abs(spendDiff), { showCents: false })}
                    /mo {spendDiff < 0 ? "more" : "less"}
                  </span>{" "}
                  into savings than your current pace.
                </>
              )}
              {(delta.kind === "same" || delta.kind === "both-indefinite") &&
                !isExploring && <> at your current pace.</>}
            </>
          )}
        </p>
      </div>
    </section>
  );
}

function Caption({ projection }: { projection: SavingsProjection }) {
  if (projection.depletionMonth !== null) {
    // Days once it's under a month, so this doesn't read "~0.6 months" next
    // to a runway card already saying "18 days left".
    return (
      <span className="text-xs font-medium uppercase tracking-widest text-[var(--color-status-red)]">
        Depletes in ~{formatMonthSpan(projection.depletionMonth)}
      </span>
    );
  }
  // Not just this month's net: income that stops partway through the window
  // can leave you saving today and lower in a year, and the badge shouldn't
  // contradict a line that visibly turns down.
  if (projection.isDepleting) {
    return (
      <span className="text-xs font-medium uppercase tracking-widest text-[var(--color-status-orange)]">
        Savings fall later on
      </span>
    );
  }
  if (projection.monthlyNet > 0) {
    return (
      <span className="text-xs font-medium uppercase tracking-widest text-[var(--color-status-green)]">
        On track to keep saving
      </span>
    );
  }
  return (
    <span className="text-xs font-medium uppercase tracking-widest text-[var(--color-foreground-muted)]">
      Holding steady
    </span>
  );
}
