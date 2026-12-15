import {
  DAYS_PER_MONTH,
  addDays,
  formatDayKey,
  today,
} from "@/lib/utils/calendar";
import type { ProjectionScale } from "@/lib/utils/projection";
import { ProjectionExplorer } from "@/components/dashboard/projection-explorer";

interface SavingsProjectionSectionProps {
  /** Picked from the real projection by the financial picture. */
  scale: ProjectionScale;
  savings: number;
  monthlyIncome: number;
  incomeSchedule: number[];
  monthlyAvgSpend: number;
  /** See RunwayFigure — no spending logged means no honest projection. */
  hasSpendingData?: boolean;
  /** Clock time the figures were worked out, already in the viewer's zone. */
  updatedAt: string;
  /** Demo data: the stamp says so instead of claiming an update. */
  sample?: boolean;
}

/**
 * Server wrapper. Its only job is to pick the window and build its labels off
 * the server's clock so first paint is stable, then hand the numbers to the
 * client explorer — which owns the card, because everything in it (the
 * caption included) has to move with the pen.
 *
 * The scale is chosen once, from the real projection, and then held while the
 * slider moves. Re-picking it per drag would rescale the x-axis underneath
 * the ghost line and make the two impossible to compare.
 */
export function SavingsProjectionSection({
  scale,
  savings,
  monthlyIncome,
  incomeSchedule,
  monthlyAvgSpend,
  hasSpendingData = true,
  updatedAt,
  sample = false,
}: SavingsProjectionSectionProps) {
  return (
    <ProjectionExplorer
      savings={savings}
      monthlyIncome={monthlyIncome}
      incomeSchedule={incomeSchedule}
      monthlyAvgSpend={monthlyAvgSpend}
      scale={scale}
      // Labels for the longest range (2Y) on a monthly window; shorter
      // ranges read the first entries.
      monthLabels={buildLabels(
        scale.unit === "month" ? { ...scale, periods: 24 } : scale
      )}
      hasSpendingData={hasSpendingData}
      updatedAt={updatedAt}
      sample={sample}
    />
  );
}

/**
 * "Today, May, Jun, Jul..." for a monthly window, "Today, Oct 3, Oct 6..." for the
 * finer ones. Server-rendered so the labels are stable on first paint.
 */
function buildLabels(scale: ProjectionScale): string[] {
  const todayKey = today();
  const [year, month] = todayKey.split("-").map(Number);
  const labels = ["Today"];

  for (let i = 1; i <= scale.periods; i++) {
    if (scale.unit === "month") {
      // First of the month i months on; Date.UTC rolls the year over.
      const first = new Date(Date.UTC(year, month - 1 + i, 1))
        .toISOString()
        .slice(0, 10);
      // Past the first year, labels carry the year so a 2Y range doesn't
      // show two "Dec"s.
      labels.push(
        formatDayKey(first, {
          month: "short",
          year: i > 12 ? "2-digit" : undefined,
        })
      );
      continue;
    }
    // Step in whole days off today rather than adding months, so a window
    // that starts on the 31st doesn't roll into the month after next.
    labels.push(
      formatDayKey(
        addDays(todayKey, Math.round(i * scale.periodMonths * DAYS_PER_MONTH))
      )
    );
  }

  return labels;
}
