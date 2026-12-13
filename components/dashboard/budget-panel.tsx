import { AlertTriangle } from "lucide-react";
import type { BudgetUsage } from "@/lib/utils/budgets";
import { formatCurrency } from "@/lib/utils/format";
import { CategoryIcon } from "@/components/ui/category-icon";

const BAR_COLOR = {
  ok: "var(--color-status-green)",
  warning: "var(--color-status-yellow)",
  over: "var(--color-status-red)",
} as const;

function statusText(b: BudgetUsage): string | null {
  if (b.level === "over") return `Over budget by ${formatCurrency(b.spent - b.budget)}`;
  if (b.level === "warning") return `Near budget (${Math.round(b.ratio * 100)}%)`;
  return null;
}

export function BudgetPanel({ budgets }: { budgets: BudgetUsage[] }) {
  if (budgets.length === 0) return null;
  const flagged = budgets.filter((b) => b.level !== "ok").length;

  return (
    <section className="rounded border border-[var(--color-border)] bg-[var(--color-surface-raised)] p-4 sm:p-6">
      <h2 className="mb-4 font-display text-h1 text-[var(--color-foreground)]">
        Monthly budgets
      </h2>

      {flagged > 0 && (
        <p
          role="status"
          className="mb-5 flex items-center gap-2 rounded bg-[var(--color-status-orange-bg)] px-3 py-2 text-sm font-medium text-[var(--color-status-orange)]"
        >
          <AlertTriangle size={16} className="shrink-0" aria-hidden />
          {flagged === 1
            ? "1 category is near or over its monthly budget"
            : `${flagged} categories are near or over their monthly budget`}
        </p>
      )}

      <ul className="space-y-4">
        {budgets.map((b) => {
          const status = statusText(b);
          const percent = Math.min(100, Math.round(b.ratio * 100));
          return (
            <li key={b.categoryId} className="space-y-1.5">
              <div className="flex items-center gap-2.5 text-sm">
                <span className="shrink-0" style={{ color: b.color }}>
                  <CategoryIcon name={b.icon} size={14} />
                </span>
                <span className="min-w-0 flex-1 truncate text-[var(--color-foreground)]">
                  {b.name}
                </span>
                <span className="shrink-0 tabular-nums text-[var(--color-foreground-muted)]">
                  {formatCurrency(b.spent)} of {formatCurrency(b.budget)}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label={`${b.name} budget used`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                aria-valuetext={`${formatCurrency(b.spent)} of ${formatCurrency(b.budget)}${status ? `, ${status}` : ""}`}
                className="h-1.5 overflow-hidden bg-[var(--color-surface)]"
              >
                <div
                  className="h-full"
                  style={{ width: `${percent}%`, backgroundColor: BAR_COLOR[b.level] }}
                />
              </div>
              {status && (
                <p
                  className={`text-xs font-medium ${
                    b.level === "over"
                      ? "text-[var(--color-status-red)]"
                      : "text-[var(--color-status-orange)]"
                  }`}
                >
                  {status}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
