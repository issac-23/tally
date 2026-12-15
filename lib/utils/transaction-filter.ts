/**
 * Narrowing a transaction list.
 *
 * The list grows forever and is grouped by month, so finding "that Uniqlo
 * thing in June" means scrolling past everything since. This filters the
 * rows already on the page — no extra queries, no schema.
 */

interface FilterableTransaction {
  description?: string | null;
  merchant?: string | null;
  recurrence?: string | null;
  category?: { id: string; name: string } | null;
}

export interface TransactionFilter {
  /** Free text, matched against merchant, note and category. */
  query: string;
  /** A category id, or "" for every category. */
  categoryId: string;
  /** Show only rows that recur (every logged row of a series, ended or not). */
  recurringOnly: boolean;
}

export const EMPTY_FILTER: TransactionFilter = {
  query: "",
  categoryId: "",
  recurringOnly: false,
};

export function filterTransactions<T extends FilterableTransaction>(
  transactions: T[],
  filter: TransactionFilter
): T[] {
  const query = filter.query.trim().toLowerCase();

  return transactions.filter((t) => {
    // Anything without a recurrence, or explicitly "once", is a one-off.
    if (filter.recurringOnly && (t.recurrence ?? "once") === "once") return false;
    if (filter.categoryId && t.category?.id !== filter.categoryId) return false;
    if (query && !haystack(t).includes(query)) return false;
    return true;
  });
}

/** Total of the rows' amounts (they may arrive as numeric strings). */
export function sumAmounts(transactions: { amount: number | string }[]): number {
  return transactions.reduce((sum, t) => sum + Number(t.amount), 0);
}

function haystack(t: FilterableTransaction): string {
  // The category is on screen next to the merchant, so people type it
  // expecting it to work. "groceries" should find the groceries.
  return [t.merchant ?? "", t.description ?? "", t.category?.name ?? ""]
    .join(" ")
    .toLowerCase();
}
