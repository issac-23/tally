import Link from "next/link";
import type { ReactNode } from "react";
import type { RunwayInfo, RunwayStatus } from "@/types";
import { formatCurrency } from "@/lib/utils/format";
import { DAYS_PER_MONTH, describeMonths } from "@/lib/utils/calendar";
import {
  MAX_RUNWAY_MONTHS,
  RUNWAY_THRESHOLDS,
  displayMonths,
} from "@/lib/utils/runway";
import { RollingNumber } from "@/components/ui/rolling-number";

/**
 * The runway status is the one thing this product exists to tell you, so the
 * four states carry their health colour on the label and, once it gets
 * tight, on the figure itself.
 */
const statusStyles: Record<
  RunwayStatus,
  { fg: string; label: string; alarm: boolean }
> = {
  green: { fg: "var(--color-status-green)", label: "Healthy", alarm: false },
  yellow: {
    fg: "var(--color-status-yellow)",
    label: "Watch closely",
    alarm: false,
  },
  orange: {
    fg: "var(--color-status-orange)",
    label: "Getting tight",
    alarm: true,
  },
  red: { fg: "var(--color-status-red)", label: "Critical", alarm: true },
};

/** One plain sentence naming what the status actually means for the user. */
export function statusMessage(runway: RunwayInfo): string {
  const over = runway.monthly_avg_spend - runway.monthly_budget_limit;

  switch (runway.status) {
    case "green":
      // Green also covers a long but finite runway, where spending is above
      // income and savings make up the difference.
      return isFinite(runway.months_remaining)
        ? "All clear for now: spending is above income, but savings cover the gap."
        : "All clear: you're spending less than you bring in.";
    case "yellow":
      return over > 0
        ? `You're ${formatCurrency(over)}/mo above a sustainable pace.`
        : "Comfortable, but the margin is thin.";
    case "orange":
      return over > 0
        ? `Spending is ${formatCurrency(over)}/mo more than you can keep up.`
        : "Savings are draining faster than they're replaced.";
    case "red":
      return "At this rate your savings run out within the month.";
  }
}

const figureSize = "text-[clamp(72px,22vw,148px)]";

/**
 * The answer the dashboard exists for, set as the largest thing on the page:
 * "8.4 months", or "Indefinite" when income covers spending.
 */
export function RunwayFigure({
  runway,
  hypothetical = false,
  children,
}: {
  runway: RunwayInfo;
  /** True while the pen is trying a spend that isn't the real one. */
  hypothetical?: boolean;
  /** The sentence under the figure. */
  children: ReactNode;
}) {
  const styles = statusStyles[runway.status];
  const finite = isFinite(runway.months_remaining);
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="label-mono label-bracket">
          {hypothetical ? "Runway, if you spent this" : "Runway"}
        </h1>
        <span
          className="label-mono inline-flex items-center gap-1.5"
          style={{ color: styles.fg }}
        >
          <span
            aria-hidden
            className="h-2 w-2 rounded-full"
            style={{ backgroundColor: styles.fg }}
          />
          {styles.label}
        </span>
      </div>

      <p
        className="font-display mt-1 font-extrabold leading-[0.85] tracking-[-0.01em]"
        style={{ color: styles.alarm ? styles.fg : "var(--color-foreground)" }}
      >
        {/* Keyed on finite or not, so only the switch to or from
            "Indefinite" crossfades; within a finite runway the number rolls. */}
        {finite ? (
          <span key="months" className="t-fade-in">
            <RollingNumber
              value={runway.months_remaining}
              format={(months) => {
                // "8.4 months" -> "8.4" set large with "months" beside it.
                // The unit follows where the roll is headed, not where it has
                // got to, so it can't flip between months and days mid-roll.
                if (runway.months_remaining >= MAX_RUNWAY_MONTHS) {
                  return (
                    <span className="text-[clamp(40px,12vw,80px)]">
                      Over 50 years
                    </span>
                  );
                }
                const [amount, unit] =
                  displayMonths(runway.months_remaining) < 1
                    ? describeMonths(
                        Math.min(months, 1 - 1 / DAYS_PER_MONTH / 2),
                        0,
                      ).split(" ")
                    : describeMonths(Math.max(months, 1), 0).split(" ");
                return (
                  <>
                    <span className={figureSize}>~{amount}</span>
                    <span className="ml-2 text-[clamp(28px,8vw,52px)] font-semibold">
                      {unit}
                    </span>
                  </>
                );
              }}
            />
          </span>
        ) : (
          <span key="indefinite" className={`t-fade-in ${figureSize}`}>
            Indefinite
          </span>
        )}
      </p>

      <div className="mt-3 max-w-xl text-base leading-relaxed text-[var(--color-foreground-muted)]">
        {children}
      </div>
      <div className="mt-3">
        <ThresholdScale />
      </div>
    </div>
  );
}

/** Healthy 6+ months · Watch 3–6 · ... — the scale the colour is read on. */
export function ThresholdScale() {
  return (
    <p className="font-mono text-xs uppercase tracking-[0.06em] text-[var(--color-foreground-muted)]">
      Healthy {RUNWAY_THRESHOLDS.GREEN_MIN}+ mo · Watch{" "}
      {RUNWAY_THRESHOLDS.YELLOW_MIN}–{RUNWAY_THRESHOLDS.GREEN_MIN} · Tight{" "}
      {RUNWAY_THRESHOLDS.ORANGE_MIN}–{RUNWAY_THRESHOLDS.YELLOW_MIN} · Critical
      under&nbsp;{RUNWAY_THRESHOLDS.ORANGE_MIN}
    </p>
  );
}

/**
 * Shown until there's spending to measure. Without a burn rate the maths
 * returns "infinite runway", but stating that as a healthy result is a claim
 * we haven't earned, so this asks for the input that gives a real answer.
 */
export function RunwayNeedsData({ runway }: { runway: RunwayInfo }) {
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-3">
        <h1 className="label-mono label-bracket">Runway</h1>
        <span className="label-mono">Needs data</span>
      </div>
      <p
        className={`font-display mt-1 font-extrabold leading-[0.85] ${figureSize}`}
      >
        Not yet
      </p>
      <p className="mt-3 max-w-xl text-base leading-relaxed text-[var(--color-foreground-muted)]">
        Log a few expenses and Tally will work out how long your savings last at
        that rate. Your sustainable budget is{" "}
        <span className="font-display text-lg text-[var(--color-foreground)]">
          {formatCurrency(runway.monthly_budget_limit)}/mo
        </span>
        .
      </p>
      <Link
        href="/transactions/new"
        className="btn-primary touch-target mt-4 px-4 py-2.5 text-sm"
      >
        Log your first expense
      </Link>
    </div>
  );
}
