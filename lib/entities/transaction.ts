/**
 * Writing expenses: create, edit, delete.
 *
 * Owns the order every one of them follows (validate, check the category is
 * one the user may use, write, map what the store says) and what each change
 * makes stale. The actions in app/(dashboard)/transactions are adapters over
 * this.
 */

import { latestDayOnEarth } from "@/lib/utils/calendar";
import { seriesKey } from "@/lib/utils/recurrence";
import { MAX_TRANSACTIONS, rowLimitMessage } from "@/lib/utils/limits";
import {
  validateTransactionInput,
  type TransactionFields,
  type TransactionInput,
} from "@/lib/utils/transaction-input";
import { stored, type StoreResult, type TransactionRecord } from "@/lib/store/types";
import { canUseCategory, CATEGORY_UNAVAILABLE_MESSAGE } from "./category-access";
import { seriesHead, seriesRetag, seriesWrites, type EndsOnWrite, type SeriesChange } from "./series";
import { fail, failStore, logStoreError, ok, PAGES, type Store, type WriteResult } from "./write";

// The form defaults to the browser's today, which can be a day ahead of the
// server's. A date is only "in the future" once no time zone has reached it.
function validate(input: TransactionInput) {
  return validateTransactionInput(input, latestDayOnEarth());
}

const MESSAGES = {
  rowLimit: rowLimitMessage(MAX_TRANSACTIONS, "expenses"),
};

export const UNNAMED_SERIES_MESSAGE =
  "You already have an unnamed repeating expense like this at a different amount. Add a merchant to one of them so they're counted separately, or edit the existing one if its price changed.";

/** A series is keyed on merchant, so with none two expenses in a category share one. */
function unnamedRepeating(fields: TransactionFields): boolean {
  return fields.recurrence !== "once" && !(fields.merchant ?? "").trim();
}

/**
 * Whether `fields` would become the newest row of its series at another
 * amount than the current one, so it's likely a different expense that would
 * hide the first (#230). A past price rise, or an older row logged as
 * history, doesn't count.
 */
function differsFromSeries(rows: TransactionRecord[], fields: TransactionFields): boolean {
  const head = seriesHead(rows, fields);
  return (
    !!head &&
    fields.date >= head.date &&
    Math.round(Number(head.amount) * 100) !== Math.round(fields.amount * 100)
  );
}

export async function createTransaction(
  store: Store,
  userId: string,
  input: TransactionInput
): Promise<WriteResult> {
  const validated = validate(input);
  if (!validated.ok) return fail(validated.error);

  if (!(await canUseCategory(store, userId, validated.fields.category_id))) {
    return fail(CATEGORY_UNAVAILABLE_MESSAGE);
  }

  // Read before adding: add doesn't say which row it made.
  const series = validated.fields.recurrence === "once" ? null : await store.transactions.listRecurring();
  // Can't tell whether it would merge two expenses, so don't add it unchecked.
  if (series && !series.ok && unnamedRepeating(validated.fields)) {
    return failStore("createTransaction", series.error, MESSAGES);
  }
  const was = series?.ok ? seriesHead(series.value, validated.fields) : undefined;
  if (series?.ok && unnamedRepeating(validated.fields) && differsFromSeries(series.value, validated.fields)) {
    return fail(UNNAMED_SERIES_MESSAGE);
  }

  const added = await store.transactions.add(userId, validated.fields);
  if (!added.ok) return failStore("createTransaction", added.error, MESSAGES);

  // Only a stopped series has a stop to carry, so only then read again.
  const stop = series && !series.ok
    ? series
    : was?.ends_on
      ? await applySeriesChange(store, userId, { kind: "create", was })
      : stored(undefined);
  // The row itself saved, so don't report the create as failed over this.
  logIfFailed("createTransaction carry stop", stop);
  logIfUnlanded("createTransaction carry stop", stop);

  return ok(PAGES.dashboard, PAGES.transactions);
}

export async function updateTransaction(
  store: Store,
  userId: string,
  id: string,
  input: TransactionInput
): Promise<WriteResult> {
  if (!id) return fail("Missing transaction id.");

  const validated = validate(input);
  if (!validated.ok) return fail(validated.error);

  if (!(await canUseCategory(store, userId, validated.fields.category_id))) {
    return fail(CATEGORY_UNAVAILABLE_MESSAGE);
  }

  const before = await store.transactions.get(userId, id);
  if (!before.ok) return failStore("updateTransaction", before.error, MESSAGES);

  // Only a row joining another series can merge two expenses; a price change
  // within its own series is how a price rise is recorded.
  if (before.value && seriesKey(before.value) !== seriesKey(validated.fields) && unnamedRepeating(validated.fields)) {
    const rows = await store.transactions.listRecurring();
    if (rows.ok && differsFromSeries(rows.value.filter((t) => t.id !== id), validated.fields)) {
      return fail(UNNAMED_SERIES_MESSAGE);
    }
  }

  // The store says whether anything matched, so a wrong id can't report
  // success against zero rows.
  // A row dated after its stop day resumes the series, and the DB refuses an end before the date.
  const resumes = !!before.value?.ends_on && before.value.ends_on < validated.fields.date;
  const updated = await store.transactions.update(userId, id, validated.fields, resumes);
  if (!updated.ok) return failStore("updateTransaction", updated.error, MESSAGES);
  if (!updated.value) return fail("That expense no longer exists.");

  // A resumed row no longer carries its old stop, so it must not win a stop clash.
  const was = before.value && resumes ? { ...before.value, ends_on: null } : before.value;
  const after = validated.fields;
  // Nothing joins, leaves or moves within a series unless its key or date changed.
  const oneOffs = was?.recurrence === "once" && after.recurrence === "once";
  if (was && !oneOffs && (seriesKey(was) !== seriesKey(after) || was.date !== after.date)) {
    // The row itself saved, so don't report the edit as failed over any of this.
    const series = await store.transactions.listRecurring();
    if (!series.ok) {
      logIfFailed("updateTransaction carry stop", series);
    } else {
      const ids = seriesRetag(series.value, was, after);
      const retagged = ids.length > 0 ? await store.transactions.retag(userId, ids, after) : stored(undefined);
      logIfFailed("updateTransaction retag", retagged);
      const change: SeriesChange = { kind: "edit", before: was, after, retagged: retagged.ok ? ids : [] };
      const carried = await applyEnds(store, userId, seriesWrites(series.value, change));
      logIfFailed("updateTransaction carry stop", carried);
      logIfUnlanded("updateTransaction carry stop", carried);
    }
  }

  return ok(PAGES.dashboard, PAGES.transactions, PAGES.editTransaction);
}

