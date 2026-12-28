import Link from "next/link";
import { Pencil, Repeat } from "lucide-react";
import { formatDayKey } from "@/lib/utils/calendar";
import { formatCurrency } from "@/lib/utils/format";
import { recurrenceBadge } from "@/lib/utils/recurrence";
import { CategoryIcon } from "@/components/ui/category-icon";
import { DeleteTransactionButton } from "./delete-transaction-button";

export interface TransactionRowData {
  id: string;
  amount: number | string;
  description: string | null;
  merchant: string | null;
  date: string;
  recurrence?: string | null;
  /** A stopped series' stop, on its newest row; carried in the CSV export. */
  ends_on?: string | null;
  category: {
    id: string;
    name: string;
    icon: string;
    color: string;
  } | null;
}

interface TransactionRowProps {
  transaction: TransactionRowData;
  /** False in a long list, where every row's edit page would be fetched as it scrolls past. */
  prefetchEdit?: boolean;
}

export function TransactionRow({ transaction: t, prefetchEdit = true }: TransactionRowProps) {
  // Not `new Date(t.date)`: a bare YYYY-MM-DD parses as UTC midnight and
  // reads as the day before anywhere west of Greenwich.
  const dateLabel = formatDayKey(t.date);

  const badge = recurrenceBadge(t.recurrence);
  const primary = t.merchant || t.description || "—";
  const secondary =
    t.merchant && t.description ? t.description : t.category?.name ?? "";

  return (
    // One row at every width. The old grid put the delete button in its own
    // column on mobile, which forced the amount onto a second line under the
    // icon and left the button floating in the gap beside it.
    // flex-wrap: a refused delete puts its message on its own line under the
    // row instead of squeezing the name to nothing.
    <div className="flex flex-wrap items-center gap-3 px-4 py-3.5 sm:gap-4 sm:px-5 sm:py-4">
      <div
        className="w-10 h-10 rounded flex items-center justify-center shrink-0"
        style={{
          backgroundColor: t.category?.color
            ? `${t.category.color}1A`
            : "var(--color-surface)",
          color: t.category?.color ?? "var(--color-foreground-muted)",
        }}
      >
        <CategoryIcon name={t.category?.icon} size={18} />
      </div>

      <div className="flex-1 min-w-0">
        <p
          className="font-medium text-[var(--color-foreground)] truncate"
          title={primary}
        >
          {primary}
        </p>
        <p className="flex items-center gap-1.5 text-xs text-[var(--color-foreground-muted)]">
          <span className="truncate" title={secondary}>
            {secondary}
          </span>
          {badge && (
            <span
              className="inline-flex shrink-0 items-center gap-1 border border-[var(--color-border-strong)] px-1.5 py-0.5 font-mono text-xs font-medium uppercase tracking-wide text-[var(--color-foreground-muted)]"
              title={`Repeats ${badge.toLowerCase()}, counted every month toward your runway`}
            >
              <Repeat size={9} aria-hidden />
              {badge}
            </span>
          )}
        </p>
      </div>

      <div className="shrink-0 text-right">
        <p className="font-mono font-semibold tabular-nums text-[var(--color-foreground)]">
          {formatCurrency(Number(t.amount))}
        </p>
        <p className="font-mono text-xs tabular-nums text-[var(--color-foreground-muted)]">
          {dateLabel}
        </p>
      </div>

      <div className="contents">
        <Link
          href={`/transactions/${t.id}/edit`}
          prefetch={prefetchEdit ? null : false}
          aria-label={`Edit ${primary === "—" ? "expense" : primary}`}
          title="Edit"
          className="touch-target inline-flex items-center justify-center rounded p-2 sm:-mr-4 text-[var(--color-foreground-muted)] transition-colors hover:bg-[var(--color-surface)] hover:text-[var(--color-foreground)]"
        >
          <Pencil size={16} aria-hidden />
        </Link>
        <DeleteTransactionButton
          id={t.id}
          label={primary === "—" ? undefined : `${primary} expense`}
        />
      </div>
    </div>
  );
}
