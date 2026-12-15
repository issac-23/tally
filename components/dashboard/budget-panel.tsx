import { AlertTriangle } from "lucide-react";
import type { BudgetUsage } from "@/lib/utils/budgets";
import { formatCurrency } from "@/lib/utils/format";
import { CategoryIcon } from "@/components/ui/category-icon";

const COLS =
  "grid grid-cols-[minmax(0,1fr)_auto_auto_auto] gap-x-3 sm:gap-x-6";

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

      {/* Only categories that have a budget are listed, so every row has
          real Budgeted and Balance figures. This calendar month. */}
      <div role="table" aria-label="Monthly budgets" className="text-sm">
        <div
          role="row"
          className={`${COLS} border-b border-[var(--color-border)] pb-2 font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--color-foreground-muted)]`}
        >
          <span role="columnheader">Category</span>
          <span role="columnheader" className="text-right">Budgeted</span>
          <span role="columnheader" className="text-right">Spent</span>
          <span role="columnheader" className="text-right">Balance</span>
        </div>
        {budgets.map((b) => {
          const status = statusText(b);
          const percent = Math.min(100, Math.round(b.ratio * 100));
          const balance = b.budget - b.spent;
          return (
            <div key={b.categoryId} role="row" className="border-b border-[var(--color-border)] py-2.5">
              <div className={`${COLS} items-center`}>
                <span role="cell" className="flex min-w-0 items-center gap-2.5">
                  <span className="shrink-0" style={{ color: b.color }}>
                    <CategoryIcon name={b.icon} size={14} />
                  </span>
                  <span className="truncate text-[var(--color-foreground)]">{b.name}</span>
                </span>
                <span role="cell" className="text-right tabular-nums text-[var(--color-foreground-muted)]">
                  {formatCurrency(b.budget)}
                </span>
                <span role="cell" className="text-right tabular-nums text-[var(--color-foreground)]">
                  {formatCurrency(b.spent)}
                </span>
                <span
                  role="cell"
                  className="text-right tabular-nums"
                  style={{
                    color: balance < 0 ? "var(--color-status-red)" : "var(--color-foreground)",
                  }}
                >
                  {balance < 0 ? "−" : ""}
                  {formatCurrency(Math.abs(balance))}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label={`${b.name} budget used`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                aria-valuetext={`${formatCurrency(b.spent)} of ${formatCurrency(b.budget)}${status ? `, ${status}` : ""}`}
                className="mt-1.5 h-0.5 bg-[var(--color-surface)]"
              >
                <div
                  className="h-full"
                  style={{
                    width: `${percent}%`,
                    backgroundColor:
                      b.level === "over"
                        ? "var(--color-status-red)"
                        : "var(--color-foreground-muted)",
                  }}
                />
              </div>
              {status && (
                <p
                  className={`mt-1 text-xs font-medium ${
                    b.level === "over"
                      ? "text-[var(--color-status-red)]"
                      : "text-[var(--color-status-orange)]"
                  }`}
                >
                  {status}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
