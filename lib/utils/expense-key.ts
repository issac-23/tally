/**
 * What makes two expenses the same one; merchant is matched as seriesKey
 * matches it. The import plans with it, and the store skips with it when a
 * row is already there. The database function in migration 016 spells the
 * same rule in SQL (supabase/migrations/016_import_transactions_chunk.sql).
 */
export function sameExpenseKey(t: {
  date: string;
  amount: number;
  category_id: string | null;
  description: string | null;
  merchant: string | null;
  recurrence: string | null;
}): string {
  return JSON.stringify([
    t.date,
    t.amount.toFixed(2),
    t.category_id,
    t.description ?? "",
    (t.merchant ?? "").trim().toLowerCase(),
    t.recurrence ?? "once",
  ]);
}
