/**
 * What's coming up: every recurring charge and pay day in the next 30 days,
 * worked out from the rows already logged. Read-only; nothing is scheduled.
 *
 * Each occurrence is stepped from the anchor (anchor + k * cadence), never
 * from the previous occurrence, so rent on the 31st clamps to Feb 28 and is
 * back on Mar 31 the month after. Dates stay day keys throughout: day steps
 * go through addDays and month steps through plain year/month/day numbers,
 * so a daylight-saving change can't move a date.
 */

import { addDays, dayKey } from "./calendar";
import { labelFor, type RecurringRow } from "./commitments";
import type { IncomeSource } from "./income";
import { roundToCents } from "./limits";
import { recurrenceOption, recurringSeries, seriesKey, stoppedOn } from "./recurrence";

export interface UpcomingItem {
  key: string;
  date: string; // YYYY-MM-DD
  label: string;
  amount: number;
  kind: "charge" | "income";
  category: { id: string; name: string; icon: string; color: string } | null;
}

export interface UpcomingSummary {
  items: UpcomingItem[];
  /** First day of the window: today. */
  from: string;
  /** Last day of the window, inclusive. */
  to: string;
  charges: number;
  income: number;
  /** income - charges */
  net: number;
}

export const UPCOMING_DAYS = 30;

const DAY_STEPS: Record<string, number> = { daily: 1, weekly: 7, biweekly: 14 };
const MONTH_STEPS: Record<string, number> = {
  monthly: 1,
  quarterly: 3,
  semiannual: 6,
  yearly: 12,
};

const pad = (n: number) => String(n).padStart(2, "0");

// Day 0 of the next month is the last day of this one.
const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * The k-th occurrence after `anchor`, on `day` of the month (the anchor's own
 * day by default), or null for a cadence that doesn't repeat.
 */
function step(anchor: string, recurrence: string | null | undefined, k: number, day?: number): string | null {
  const value = recurrenceOption(recurrence).value;
  if (value in DAY_STEPS) return addDays(anchor, k * DAY_STEPS[value]);
  if (!(value in MONTH_STEPS)) return null;
  const [y, m, d] = anchor.split("-").map(Number);
  const index = m - 1 + k * MONTH_STEPS[value];
  const year = y + Math.floor(index / 12);
  const month = (index % 12) + 1;
  return `${year}-${pad(month)}-${pad(Math.min(day ?? d, lastDay(year, month)))}`;
}

/**
 * The day of month a series is meant for. A newest row on its month's last
 * day may be clamped (Feb 28 for a 31st bill), so the older rows of the same
 * series, newest first, tell: a later day wins, and a row not on its month's
 * end shows the row's own day is the real one (the bill moved).
 */
function intendedDay(row: RecurringRow, rows: RecurringRow[]): number {
  const [y, m, d] = row.date.split("-").map(Number);
  if (d !== lastDay(y, m)) return d;
  const key = seriesKey(row);
  const older = rows
    .filter((r) => r.date < row.date && seriesKey(r) === key)
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  for (const r of older) {
    const [ry, rm, rd] = r.date.split("-").map(Number);
    if (rd > d) return rd;
    if (rd !== lastDay(ry, rm)) return d;
  }
  return d;
}

/** Occurrences of a series from `first` (k), inside [today, to], that `keep` allows. */
export function occurrences(
  anchor: string,
  recurrence: string | null | undefined,
  first: number,
  today: string,
  to: string,
  keep: (date: string) => boolean,
  day?: number
): string[] {
  const dates: string[] = [];
  const value = recurrenceOption(recurrence).value;
  const [ay, am, ad] = anchor.split("-").map(Number);
  const [ty, tm, td] = today.split("-").map(Number);
  // Jump to one step before today: everything skipped is dated before today.
  let jump = 0;
  if (value in DAY_STEPS) {
    jump = Math.floor((Date.UTC(ty, tm - 1, td) - Date.UTC(ay, am - 1, ad)) / 864e5 / DAY_STEPS[value]);
  } else if (value in MONTH_STEPS) {
    jump = Math.floor((ty * 12 + tm - (ay * 12 + am)) / MONTH_STEPS[value]);
  }
  for (let k = Math.max(first, jump - 1); ; k++) {
    const date = step(anchor, recurrence, k, day);
    if (date === null || date > to) return dates;
    if (date >= today && keep(date)) dates.push(date);
  }
}

