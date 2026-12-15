import { AlertTriangle } from "lucide-react";
import type { BudgetUsage } from "@/lib/utils/budgets";
import { formatCurrency } from "@/lib/utils/format";
import { CategoryIcon } from "@/components/ui/category-icon";

const NUM = "pl-3 text-right tabular-nums sm:pl-6";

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
      <table aria-label="Monthly budgets" className="w-full text-sm">
        <thead>
          <tr className="border-b border-[var(--color-border)] font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--color-foreground-muted)]">
            <th scope="col" className="pb-2 text-left font-normal">Category</th>
            <th scope="col" className="pb-2 pl-3 text-right font-normal sm:pl-6">Budgeted</th>
            <th scope="col" className="pb-2 pl-3 text-right font-normal sm:pl-6">Spent</th>
            <th scope="col" className="pb-2 pl-3 text-right font-normal sm:pl-6">Balance</th>
          </tr>
        </thead>
        {budgets.map((b) => {
          const status = statusText(b);
          const percent = Math.min(100, Math.round(b.ratio * 100));
          const balance = b.budget - b.spent;
          // One tbody per budget: its figures row, then a row for the bar and
          // status line, which span the table.
          return (
            <tbody key={b.categoryId} className="border-b border-[var(--color-border)]">
              <tr>
                <th scope="row" className="max-w-0 pt-2.5 text-left font-normal">
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span className="shrink-0" style={{ color: b.color }}>
                      <CategoryIcon name={b.icon} size={14} />
                    </span>
                    <span className="truncate text-[var(--color-foreground)]">{b.name}</span>
                  </span>
                </th>
                <td className={`${NUM} pt-2.5 text-[var(--color-foreground-muted)]`}>
                  {formatCurrency(b.budget)}
                </td>
                <td className={`${NUM} pt-2.5 text-[var(--color-foreground)]`}>
                  {formatCurrency(b.spent)}
                </td>
                <td
                  className={`${NUM} pt-2.5`}
                  style={{
                    color: balance < 0 ? "var(--color-status-red)" : "var(--color-foreground)",
                  }}
                >
                  {balance < 0 ? "−" : ""}
                  {formatCurrency(Math.abs(balance))}
                </td>
              </tr>
              <tr>
                <td colSpan={4} className="pb-2.5 pt-1.5">
                  <div
                    role="progressbar"
                    aria-label={`${b.name} budget used`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={percent}
                    aria-valuetext={`${formatCurrency(b.spent)} of ${formatCurrency(b.budget)}${status ? `, ${status}` : ""}`}
                    className="h-0.5 bg-[var(--color-surface)]"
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
                </td>
              </tr>
            </tbody>
          );
        })}
      </table>
    </section>
  );
}
