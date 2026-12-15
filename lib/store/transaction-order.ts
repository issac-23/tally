/**
 * Newest first: the one ordering rule both stores share. The last column makes
 * it total, so pages and ties come back the same every time.
 */
export const NEWEST_FIRST = ["date", "created_at", "id"] as const;

type Orderable = { order(column: string, options: { ascending: boolean }): Orderable };

/** Apply NEWEST_FIRST to a Supabase query builder. */
export function orderNewestFirst<Q extends Orderable>(query: Q): Q {
  return NEWEST_FIRST.reduce((q, column) => q.order(column, { ascending: false }) as Q, query);
}

/** The same rule as an array comparator, for the in-memory store. */
export function newestFirst(
  a: Record<(typeof NEWEST_FIRST)[number], string>,
  b: Record<(typeof NEWEST_FIRST)[number], string>
): number {
  for (const column of NEWEST_FIRST) {
    if (a[column] !== b[column]) return a[column] < b[column] ? 1 : -1;
  }
  return 0;
}
