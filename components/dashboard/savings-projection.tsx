import { buildLabels, type ProjectionScale } from "@/lib/utils/projection";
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
  /** The viewer's zone, so the first month label is their month, not the server's. */
  timeZone?: string;
}

/**
 * Server wrapper. Its only job is to pick the window and build its labels off
 * the viewer's clock so first paint is stable, then hand the numbers to the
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
  timeZone,
}: SavingsProjectionSectionProps) {
  return (
    <ProjectionExplorer
      // The slider seeds from this once; a new burn rate must reseed it.
      key={monthlyAvgSpend}
      savings={savings}
      monthlyIncome={monthlyIncome}
      incomeSchedule={incomeSchedule}
      monthlyAvgSpend={monthlyAvgSpend}
      scale={scale}
      // Labels for the longest range (2Y) on a monthly window; shorter
      // ranges read the first entries.
      monthLabels={buildLabels(
        scale.unit === "month" ? { ...scale, periods: 24 } : scale,
        new Date(),
        timeZone
      )}
      hasSpendingData={hasSpendingData}
      updatedAt={updatedAt}
      sample={sample}
    />
  );
}
