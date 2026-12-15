"use client";

import { useDeferredValue, useMemo, useState } from "react";
import { Repeat, Search, SearchX } from "lucide-react";
import {
  TransactionRow,
  type TransactionRowData,
} from "@/components/dashboard/transaction-row";
import { ExportTransactionsButton } from "@/components/dashboard/export-transactions-button";
import { ImportTransactionsButton } from "@/components/dashboard/import-transactions-button";
import { groupByMonth } from "@/lib/utils/aggregation";
import { formatCurrency } from "@/lib/utils/format";
import {
  EMPTY_FILTER,
  filterTransactions,
  type TransactionFilter,
} from "@/lib/utils/transaction-filter";
import { limitGroups, PAGE_SIZE } from "@/lib/utils/transaction-paging";

interface TransactionBrowserProps {
  transactions: TransactionRowData[];
}

/**
 * Only the categories actually used by these rows. Offering all twelve
 * would let you pick one and get nothing, which reads as a bug.
 */
function usedCategories(transactions: TransactionRowData[]) {
  const seen = new Map<string, { id: string; name: string }>();
  for (const t of transactions) {
    if (t.category && !seen.has(t.category.id)) {
      seen.set(t.category.id, { id: t.category.id, name: t.category.name });
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The whole history is already on the page, so narrowing it is a client
 * concern — no round trip, and it stays responsive while typing.
 */
export function TransactionBrowser({ transactions }: TransactionBrowserProps) {
  const [filter, setFilterState] = useState<TransactionFilter>(EMPTY_FILTER);
  const setFilter = (f: TransactionFilter) => {
    setFilterState(f);
    setLimit(PAGE_SIZE);
  };

  // Rendering is capped (see PAGE_SIZE); filtering still runs over every row.
  const [limit, setLimit] = useState(PAGE_SIZE);
  const deferredFilter = useDeferredValue(filter);

  const visible = useMemo(
    () => filterTransactions(transactions, deferredFilter),
    [transactions, deferredFilter]
  );
  const page = useMemo(
    () => limitGroups(groupByMonth(visible), limit),
    [visible, limit]
  );
  const categories = useMemo(() => usedCategories(transactions), [transactions]);
  const visibleTotal = visible.reduce((sum, t) => sum + Number(t.amount), 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <Search
            size={16}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-foreground-muted)]"
            aria-hidden
          />
          <input
            type="search"
            value={filter.query}
            onChange={(e) => setFilter({ ...filter, query: e.target.value })}
            placeholder="Search merchant, note or category…"
            aria-label="Search transactions"
            className="w-full min-h-11 rounded border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] py-2.5 pl-9 pr-3 text-[var(--color-foreground)] transition-all focus:border-[var(--color-brand)] focus:outline-none focus:ring-2 focus:ring-[var(--color-brand-subtle)]"
          />
        </div>

        <select
          value={filter.categoryId}
          onChange={(e) => setFilter({ ...filter, categoryId: e.target.value })}
          aria-label="Filter by category"
          className="min-h-11 rounded border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] px-3 py-2.5 text-sm text-[var(--color-foreground)] transition-all focus:border-[var(--color-brand)] focus:outline-none focus:ring-2 focus:ring-[var(--color-brand-subtle)] sm:w-48"
        >
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={() =>
            setFilter({ ...filter, recurringOnly: !filter.recurringOnly })
          }
          aria-pressed={filter.recurringOnly}
          className={`inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded border px-3 py-2.5 font-mono text-xs font-medium uppercase tracking-wider transition-colors ${
            filter.recurringOnly
              ? "border-[var(--color-brand)] bg-[var(--color-brand-subtle)] text-[var(--color-brand)]"
              : "border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] text-[var(--color-foreground-muted)] hover:bg-[var(--color-surface)]"
          }`}
        >
          <Repeat size={15} aria-hidden />
          Recurring
        </button>
      </div>

      {/* Stacks on a phone. Side by side, "22 total · $129,217 spent" wrapped
          onto three lines beside the export button. */}
      <div className="flex flex-col items-start gap-3 px-1 sm:flex-row sm:items-center sm:justify-between">
        <p
          className="label-mono"
          role="status"
          aria-live="polite"
        >
          {visible.length === transactions.length
            ? `${transactions.length} total`
            : `${visible.length} of ${transactions.length}`}{" "}
          · <span className="tabular-nums">{formatCurrency(visibleTotal)}</span>{" "}
          spent
        </p>
        {/* Exports what's on screen. Filtering to one category and then
            getting the whole history in the file is a nasty surprise. */}
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
          <ImportTransactionsButton />
          <ExportTransactionsButton transactions={visible} />
        </div>
      </div>

      {visible.length === 0 && <NoMatches onClear={() => setFilter(EMPTY_FILTER)} />}

      <div className="space-y-6">
        {page.groups.map((group) => (
          <section key={group.key} className="space-y-2">
            <div className="flex items-baseline justify-between gap-3 px-1">
              <h2 className="label-mono label-bracket text-[var(--color-foreground)]">
                {group.label}
              </h2>
              <p className="text-right font-mono text-sm tabular-nums text-[var(--color-foreground)]">
                {formatCurrency(group.total)}
              </p>
            </div>
            <ul className="overflow-hidden border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)]">
              {group.transactions.map((t, i) => (
                <li
                  key={t.id}
                  className={i > 0 ? "border-t border-[var(--color-border)]" : ""}
                >
                  <TransactionRow transaction={t} />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>

      {page.remaining > 0 && (
        <div className="flex flex-col items-center gap-2">
          <p className="label-mono">
            Showing {page.shown} of {visible.length}
          </p>
          <button
            type="button"
            onClick={() => setLimit(limit + PAGE_SIZE)}
            className="min-h-11 rounded border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] px-4 py-2 font-mono text-xs font-medium uppercase tracking-wider text-[var(--color-foreground)] transition-colors hover:bg-[var(--color-surface)]"
          >
            Show more ({Math.min(PAGE_SIZE, page.remaining)} of {page.remaining} remaining)
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Distinct from the page's "No transactions yet". That one means log
 * something; this one means change what you typed.
 */
function NoMatches({ onClear }: { onClear: () => void }) {
  return (
    <div className="border border-dashed border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] p-8 text-center">
      <SearchX
        size={28}
        className="mx-auto text-[var(--color-foreground-subtle)]"
        aria-hidden
      />
      <p className="mt-3 font-medium text-[var(--color-foreground)]">
        Nothing matches
      </p>
      <p className="mt-1.5 text-sm text-[var(--color-foreground-muted)]">
        No transaction fits those filters.
      </p>
      <button
        type="button"
        onClick={onClear}
        className="mt-4 min-h-11 rounded border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] px-4 py-2 font-mono text-xs font-medium uppercase tracking-wider text-[var(--color-foreground)] transition-colors hover:bg-[var(--color-surface)]"
      >
        Clear filters
      </button>
    </div>
  );
}
