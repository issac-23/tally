/**
 * Writing expenses: create, edit, delete.
 *
 * Owns the order every one of them follows (validate, check the category is
 * one the user may use, write, map what the store says) and what each change
 * makes stale. The actions in app/(dashboard)/transactions are adapters over
 * this.
 */

import { latestDayOnEarth } from "@/lib/utils/calendar";
import { recurringSeries, seriesKey } from "@/lib/utils/recurrence";
import { MAX_TRANSACTIONS, rowLimitMessage } from "@/lib/utils/limits";
import {
  validateTransactionInput,
  type TransactionInput,
} from "@/lib/utils/transaction-input";
import { stored, type TransactionRecord } from "@/lib/store/types";
import type { TransactionFields } from "@/lib/utils/transaction-input";
import { logAndFail } from "@/lib/utils/errors";
import { canUseCategory, CATEGORY_UNAVAILABLE_MESSAGE } from "./category-access";
import { fail, failStore, ok, PAGES, type Store, type WriteResult } from "./write";

// The form defaults to the browser's today, which can be a day ahead of the
// server's. A date is only "in the future" once no time zone has reached it.
function validate(input: TransactionInput) {
  return validateTransactionInput(input, latestDayOnEarth());
}

const MESSAGES = {
  rowLimit: rowLimitMessage(MAX_TRANSACTIONS, "expenses"),
};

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
  const was = await newestOfSeries(store, validated.fields);

  const added = await store.transactions.add(userId, validated.fields);
  if (!added.ok) return failStore("createTransaction", added.error, MESSAGES);

  const stop = was.ok && was.value?.ends_on
    ? await keepStopOnBackfill(store, userId, was.value, was.value.ends_on, validated.fields)
    : was;
  // The row itself saved, so don't report the create as failed over this.
  if (!stop.ok) {
    logAndFail("createTransaction carry stop", stop.error.kind === "failed" ? stop.error.cause : stop.error);
  }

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

  // The store says whether anything matched, so a wrong id can't report
  // success against zero rows.
  const updated = await store.transactions.update(userId, id, validated.fields);
  if (!updated.ok) return failStore("updateTransaction", updated.error, MESSAGES);
  if (!updated.value) return fail("That expense no longer exists.");

  if (before.value) {
    const kept = await keepSeriesTogether(store, userId, before.value, validated.fields);
    // The row itself saved, so don't report the edit as failed over this.
    if (!kept.ok) {
      logAndFail("updateTransaction retag", kept.error.kind === "failed" ? kept.error.cause : kept.error);
    }
    // A one-off leaves its series, so its stop moves on as on a delete.
    const stop = validated.fields.recurrence === "once"
      ? await keepStopOnLeave(store, userId, before.value)
      : await keepStopOnRedate(store, userId, before.value, validated.fields);
    if (!stop.ok) {
      logAndFail("updateTransaction carry stop", stop.error.kind === "failed" ? stop.error.cause : stop.error);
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
  const kept = await keepStopOnDelete(store, userId, id);
  if (!kept.ok) logAndFail("deleteTransaction carry stop", kept.error.kind === "failed" ? kept.error.cause : kept.error);

  const removed = await store.transactions.remove(userId, id);
  if (!removed.ok) return failStore("deleteTransaction", removed.error);

  return ok(PAGES.dashboard, PAGES.transactions, PAGES.editTransaction);
}

/**
 * Carry a change to what identifies a commitment back through its history.
 *
 * A series is keyed on recurrence, category and merchant, so retyping the
 * merchant on the newest row would otherwise leave the older rows behind as
 * a second series that keeps counting. When the row being edited is the one
 * that stands for its series, the earlier rows follow it. Editing an older
 * row moves just that row, since that is what was asked for.
 */
async function keepSeriesTogether(
  store: Store,
  userId: string,
  before: TransactionRecord,
  after: TransactionFields
) {
  const unchanged = stored(undefined);
  if (before.recurrence === "once") return unchanged;
  // Cancelling is what Stop repeating is for; a one-off edit shouldn't
  // rewrite the earlier rows' history.
  if (after.recurrence === "once") return unchanged;

  const afterKey = seriesKey({
    recurrence: after.recurrence,
    category_id: after.category_id,
    merchant: after.merchant,
  });
  if (seriesKey(before) === afterKey) return unchanged;

  const recurring = await store.transactions.listRecurring();
  if (!recurring.ok) return recurring;

  // The edit has landed, so look the series up by its old key in the old data.
  const members = recurring.value.filter((t) => seriesKey(t) === seriesKey(before));
  const standsFor = recurringSeries([before, ...members])[0];
  if (standsFor?.id !== before.id) return unchanged;

  const earlier = members.filter((t) => t.id !== before.id).map((t) => t.id);
  return store.transactions.retag(userId, earlier, after);
}

/**
 * A stop lives on the newest row of its series, so when that row goes away or
 * moves, the stop moves to the row that now stands for the series. Not when
 * that row is dated after the end day: logging it again resumes it.
 */
async function carryEnd(store: Store, userId: string, day: string, to: TransactionRecord | undefined) {
  if (!to || day < to.date) return stored(false);
  return store.transactions.setEndsOn(userId, to.id, day);
}

async function keepStopOnDelete(store: Store, userId: string, id: string) {
  const row = await store.transactions.get(userId, id);
  if (!row.ok || !row.value) return row;
  return keepStopOnLeave(store, userId, row.value);
}

/** `row` is leaving its series (deleted, or made a one-off), as it was before. */
async function keepStopOnLeave(store: Store, userId: string, row: TransactionRecord) {
  const end = row.ends_on;
  if (!end || row.recurrence === "once") return stored(undefined);

  const recurring = await store.transactions.listRecurring();
  if (!recurring.ok) return recurring;
  const others = recurring.value.filter(
    (t) => t.id !== row.id && seriesKey(t) === seriesKey(row)
  );
  // An end date left on an older row isn't the series' stop.
  if (recurringSeries([row, ...others])[0]?.id !== row.id) return stored(undefined);
  return carryEnd(store, userId, end, recurringSeries(others)[0]);
}

async function keepStopOnRedate(
  store: Store,
  userId: string,
  before: TransactionRecord,
  after: TransactionFields
) {
  const unchanged = stored(undefined);
  if (after.recurrence === "once") return unchanged;
  // A one-off made repeating, or a merchant or category change, joins this
  // series rather than moving within it.
  const stayed = seriesKey(before) === seriesKey(after);
  if (stayed && before.date === after.date) return unchanged;

  const recurring = await store.transactions.listRecurring();
  if (!recurring.ok) return recurring;
  const members = recurring.value.filter((t) => seriesKey(t) === seriesKey(after));
  const now = recurringSeries(members)[0];
  // Which row stood for the series before the edit, in the new key.
  const was = recurringSeries(
    members.flatMap((t) => (t.id !== before.id ? [t] : stayed ? [{ ...t, date: before.date }] : []))
  )[0];
  // An end date left on an older row isn't a stop, so it mustn't stop the
  // series that row now stands for.
  const oldMembers = recurring.value.filter((t) => t.id !== before.id && seriesKey(t) === seriesKey(before));
  const stale = !!before.ends_on && recurringSeries([before, ...oldMembers])[0]?.id !== before.id;
  if (stale && now?.id === before.id) {
    const cleared = await store.transactions.setEndsOn(userId, before.id, null);
    if (!cleared.ok) return cleared;
  }
  if (!now || !was?.ends_on || was.id === now.id) return unchanged;

  // When two stops meet, the earlier one wins.
  const own = now.id === before.id && !stale ? before.ends_on : null;
  const carried = own && own < was.ends_on
    ? stored(true)
    : await carryEnd(store, userId, was.ends_on, now);
  if (!carried.ok || !carried.value) return carried;
  return store.transactions.setEndsOn(userId, was.id, null);
}

async function newestOfSeries(store: Store, fields: TransactionFields) {
  if (fields.recurrence === "once") return stored(undefined);
  const recurring = await store.transactions.listRecurring();
  if (!recurring.ok) return recurring;
  return stored(recurringSeries(recurring.value.filter((t) => seriesKey(t) === seriesKey(fields)))[0]);
}

/** A row logged into a stopped series that now stands for it takes the stop. */
async function keepStopOnBackfill(
  store: Store,
  userId: string,
  was: TransactionRecord,
  end: string,
  fields: TransactionFields
) {
  const now = await newestOfSeries(store, fields);
  if (!now.ok || !now.value || now.value.id === was.id) return now;
  const carried = await carryEnd(store, userId, end, now.value);
  if (!carried.ok || !carried.value) return carried;
  return store.transactions.setEndsOn(userId, was.id, null);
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

  const stopped = await store.transactions.setEndsOn(userId, id, today);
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

  const resumed = await store.transactions.setEndsOn(userId, id, null);
  if (!resumed.ok) return failStore("resumeRecurring", resumed.error, MESSAGES);
  if (!resumed.value) return fail("That isn't a repeating expense any more.");

  return ok(PAGES.dashboard, PAGES.transactions, PAGES.editTransaction);
}