export function upcomingRecurring(
  rows: RecurringRow[],
  sources: (IncomeSource & { created_at?: string })[],
  today: string,
  timeZone?: string,
  days = UPCOMING_DAYS
): UpcomingSummary {
  const to = addDays(today, days - 1);
  const items: UpcomingItem[] = [];

  for (const row of recurringSeries(rows, today)) {
    // A row dated today is already logged; one dated later is a scheduled charge.
    const first = row.date > today ? 0 : 1;
    // A charge's ends_on is the first day it no longer counts.
    const dates = occurrences(
      row.date,
      row.recurrence,
      first,
      today,
      to,
      (date) => !stoppedOn(row, date),
      intendedDay(row, rows)
    );
    for (const date of dates) {
      items.push({
        key: `${seriesKey(row)}|${date}`,
        date,
        label: labelFor(row),
        amount: Number(row.amount),
        kind: "charge",
        category: row.category ?? null,
      });
    }
  }

  for (const source of sources) {
    // Its pay day, else the day it starts, else the day it was added.
    const anchor =
      source.pay_on || source.starts_on || (source.created_at ? dayKey(new Date(source.created_at), timeZone) : null);
    if (!anchor) continue;
    // A pay day ahead of today is only one date of a running cadence, so walk
    // the anchor back (a year for month cadences, which all divide 12) to keep
    // the earlier pay days; the starts_on check below still holds them back.
    let from = anchor;
    let day: number | undefined;
    if (source.pay_on && anchor > today) {
      const cadence = DAY_STEPS[recurrenceOption(source.recurrence).value];
      if (cadence) {
        // Back to the last pay day before today, in one jump.
        const [ay, am, ad] = anchor.split("-").map(Number);
        const [ty, tm, td] = today.split("-").map(Number);
        const ahead = (Date.UTC(ay, am - 1, ad) - Date.UTC(ty, tm - 1, td)) / 864e5;
        from = addDays(anchor, -(Math.floor(ahead / cadence) + 1) * cadence);
      } else {
        const [y, , d] = anchor.split("-").map(Number);
        const year = Math.min(y, Number(today.slice(0, 4)) - 1);
        from = `${year}${anchor.slice(4)}`;
        day = d; // a Feb 29 anchor moved to a common year keeps its day
      }
    }
    // Income's ends_on is the last pay day, so it counts.
    const dates = occurrences(
      from,
      source.recurrence,
      0,
      today,
      to,
      (date) => (!source.starts_on || date >= source.starts_on) && (!source.ends_on || date <= source.ends_on),
      day
    );
    for (const date of dates) {
      items.push({
        key: `income|${source.id}|${date}`,
        date,
        label: source.name,
        amount: Number(source.amount),
        kind: "income",
        category: null,
      });
    }
  }

  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  items.sort(
    (a, b) =>
      cmp(a.date, b.date) ||
      (a.kind === b.kind ? 0 : a.kind === "charge" ? -1 : 1) ||
      cmp(a.label, b.label)
  );

  const sum = (kind: UpcomingItem["kind"]) =>
    items.filter((i) => i.kind === kind).reduce((total, i) => total + i.amount, 0);
  const charges = sum("charge");
  const income = sum("income");

  return {
    items,
    from: today,
    to,
    charges: roundToCents(charges),
    income: roundToCents(income),
    net: roundToCents(income - charges),
  };
}
