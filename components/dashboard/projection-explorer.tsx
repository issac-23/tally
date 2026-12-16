"use client";

import { useMemo, useState } from "react";
import { RotateCcw, TrendingDown, TrendingUp } from "lucide-react";
import { RunwayProjection } from "@/components/charts/runway-projection";
import { formatCurrency } from "@/lib/utils/format";
import { RollingNumber } from "@/components/ui/rolling-number";
import { calculateRunway } from "@/lib/utils/runway";
import {
  projectSavings,
  type ProjectionScale,
  type SavingsProjection,
} from "@/lib/utils/projection";
import {
  RunwayFigure,
  RunwayNeedsData,
  statusMessage,
} from "@/components/dashboard/runway-card";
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
  updatedAt: string;
  sample: boolean;
}

/**
 * "What if I spent less?" — the question the rest of the dashboard answers
 * only for today's numbers.
 *
 * All the maths is the same pure code the server uses (projectSavings,
 * calculateRunway), so dragging the pen is just re-running it with a
 * different spend figure. Nothing is persisted and nothing is fetched. It
 * owns the runway figure as well as the chart, because both move with it.
 */
const RANGES = [
  [6, "6M"],
  [12, "1Y"],
  [24, "2Y"],
] as const;

export function ProjectionExplorer({
  savings,
  monthlyIncome,
  incomeSchedule,
  monthlyAvgSpend,
  scale,
  monthLabels,
  hasSpendingData,
  updatedAt,
  sample,
}: ProjectionExplorerProps) {
  const [spend, setSpend] = useState(monthlyAvgSpend);
  // 6M / 1Y / 2Y on a monthly window. Short runways get a day or week step
  // chosen on the server, and the range row isn't offered for those.
  const [horizon, setHorizon] = useState(
    RANGES.some(([months]) => months === scale.periods) ? scale.periods : 12,
  );
  const view = scale.unit === "month" ? { ...scale, periods: horizon } : scale;

  const ceiling = useMemo(
    () => sliderCeiling(monthlyAvgSpend, monthlyIncome),
    [monthlyAvgSpend, monthlyIncome]
  );
  const step = useMemo(() => sliderStep(ceiling), [ceiling]);

  // Within half a step counts as "not moved", so the reset affordance and the
  // ghost line don't flicker on a rounding artefact.
  const isExploring = Math.abs(spend - monthlyAvgSpend) > step / 2;

  const baseRunway = calculateRunway(savings, incomeSchedule, monthlyAvgSpend);
  const baseProjection = projectSavings(
    savings,
    incomeSchedule,
    monthlyAvgSpend,
    view
  );

  const runway = isExploring
    ? calculateRunway(savings, incomeSchedule, spend)
    : baseRunway;
  const projection = isExploring
    ? projectSavings(savings, incomeSchedule, spend, view)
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

  // Room above both lines, rounded to a readable axis top. The chart holds
  // this still for the length of a drag so the axis doesn't move under it.
  const top =
    Math.max(
      1,
      ...baseProjection.points.map((p) => p.balance),
      ...projection.points.map((p) => p.balance)
    ) * 1.1;
  const magnitude = 10 ** Math.floor(Math.log10(top));
  const yMax =
    ([1, 2, 2.5, 5, 10].find((m) => m * magnitude >= top) ?? 10) * magnitude;

  const budgetLine = projectSavings(
    savings,
    incomeSchedule,
    baseRunway.monthly_budget_limit,
    view
  );

  const monthlyNet = monthlyIncome - (isExploring ? spend : monthlyAvgSpend);
  const spendText = formatCurrency(isExploring ? spend : monthlyAvgSpend, {
    showCents: false,
  });
  const lastIndex = projection.points.length - 1;
  const summary =
    `Savings projection: ${formatCurrency(projection.points[0].balance, { showCents: false })} today, ` +
    `${formatCurrency(projection.points[lastIndex].balance, { showCents: false })} by ${monthLabels[lastIndex] ?? "the end"}.` +
    (projection.depletionMonth !== null
      ? ` Savings run out in about ${formatMonthSpan(projection.depletionMonth)}.`
      : "");

  return (
    <section className="space-y-6">
      {!hasSpendingData && !isExploring ? (
        <RunwayNeedsData runway={runway} />
      ) : (
        <RunwayFigure runway={runway} hypothetical={isExploring}>
          {isExploring ? (
            <p>
              At{" "}
              <span className="tabular-nums">
                <RollingNumber
                  value={spend}
                  format={(v) => formatCurrency(v, { showCents: false })}
                />
              </span>
              /mo instead of{" "}
              {formatCurrency(monthlyAvgSpend, { showCents: false })}/mo
              <DeltaText delta={delta} spendDiff={spendDiff} />. Nothing is
              saved.
            </p>
          ) : (
            <p>{statusMessage(runway)}</p>
          )}
        </RunwayFigure>
      )}
      {(hasSpendingData || isExploring) && (
        <p className="label-mono -mt-3">
          {sample
            ? `Sample data, worked out ${updatedAt}`
            : `Updated ${updatedAt}`}
        </p>
      )}

      <div className="border-t border-[var(--color-foreground)] pt-3">
        <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 className="font-display text-h1 text-[var(--color-foreground)]">
            Savings projection
          </h2>
          {hasSpendingData || isExploring ? (
            <Caption projection={projection} />
          ) : (
            <span className="label-mono">Needs spending data</span>
          )}
        </div>
        <dl className="my-2 flex flex-wrap gap-x-8 gap-y-2">
          <Stat label="Savings" value={formatCurrency(savings, { showCents: false })} />
          <Stat label="Income" value={`${formatCurrency(monthlyIncome, { showCents: false })}/mo`} />
          <Stat
            label={isExploring ? "Spending, tried" : "Spending"}
            value={hasSpendingData || isExploring ? `${spendText}/mo` : "None yet"}
          />
          {(hasSpendingData || isExploring) && (
            <Stat
              label="Net"
              value={`${monthlyNet < 0 ? "−" : "+"}${formatCurrency(Math.abs(monthlyNet), { showCents: false })}/mo`}
            />
          )}
        </dl>
        <p className="text-sm text-[var(--color-foreground-muted)]">
          {isExploring && "The faint line is where you actually stand. "}The dash-dot rule is the recommended budget.
        </p>

        <RunwayProjection
          projection={projection}
          monthLabels={monthLabels}
          yMax={yMax}
          baseline={isExploring ? baseProjection : null}
          budgetLine={budgetLine}
          summary={summary}
          pen={{
            spend: isExploring ? spend : monthlyAvgSpend,
            ceiling,
            step,
            onSpendChange: setSpend,
            valueText: `${spendText} a month: ${runway.label}`,
          }}
        />

        {scale.unit === "month" && (
          <div
            role="group"
            aria-label="Projection range"
            className="mt-1 flex items-center gap-1 pl-[52px]"
          >
            {RANGES.map(([months, label]) => (
              <button
                key={months}
                type="button"
                aria-pressed={horizon === months}
                onClick={() => setHorizon(months)}
                className={`touch-target inline-flex h-8 min-w-11 items-center justify-center rounded px-2 font-mono text-xs uppercase tracking-[0.08em] transition-colors ${
                  horizon === months
                    ? "bg-[var(--color-foreground)] text-[var(--color-background)]"
                    : "text-[var(--color-foreground-muted)] hover:text-[var(--color-foreground)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p className="text-sm text-[var(--color-foreground-muted)]">
            Drag the pen at the end of the line, or focus it and use the arrow
            keys, to try a different monthly spend.
          </p>
          <div className="flex items-center gap-1">
            {spend !== tight && (
              <button
                type="button"
                onClick={() => setSpend(tight)}
                title="Jump to a spending level that leaves about two months of savings"
                className="touch-target inline-flex items-center gap-1.5 rounded px-2 text-sm font-medium text-[var(--color-foreground-muted)] transition-colors hover:bg-[var(--color-surface)] hover:text-[var(--color-foreground)]"
              >
                {tight > spend ? (
                  <TrendingUp size={14} aria-hidden />
                ) : (
                  <TrendingDown size={14} aria-hidden />
                )}
                {tight > spend ? "Try higher spending" : "Try lower spending"}
              </button>
            )}
            {isExploring && (
              <button
                type="button"
                onClick={() => setSpend(monthlyAvgSpend)}
                className="touch-target inline-flex items-center gap-1.5 rounded px-2 text-sm font-medium text-[var(--color-foreground)] transition-colors hover:bg-[var(--color-surface)]"
              >
                <RotateCcw size={14} aria-hidden />
                Reset
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

/** " — 2.1 months longer than your current pace", or nothing. */
function DeltaText({
  delta,
  spendDiff,
}: {
  delta: ReturnType<typeof runwayDelta>;
  spendDiff: number;
}) {
  switch (delta.kind) {
    case "gain":
      return (
        <>
          , your savings last{" "}
          <span className="font-medium text-[var(--color-status-green)]">
            {formatMonthSpan(delta.months)} longer
          </span>
        </>
      );
    case "loss":
      return (
        <>
          , your savings run out{" "}
          <span className="font-medium text-[var(--color-status-red)]">
            {formatMonthSpan(delta.months)} sooner
          </span>
        </>
      );
    case "becomes-indefinite":
      return <>, you&apos;d be saving rather than drawing down</>;
    case "loses-indefinite":
      return <>, you&apos;d start drawing down instead of saving</>;
    case "both-indefinite":
      return (
        <>
          , you&apos;d put{" "}
          <span
            className="font-medium"
            style={{
              color:
                spendDiff < 0
                  ? "var(--color-status-green)"
                  : "var(--color-status-red)",
            }}
          >
            {formatCurrency(Math.abs(spendDiff), { showCents: false })}/mo{" "}
            {spendDiff < 0 ? "more" : "less"}
          </span>{" "}
          into savings
        </>
      );
    case "same":
      return null;
  }
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="label-mono">{label}</dt>
      <dd className="font-display text-lg tabular-nums text-[var(--color-foreground)]">
        {value}
      </dd>
    </div>
  );
}

function Caption({ projection }: { projection: SavingsProjection }) {
  if (projection.depletionMonth !== null) {
    // Days once it's under a month, so this doesn't read "~0.6 months" next
    // to a runway card already saying "18 days left".
    return (
      <span className="label-mono" style={{ color: "var(--color-status-red)" }}>
        Depletes in ~{formatMonthSpan(projection.depletionMonth)}
      </span>
    );
  }
  // Not just this month's net: income that stops partway through the window
  // can leave you saving today and lower in a year, and the badge shouldn't
  // contradict a line that visibly turns down.
  if (projection.isDepleting) {
    return (
      <span className="label-mono" style={{ color: "var(--color-status-orange)" }}>
        Savings fall later on
      </span>
    );
  }
  if (projection.monthlyNet > 0) {
    return (
      <span className="label-mono" style={{ color: "var(--color-status-green)" }}>
        On track to keep saving
      </span>
    );
  }
  return (
    <span className="label-mono">
      Holding steady
    </span>
  );
}
