import { describeMonths } from "./calendar";
import type { RunwayInfo, RunwayStatus } from "@/types";

/**
 * Months of runway thresholds.
 * Adjust these and the whole app's color logic moves with it.
 */
export const RUNWAY_THRESHOLDS = {
  GREEN_MIN: 6, // 6+ months → green
  YELLOW_MIN: 3, // 3-6 months → yellow
  ORANGE_MIN: 1, // 1-3 months → orange
  // < 1 month → red
} as const;

/**
 * How many months we want savings to last as a baseline.
 * Used to compute a "sustainable" monthly budget limit.
 */
const TARGET_RUNWAY_MONTHS = 12;

/** Past 50 years the figure means nothing; a deficit this slow is shown as "Over 50 years". */
export const MAX_RUNWAY_MONTHS = 600;

/** The one-decimal figure the label shows; status and days-vs-months follow it. */
export function displayMonths(months: number): number {
  return Math.round(months * 10) / 10;
}

/**
 * Determine the status color based on months remaining.
 */
export function runwayStatus(monthsRemaining: number): RunwayStatus {
  if (monthsRemaining >= RUNWAY_THRESHOLDS.GREEN_MIN) return "green";
  if (monthsRemaining >= RUNWAY_THRESHOLDS.YELLOW_MIN) return "yellow";
  if (monthsRemaining >= RUNWAY_THRESHOLDS.ORANGE_MIN) return "orange";
  return "red";
}

/**
 * Human-readable label for the runway.
 */
export function runwayLabel(monthsRemaining: number): string {
  if (!isFinite(monthsRemaining)) return "Indefinite";
  if (monthsRemaining >= MAX_RUNWAY_MONTHS) return "Over 50 years";
  return `~${describeMonths(monthsRemaining, 0)} left`;
}

/**
 * Recommended sustainable monthly spending limit.
 *
 * Formula: salary + (savings / TARGET_RUNWAY_MONTHS)
 * Meaning: if you spend up to this each month, your savings will last
 * at least TARGET_RUNWAY_MONTHS months even with no other changes.
 */
export function monthlyBudgetLimit(
  savingsBalance: number,
  monthlySalary: number,
): number {
  return monthlySalary + savingsBalance / TARGET_RUNWAY_MONTHS;
}

/**
 * Core runway calculation.
 *
 * - If net cash flow is non-negative (earning ≥ spending) → infinite runway
 * - Otherwise → savings divided by monthly burn rate
 */
export function calculateRunway(
  savingsBalance: number,
  monthlySalary: number,
  monthlyAvgSpend: number,
): RunwayInfo {
  // Round to cents so float noise in a summed burn rate can't fake a deficit.
  const burnRate = -Math.round((monthlySalary - monthlyAvgSpend) * 100) / 100; // positive when overspending

  const monthsRemaining =
    burnRate <= 0 || savingsBalance <= 0
      ? burnRate <= 0
        ? Infinity
        : 0
      : savingsBalance / burnRate;

  // A real deficit stays finite at the cap, so it never reads as a surplus.
  const months = isFinite(monthsRemaining)
    ? Math.min(monthsRemaining, MAX_RUNWAY_MONTHS)
    : monthsRemaining;
  const shown = displayMonths(months);

  return {
    months_remaining: months,
    status: runwayStatus(shown),
    label: runwayLabel(shown >= 1 ? shown : months),
    monthly_budget_limit: monthlyBudgetLimit(savingsBalance, monthlySalary),
    monthly_avg_spend: monthlyAvgSpend,
  };
}