export async function deleteTransaction(
  store: Store,
  userId: string,
  id: string
): Promise<WriteResult> {
  if (!id) return fail("Missing transaction id.");

  // Before removing, so a failed remove leaves the end date on an older row,
  // where it does nothing.
  const row = await store.transactions.get(userId, id);
  // Only a stopped row has a stop to carry.
  const kept = row.ok && row.value?.ends_on
    ? await applySeriesChange(store, userId, { kind: "delete", row: row.value })
    : row;
  logIfFailed("deleteTransaction carry stop", kept);
  logIfUnlanded("deleteTransaction carry stop", kept);

  const removed = await store.transactions.remove(userId, id);
  if (!removed.ok) return failStore("deleteTransaction", removed.error);

  return ok(PAGES.dashboard, PAGES.transactions, PAGES.editTransaction);
}

/**
 * Stop a recurring expense counting from `today`. Logging it again later
 * starts it back up, because the new row has no end date.
 */
export async function stopRecurring(
  store: Store,
  userId: string,
  id: string,
  today: string
): Promise<WriteResult> {
  if (!id) return fail("Missing transaction id.");

  const row = await store.transactions.get(userId, id);
  if (!row.ok) return failStore("stopRecurring", row.error, MESSAGES);
  const stopped = await applyOwnEnd(store, userId, seriesWrites([], { kind: "stop", row: row.value, day: today }));
  if (!stopped.ok) return failStore("stopRecurring", stopped.error, MESSAGES);
  if (!stopped.value) return fail("That isn't a repeating expense any more.");

  return ok(PAGES.dashboard, PAGES.transactions, PAGES.editTransaction);
}

export async function resumeRecurring(
  store: Store,
  userId: string,
  id: string
): Promise<WriteResult> {
  if (!id) return fail("Missing transaction id.");

  const row = await store.transactions.get(userId, id);
  if (!row.ok) return failStore("resumeRecurring", row.error, MESSAGES);
  const resumed = await applyOwnEnd(store, userId, seriesWrites([], { kind: "resume", row: row.value }));
  if (!resumed.ok) return failStore("resumeRecurring", resumed.error, MESSAGES);
  if (!resumed.value) return fail("That isn't a repeating expense any more.");

  return ok(PAGES.dashboard, PAGES.transactions, PAGES.editTransaction);
}

/** No writes means there was no repeating expense to stop or resume. */
function applyOwnEnd(store: Store, userId: string, writes: EndsOnWrite[]) {
  return writes.length > 0 ? applyEnds(store, userId, writes) : Promise.resolve(stored(false));
}

/** Read the series once, then apply what the change takes. */
async function applySeriesChange(store: Store, userId: string, change: SeriesChange) {
  const series = await store.transactions.listRecurring();
  if (!series.ok) return series;
  return applyEnds(store, userId, seriesWrites(series.value, change));
}

/**
 * Rows were just added in one go to the stopped series each of `was` stood
 * for: carry every stop onto its series' new head, reading the rows once.
 * Returns the row holding each stop afterwards, and whether any carry failed.
 * The rows themselves saved, so a failure here is logged; the caller reports it.
 */
export async function carryStops(
  store: Store,
  userId: string,
  was: TransactionRecord[]
): Promise<{ holders: TransactionRecord[]; failed: boolean }> {
  const series = await store.transactions.listRecurring();
  if (!series.ok) {
    logIfFailed("carryStops", series);
    return { holders: was, failed: true };
  }
  const holders: TransactionRecord[] = [];
  let failed = false;
  for (const row of was) {
    const writes = seriesWrites(series.value, { kind: "create", was: row });
    const done = await applyEnds(store, userId, writes);
    logIfFailed("carryStops", done);
    if (!done.ok || !done.value) failed = true;
    const to = done.ok && done.value && writes.length ? series.value.find((t) => t.id === writes[0].id) : undefined;
    holders.push(to ? { ...to, ends_on: writes[0].day } : row);
  }
  return { holders, failed };
}

/**
 * Apply the writes in order. Stop at the first that fails or finds no row, so
 * a carry that didn't land never clears the stop it was carrying.
 */
async function applyEnds(store: Store, userId: string, writes: EndsOnWrite[]): Promise<StoreResult<boolean>> {
  for (const { id, day } of writes) {
    const written = await store.transactions.setEndsOn(userId, id, day);
    if (!written.ok || !written.value) return written;
  }
  return stored(true);
}

function logIfFailed(action: string, result: StoreResult<unknown>) {
  if (!result.ok) logStoreError(action, result.error);
}

/** A carry that came back ok but matched no row left the stop where it was. */
function logIfUnlanded(action: string, result: StoreResult<unknown>) {
  if (result.ok && result.value === false) console.error(`${action} landed on no row`);
}
