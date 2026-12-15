import type { MonthGroup } from "@/lib/utils/aggregation";

export const PAGE_SIZE = 200;

/**
 * Keep the first `limit` rows across month groups (newest first). A month
 * cut mid-way keeps its full total, so the heading never lies about the month.
 */
export function limitGroups<T>(groups: MonthGroup<T>[], limit: number) {
  let left = limit;
  const out: MonthGroup<T>[] = [];
  for (const g of groups) {
    if (left <= 0) break;
    out.push(
      g.transactions.length <= left
        ? g
        : { ...g, transactions: g.transactions.slice(0, left) }
    );
    left -= g.transactions.length;
  }
  const shown = out.reduce((n, g) => n + g.transactions.length, 0);
  const all = groups.reduce((n, g) => n + g.transactions.length, 0);
  return { groups: out, shown, remaining: all - shown };
}
