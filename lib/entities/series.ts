/**
 * Where a recurring series' stop lives when its rows change.
 *
 * A stop is the ends_on on the row that stands for its series (the newest).
 * When that row goes away, moves, or another row overtakes it, the stop has
 * to move with the series. This decides which ends_on writes that takes; the
 * caller reads the rows once and applies the writes in order.
 *
 * Pure: no store, no clock.
 */

import { recurringSeries, seriesKey } from "@/lib/utils/recurrence";
import type { TransactionRecord } from "@/lib/store/types";
import type { TransactionFields } from "@/lib/utils/transaction-input";

/** One setEndsOn to apply: a day stops the series there, null clears it. */
export interface EndsOnWrite {
  id: string;
  day: string | null;
}

export type SeriesChange =
  /** `was` stood for the series before the add; rows are read after it. */
  | { kind: "create"; was: TransactionRecord }
  /**
   * Rows are read after the update. `retagged` is what retag actually moved
   * to the new key (none when it failed), so the rules see what's stored.
   */
  | {
      kind: "edit";
      before: TransactionRecord;
      after: TransactionFields;
      retagged: string[];
      /** The stop the edited row held before the edit, even if the edit resumed it. */
      stop?: string | null;
    }
  /** Rows are read before the remove. */
  | { kind: "delete"; row: TransactionRecord }
  /** The viewer's day is the first day it no longer counts. */
  | { kind: "stop"; row: TransactionRecord | null; day: string }
  | { kind: "resume"; row: TransactionRecord | null };

type Keyed = Parameters<typeof seriesKey>[0];

/**
 * The row that stands for `of`'s series in `rows`: its newest. On a date tie
 * the one that comes first in `rows` wins, so callers choose by ordering.
 */
export function seriesHead<T extends TransactionRecord>(rows: T[], of: Keyed): T | undefined {
  return recurringSeries(rows.filter((t) => seriesKey(t) === seriesKey(of)))[0];
}

/** Whether `row` stands for its series among `rows`, winning any date tie. */
export function standsFor(row: TransactionRecord, rows: TransactionRecord[]): boolean {
  return seriesHead([row, ...rows.filter((t) => t.id !== row.id)], row)?.id === row.id;
}

/**
 * Carry a change to what identifies a commitment back through its history.
 *
 * A series is keyed on recurrence, category and merchant, so retyping the
 * merchant on the newest row would otherwise leave the older rows behind as
 * a second series that keeps counting. When the row being edited is the one
 * that stands for its series, the earlier rows follow it. Editing an older
 * row moves just that row, since that is what was asked for.
 *
 * Returns the ids to retag; rows are read after the update.
 */
export function seriesRetag(
  rows: TransactionRecord[],
  before: TransactionRecord,
  after: TransactionFields
): string[] {
  if (before.recurrence === "once") return [];
  // Cancelling is what Stop repeating is for; a one-off edit shouldn't
  // rewrite the earlier rows' history.
  if (after.recurrence === "once") return [];
  if (seriesKey(before) === seriesKey(after)) return [];

  // The edit has landed, so look the series up by its old key in the old data.
  const members = rows.filter((t) => seriesKey(t) === seriesKey(before));
  if (!standsFor(before, members)) return [];
  return members.filter((t) => t.id !== before.id).map((t) => t.id);
}

/** The ends_on writes a change takes, in the order they must be applied. */
export function seriesWrites(rows: TransactionRecord[], change: SeriesChange): EndsOnWrite[] {
  switch (change.kind) {
    case "stop":
    case "resume": {
      // A one-off has nothing to end.
      if (!change.row || change.row.recurrence === "once") return [];
      return [{ id: change.row.id, day: change.kind === "stop" ? change.day : null }];
    }
    case "create":
      return backfill(rows, change.was);
    case "delete":
      return leave(rows, change.row);
    case "edit": {
      // A one-off leaves its series, so its stop moves on as on a delete.
      if (change.after.recurrence === "once") return leave(rows, change.before);
      const moved = new Set(change.retagged);
      const { after } = change;
      const stored = rows.map((t) =>
        moved.has(t.id)
          ? {
              ...t,
              category_id: after.category_id,
              category: null,
              merchant: after.merchant,
              recurrence: after.recurrence,
            }
          : t
      );
      return [...strand(rows, change.before, after, moved, change.stop ?? change.before.ends_on), ...redate(stored, change.before, after)];
    }
  }
}

