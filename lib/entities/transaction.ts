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
import { stored, type StoreError, type StoreResult, type TransactionRecord } from "@/lib/store/types";
import { canUseCategory } from "./category-access";
import { seriesHead, seriesRetag, seriesWrites, standsFor, type EndsOnWrite, type SeriesChange } from "./series";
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

// The row saved, so resubmitting would add or change it again; send them to the series instead.
export const SERIES_NOT_UPDATED_MESSAGE =
  "Your change was saved, but the rest of its repeating series couldn't be fully updated. Check that series in Transactions and edit it again if it looks wrong.";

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

  const usable = await canUseCategory(store, userId, validated.fields.category_id);
  if (!usable.ok) return failStore("createTransaction", usable.error, MESSAGES);

  // Read before adding: add doesn't say which row it made.
  const series = validated.fields.recurrence === "once" ? null : await store.transactions.listSeries([validated.fields]);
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

  // Only a stopped series has a stop to carry, so only then read again. A
  // failed first read can't tell; the row saved and a named one is no merge
  // risk, so log it and report the add, since an error here invites a second
  // click that adds the row twice.
  if (series && !series.ok) logIfFailed("createTransaction series read", series);
  const stop = was?.ends_on
    ? await applySeriesChange(store, userId, { kind: "create", was })
    : stored(undefined);
  logIfUnlanded("createTransaction carry stop", stop);
  if (!stop.ok) return seriesNotUpdated("createTransaction carry stop", stop.error);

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

  const usable = await canUseCategory(store, userId, validated.fields.category_id);
  if (!usable.ok) return failStore("updateTransaction", usable.error, MESSAGES);

  const before = await store.transactions.get(userId, id);
  if (!before.ok) return failStore("updateTransaction", before.error, MESSAGES);

  // Only a row joining another series can merge two expenses; a price change
  // within its own series is how a price rise is recorded.
  if (before.value && seriesKey(before.value) !== seriesKey(validated.fields) && unnamedRepeating(validated.fields)) {
    const rows = await store.transactions.listSeries([validated.fields]);
    // Can't tell whether it would merge two expenses, so don't save it unchecked.
    if (!rows.ok) return failStore("updateTransaction", rows.error, MESSAGES);
    if (differsFromSeries(rows.value.filter((t) => t.id !== id), validated.fields)) {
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
    // Both keys in one read: the series it left and the one it joined.
    const series = await store.transactions.listSeries([was, after]);
    if (!series.ok) return seriesNotUpdated("updateTransaction carry stop", series.error);
    const ids = seriesRetag(series.value, was, after);
    const retagged = ids.length > 0 ? await store.transactions.retag(userId, ids, after) : stored(undefined);
    logIfFailed("updateTransaction retag", retagged);
    // Retag is all or nothing, so a failed one still leaves the stops to place
    // for what is stored.
    const change: SeriesChange = { kind: "edit", before: was, after, retagged: retagged.ok ? ids : [], stop: before.value?.ends_on };
    const carried = await applyEnds(store, userId, seriesWrites(series.value, change));
    logIfUnlanded("updateTransaction carry stop", carried);
    if (!carried.ok) return seriesNotUpdated("updateTransaction carry stop", carried.error);
    if (!retagged.ok) return seriesNotUpdated("updateTransaction retag", retagged.error);
  }

  return ok(PAGES.dashboard, PAGES.transactions, PAGES.editTransaction);
}

export async function deleteTransaction(
  store: Store,
  userId: string,
  id: string
): Promise<WriteResult> {
  if (!id) return fail("Missing transaction id.");

  // Can't tell whether it holds a stop, so don't remove it unchecked.
  const row = await store.transactions.get(userId, id);
  if (!row.ok) return failStore("deleteTransaction", row.error);

  // Carry the stop before removing: removing first and then failing the carry
  // would lose the stop with the row, and nothing could put it back. A carry
  // that fails removes nothing; one that lands on no row is only logged, as
  // everywhere else.
  let undo: EndsOnWrite[] = [];
  // Only a stopped row has a stop to carry.
  if (row.value?.ends_on) {
    const series = await store.transactions.listSeries([row.value]);
    if (!series.ok) return failStore("deleteTransaction carry stop", series.error);
    const writes = seriesWrites(series.value, { kind: "delete", row: row.value });
    const kept = await applyEnds(store, userId, writes);
    if (!kept.ok) return failStore("deleteTransaction carry stop", kept.error);
    logIfUnlanded("deleteTransaction carry stop", kept);
    // Each written row's end date as it was read, last write undone first.
    if (kept.value) {
      undo = writes
        .map(({ id }) => ({ id, day: series.value.find((t) => t.id === id)?.ends_on ?? null }))
        .reverse();
    }
  }

  const removed = await store.transactions.remove(userId, id);
  if (!removed.ok) {
    // The row is still there with its own stop; put the carried one back.
    logIfFailed("deleteTransaction undo carry", await applyEnds(store, userId, undo));
    return failStore("deleteTransaction", removed.error);
  }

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
  const newer = await newerEntryStands(store, row.value);
  if (!newer.ok) return failStore("stopRecurring", newer.error, MESSAGES);
  if (newer.value) return fail(NEWER_ENTRY_MESSAGE);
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
  const newer = await newerEntryStands(store, row.value);
  if (!newer.ok) return failStore("resumeRecurring", newer.error, MESSAGES);
  if (newer.value) return fail(NEWER_ENTRY_MESSAGE);
  const resumed = await applyOwnEnd(store, userId, seriesWrites([], { kind: "resume", row: row.value }));
  if (!resumed.ok) return failStore("resumeRecurring", resumed.error, MESSAGES);
  if (!resumed.value) return fail("That isn't a repeating expense any more.");

  return ok(PAGES.dashboard, PAGES.transactions, PAGES.editTransaction);
}

/** The end date only counts on a series' newest row, so a stale row can't take one. */
const NEWER_ENTRY_MESSAGE = "A newer entry stands for this now.";

async function newerEntryStands(store: Store, row: TransactionRecord | null) {
  if (!row || row.recurrence === "once") return stored(false);
  const series = await store.transactions.listSeries([row]);
  if (!series.ok) return series;
  return stored(!standsFor(row, series.value));
}

/** No writes means there was no repeating expense to stop or resume. */
function applyOwnEnd(store: Store, userId: string, writes: EndsOnWrite[]) {
  return writes.length > 0 ? applyEnds(store, userId, writes) : Promise.resolve(stored(false));
}

/** Read the series once, then apply what the change takes. */
async function applySeriesChange(store: Store, userId: string, change: SeriesChange & { kind: "create" }) {
  const series = await store.transactions.listSeries([change.was]);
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

/** The row saved but a series step after it didn't: log why, tell the user what's left. */
function seriesNotUpdated(action: string, error: StoreError): WriteResult {
  logStoreError(action, error);
  return fail(SERIES_NOT_UPDATED_MESSAGE, PAGES.dashboard, PAGES.transactions, PAGES.editTransaction);
}

function logIfFailed(action: string, result: StoreResult<unknown>) {
  if (!result.ok) logStoreError(action, result.error);
}

/** A carry that came back ok but matched no row left the stop where it was. */
function logIfUnlanded(action: string, result: StoreResult<unknown>) {
  if (result.ok && result.value === false) console.error(`${action} landed on no row`);
}
