/**
 * Importing expenses from Tally's own CSV export.
 *
 * Preview and import run the same plan from the file's text: read it, check
 * each row the way the add-expense form is checked, and drop the rows already
 * stored. The import never takes the preview's word for it; the browser only
 * ever sends the text back.
 *
 * Rows go in, in file order, as inserts of up to IMPORT_CHUNK_SIZE rows each,
 * so a full file is a handful of round trips rather than thousands. A chunk is
 * one insert: all of it is saved or none. A row logged into a stopped series
 * still goes in alone through createTransaction, which carries the stop onto
 * it. When a write fails the import stops there and says how far it got,
 * rather than hiding a half-finished import. Running the same file again
 * finishes the job: rows that made it in are skipped as duplicates.
 */

import type { StoreError } from "@/lib/store/types";
import { latestDayOnEarth } from "@/lib/utils/calendar";
import { seriesKey } from "@/lib/utils/recurrence";
import { GENERIC_ERROR } from "@/lib/utils/errors";
import {
  readImportFile,
  type ImportRejection,
} from "@/lib/utils/csv-import";
import { MAX_TRANSACTIONS, rowLimitMessage } from "@/lib/utils/limits";
import {
  validateTransactionInput,
  type TransactionFields,
} from "@/lib/utils/transaction-input";
import { canUseCategory, CATEGORY_UNAVAILABLE_MESSAGE } from "./category-access";
import { createTransaction } from "./transaction";
import { failStore, type Store } from "./write";

/** Rows per insert. A full file (MAX_IMPORT_ROWS) is four of them. */
export const IMPORT_CHUNK_SIZE = 500;

/** How many of the rows to add the preview shows. */
export const PREVIEW_SAMPLE_SIZE = 20;

export interface ImportPreviewRow extends TransactionFields {
  line: number;
  categoryName: string;
}

export type ImportPreview =
  | {
      ok: true;
      toAdd: number;
      sample: ImportPreviewRow[];
      duplicates: number;
      rejected: ImportRejection[];
    }
  | { ok: false; error: string };

export interface ImportResult {
  ok: boolean;
  added: number;
  duplicates: number;
  rejected: ImportRejection[];
  /** The line the import stopped at, when a write failed part way. */
  stoppedAt?: number;
  error?: string;
}

