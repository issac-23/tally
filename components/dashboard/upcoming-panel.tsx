import { CalendarClock, TrendingUp } from "lucide-react";
import type { UpcomingSummary } from "@/lib/utils/upcoming";
import { formatDayKey } from "@/lib/utils/calendar";
import { formatCurrency } from "@/lib/utils/format";
import { CategoryIcon } from "@/components/ui/category-icon";

interface UpcomingPanelProps {
  summary: UpcomingSummary;
}

export function UpcomingPanel({ summary }: UpcomingPanelProps) {
  const { items, charges, income, net } = summary;

  if (items.length === 0) {
    return (
      <section className="rounded border border-dashed border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] p-6 text-center sm:p-8">
        <CalendarClock
          size={28}
          className="mx-auto text-[var(--color-foreground-subtle)]"
          aria-hidden
        />
        <h2 className="mt-3 font-medium text-[var(--color-foreground)]">
          Next 30 days
        </h2>
        <p className="mt-1 text-sm text-[var(--color-foreground-muted)]">
          Nothing recurring is due in the next 30 days.
        </p>
      </section>
    );
  }

  return (
    <section className="rounded border border-[var(--color-border)] bg-[var(--color-surface-raised)] p-4 sm:p-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-baseline sm:justify-between">
        <h2 className="font-display text-h1 text-[var(--color-foreground)]">
          Next 30 days
        </h2>
        <p className="text-sm text-[var(--color-foreground-muted)]">
          {items.length} recurring {items.length === 1 ? "item" : "items"}
        </p>
      </div>

      <div
        tabIndex={0}
        role="region"
        aria-label="Upcoming recurring charges and income"
        className="mt-5 max-h-96 overflow-y-auto"
      >
        <ul className="divide-y divide-[var(--color-border)]">
          {items.map((item) => {
            const isIncome = item.kind === "income";
            return (
              <li key={item.key} className="flex items-center gap-3 py-2.5 first:pt-0">
                <time
                  dateTime={item.date}
                  className="w-14 shrink-0 text-sm tabular-nums text-[var(--color-foreground-muted)]"
                >
                  {formatDayKey(item.date)}
                </time>

                <span
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded"
                  style={{
                    backgroundColor:
                      !isIncome && item.category?.color
                        ? `${item.category.color}1A`
                        : "var(--color-surface)",
                    color:
                      (!isIncome && item.category?.color) ||
                      "var(--color-foreground-muted)",
                  }}
                >
                  {isIncome ? (
                    <TrendingUp size={15} aria-hidden />
                  ) : (
                    <CategoryIcon name={item.category?.icon} size={15} />
                  )}
                </span>

                <p className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--color-foreground)]">
                  {item.label}
                </p>

                <p className="shrink-0 text-right text-sm font-semibold tabular-nums text-[var(--color-foreground)]">
                  <span className="sr-only">{isIncome ? "Income " : "Charge "}</span>
                  <span
                    className={
                      isIncome ? "text-[var(--color-status-green)]" : undefined
                    }
                  >
                    {isIncome ? "+" : "−"}
                    {formatCurrency(item.amount)}
                  </span>
                </p>
              </li>
            );
          })}
        </ul>
      </div>

      <dl className="mt-4 grid grid-cols-3 gap-3 border-t border-[var(--color-border)] pt-4 text-sm">
        <div>
          <dt className="text-xs font-medium uppercase tracking-widest text-[var(--color-foreground-muted)]">
            Charges
          </dt>
          <dd className="tabular-nums text-[var(--color-foreground)]">
            {formatCurrency(charges)}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-widest text-[var(--color-foreground-muted)]">
            Income
          </dt>
          <dd className="tabular-nums text-[var(--color-foreground)]">
            {formatCurrency(income)}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-widest text-[var(--color-foreground-muted)]">
            Net
          </dt>
          <dd className="font-semibold tabular-nums text-[var(--color-foreground)]">
            {net < 0 ? "−" : ""}
            {formatCurrency(Math.abs(net))}
          </dd>
        </div>
      </dl>
    </section>
  );
}