/**
 * A stop lives on the newest row of its series, so when that row goes away or
 * moves, the stop moves to the row that now stands for the series. Not when
 * that row is dated after the end day: logging it again resumes it.
 */
function carryEnd(day: string, to: TransactionRecord | undefined): EndsOnWrite[] {
  if (!to || day < to.date) return [];
  return [{ id: to.id, day }];
}

/** Carry `was`'s stop to `to`, then clear it from `was`; nothing if the carry can't land. */
function moveEnd(day: string, was: TransactionRecord, to: TransactionRecord | undefined): EndsOnWrite[] {
  const carried = carryEnd(day, to);
  return carried.length ? [...carried, { id: was.id, day: null }] : [];
}

/** `row` is leaving its series (deleted, or made a one-off), as it was before. */
function leave(rows: TransactionRecord[], row: TransactionRecord): EndsOnWrite[] {
  const end = row.ends_on;
  if (!end || row.recurrence === "once") return [];

  const others = rows.filter((t) => t.id !== row.id && seriesKey(t) === seriesKey(row));
  // An end date left on an older row isn't the series' stop.
  if (!standsFor(row, others)) return [];
  return carryEnd(end, recurringSeries(others)[0]);
}

/**
 * A stopped head moved to a new key but the retag didn't land, so the older
 * rows stay under the old key as a series of their own. The edited row keeps
 * its stop (it was stopped); the older series gets the same stop on its newest
 * row too, or it would count in the runway again. Both halves are the series
 * the user stopped, so the stop is copied, not moved.
 *
 * That also holds when the edit resumed the head: the older rows are then a
 * duplicate of it, not the series.
 */
function strand(
  rows: TransactionRecord[],
  before: TransactionRecord,
  after: TransactionFields,
  moved: Set<string>,
  end: string | null
): EndsOnWrite[] {
  if (!end) return [];
  const left = seriesRetag(rows, before, after).filter((id) => !moved.has(id));
  return carryEnd(end, recurringSeries(rows.filter((t) => left.includes(t.id)))[0]);
}

function redate(
  rows: TransactionRecord[],
  before: TransactionRecord,
  after: TransactionFields
): EndsOnWrite[] {
  // A one-off made repeating, or a merchant or category change, joins this
  // series rather than moving within it.
  const stayed = seriesKey(before) === seriesKey(after);
  if (stayed && before.date === after.date) return [];

  const members = rows.filter((t) => seriesKey(t) === seriesKey(after));
  const now = recurringSeries(members)[0];
  // Which row stood for the series before the edit, in the new key.
  const was = recurringSeries(
    members.flatMap((t) => (t.id !== before.id ? [t] : stayed ? [{ ...t, date: before.date }] : []))
  )[0];
  // An end date left on an older row isn't a stop, so it mustn't stop the
  // series that row now stands for.
  const oldMembers = rows.filter((t) => t.id !== before.id && seriesKey(t) === seriesKey(before));
  const stale = !!before.ends_on && !standsFor(before, oldMembers);
  const writes: EndsOnWrite[] =
    stale && now?.id === before.id ? [{ id: before.id, day: null }] : [];
  if (!now || !was?.ends_on || was.id === now.id) return writes;

  // When two stops meet, the earlier one wins.
  const own = now.id === before.id && !stale ? before.ends_on : null;
  if (own && own < was.ends_on) return [...writes, { id: was.id, day: null }];
  return [...writes, ...moveEnd(was.ends_on, was, now)];
}

/** A row logged into a stopped series that now stands for it takes the stop. */
function backfill(rows: TransactionRecord[], was: TransactionRecord): EndsOnWrite[] {
  if (!was.ends_on) return [];
  const now = seriesHead(rows, was);
  if (!now || now.id === was.id) return [];
  return moveEnd(was.ends_on, was, now);
}