/** What makes two expenses the same one; merchant is matched as seriesKey matches it. */
function sameExpenseKey(t: {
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

/** A failed read as a message; failStore logs what the user shouldn't see. */
function readFailed(action: string, error: StoreError): { ok: false; error: string } {
  const result = failStore(action, error);
  return { ok: false, error: result.ok ? GENERIC_ERROR : result.error };
}

async function plan(store: Store, text: string) {
  const categories = await store.categories.listVisible();
  if (!categories.ok) return readFailed("transactionImport categories", categories.error);

  const file = readImportFile(text, categories.value);
  if (!file.ok) return file;

  const existing = await store.transactions.listAll();
  if (!existing.ok) return readFailed("transactionImport existing", existing.error);

  // A multiset: two identical rows in one export are both real, so a file
  // row is only a duplicate while a stored row with its key is unclaimed.
  const unclaimed = new Map<string, number>();
  for (const t of existing.value) {
    const key = sameExpenseKey(t);
    unclaimed.set(key, (unclaimed.get(key) ?? 0) + 1);
  }

  const today = latestDayOnEarth();
  const rejected = [...file.rejected];
  const toAdd: ImportPreviewRow[] = [];
  let duplicates = 0;
  for (const row of file.rows) {
    const validated = validateTransactionInput(row.input, today);
    if (!validated.ok) {
      rejected.push({ line: row.line, reason: validated.error });
      continue;
    }
    const key = sameExpenseKey(validated.fields);
    const left = unclaimed.get(key) ?? 0;
    if (left > 0) {
      unclaimed.set(key, left - 1);
      duplicates++;
    } else {
      toAdd.push({ ...validated.fields, line: row.line, categoryName: row.categoryName });
    }
  }
  rejected.sort((a, b) => a.line - b.line);

  if (existing.value.length + toAdd.length > MAX_TRANSACTIONS) {
    return {
      ok: false as const,
      error: `${rowLimitMessage(MAX_TRANSACTIONS, "expenses")} This file would add ${toAdd.length} to the ${existing.value.length} you have.`,
    };
  }
  return { ok: true as const, toAdd, duplicates, rejected };
}

/** What importing `text` would do. Writes nothing. */
export async function previewTransactionImport(
  store: Store,
  _userId: string,
  text: string
): Promise<ImportPreview> {
  const planned = await plan(store, text);
  if (!planned.ok) return { ok: false, error: planned.error };
  return {
    ok: true,
    toAdd: planned.toAdd.length,
    sample: planned.toAdd.slice(0, PREVIEW_SAMPLE_SIZE),
    duplicates: planned.duplicates,
    rejected: planned.rejected,
  };
}

export async function importTransactions(
  store: Store,
  userId: string,
  text: string
): Promise<ImportResult> {
  const planned = await plan(store, text);
  if (!planned.ok) {
    return { ok: false, added: 0, duplicates: 0, rejected: [], error: planned.error };
  }
  const { toAdd, duplicates, rejected } = planned;

  let added = 0;
  const stop = (line: number, error: string): ImportResult => ({
    ok: false,
    added,
    duplicates,
    rejected,
    stoppedAt: line,
    // Nothing written means nothing to explain beyond the reason.
    error:
      added === 0
        ? error
        : `Added ${added} of ${toAdd.length}, then stopped at line ${line}: ${error} ` +
          "Importing the same file again is safe: the rows already added are skipped as duplicates.",
  });

  // What createTransaction checks per row, once per category: the first row
  // to use one it turns down is where the import stops.
  const checked = new Set<string>();
  for (const row of toAdd) {
    if (checked.has(row.category_id)) continue;
    if (!(await canUseCategory(store, userId, row.category_id))) {
      return stop(row.line, CATEGORY_UNAVAILABLE_MESSAGE);
    }
    checked.add(row.category_id);
  }

  // Only a series with a stop on it needs createTransaction's extra work. A
  // failed read sends every recurring row that way, as createTransaction
  // would cope with it.
  const recurring = await store.transactions.listRecurring();
  const stopped = recurring.ok
    ? new Set(recurring.value.filter((t) => t.ends_on).map(seriesKey))
    : null;

  let pending: ImportPreviewRow[] = [];
  const flush = async (): Promise<ImportResult | null> => {
    if (pending.length === 0) return null;
    const chunk = pending;
    pending = [];
    const result = await store.transactions.addMany(userId, chunk.map(fieldsOf));
    if (!result.ok) {
      const failed = failStore("importTransactions", result.error, {
        rowLimit: rowLimitMessage(MAX_TRANSACTIONS, "expenses"),
      });
      return stop(chunk[0].line, failed.ok ? GENERIC_ERROR : failed.error);
    }
    added += chunk.length;
    return null;
  };

  for (const row of toAdd) {
    const alone =
      row.recurrence !== "once" && (stopped === null || stopped.has(seriesKey(row)));
    if (!alone) {
      pending.push(row);
      if (pending.length === IMPORT_CHUNK_SIZE) {
        const failed = await flush();
        if (failed) return failed;
      }
      continue;
    }
    // Rows before it go in first, so the file's order holds.
    const failed = await flush();
    if (failed) return failed;
    const result = await createTransaction(store, userId, fieldsOf(row));
    if (!result.ok) return stop(row.line, result.error);
    added++;
  }
  return (await flush()) ?? { ok: true, added, duplicates, rejected };
}

/** The row as the store takes it, without the preview's extras. */
function fieldsOf(row: ImportPreviewRow): TransactionFields {
  const { amount, category_id, description, merchant, date, recurrence } = row;
  return { amount, category_id, description, merchant, date, recurrence };
}
