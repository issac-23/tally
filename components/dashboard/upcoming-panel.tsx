import { CalendarClock, ChevronDown, TrendingUp } from "lucide-react";
import type { UpcomingSummary } from "@/lib/utils/upcoming";
import { formatDayKey } from "@/lib/utils/calendar";
import { formatCurrency } from "@/lib/utils/format";
import { CategoryIcon } from "@/components/ui/category-icon";
import { EmptyPanel } from "@/components/ui/empty-panel";

interface UpcomingPanelProps {
  summary: UpcomingSummary;
}

/**
 * A one-line strip with the 30-day totals; the itemised list opens from it.
 * A native <details>, so it works without script and keyboard users get it
 * for free.
 */
export function UpcomingPanel({ summary }: UpcomingPanelProps) {
  const { items, charges, income, net } = summary;

  if (items.length === 0) {
    return (
      <EmptyPanel as="section" className="flex items-center gap-3 px-4 py-3">
        <CalendarClock
          size={18}
          className="shrink-0 text-[var(--color-foreground-subtle)]"
          aria-hidden
        />
        <h2 className="text-sm font-medium text-[var(--color-foreground)]">
          Next 30 days
        </h2>
        <p className="text-sm text-[var(--color-foreground-muted)]">
          Nothing recurring is due.
        </p>
      </EmptyPanel>
    );
  }

  return (
    <section className="rounded border border-[var(--color-border)] bg-transparent">
      <details className="group">
        <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-5 gap-y-1 px-4 py-3 sm:px-6 [&::-webkit-details-marker]:hidden">
          <h2 className="font-display text-lg text-[var(--color-foreground)]">
            Next 30 days
          </h2>
          <p className="text-sm tabular-nums text-[var(--color-foreground-muted)]">
            {items.length} recurring · Charges {formatCurrency(charges)} ·
            Income {formatCurrency(income)} ·{" "}
            <span className="font-semibold text-[var(--color-foreground)]">
              Net {net < 0 ? "−" : ""}
              {formatCurrency(Math.abs(net))}
            </span>
          </p>
          <ChevronDown
            size={16}
            aria-hidden
            className="ml-auto shrink-0 text-[var(--color-foreground-muted)] transition-transform group-open:rotate-180"
          />
        </summary>

        <div
          tabIndex={0}
          role="region"
          aria-label="Upcoming recurring charges and income"
          className="max-h-96 overflow-y-auto border-t border-[var(--color-border)] px-4 py-4 sm:px-6"
        >
          <ul className="divide-y divide-[var(--color-border)]">
            {items.map((item) => {
              const isIncome = item.kind === "income";
              return (
                <li
                  key={item.key}
                  className="flex items-center gap-3 py-2.5 first:pt-0"
                >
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

                  <p
                    title={item.label}
                    className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--color-foreground)]"
                  >
                    {item.label}
                  </p>

                  <p className="shrink-0 text-right text-sm font-semibold tabular-nums text-[var(--color-foreground)]">
                    <span className="sr-only">
                      {isIncome ? "Income " : "Charge "}
                    </span>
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
      </details>
    </section>
  );
}
