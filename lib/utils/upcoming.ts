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
import { recurrenceOption, recurringSeries, seriesKey } from "./recurrence";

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

/** The k-th occurrence after `anchor`, or null for a cadence that doesn't repeat. */
function step(anchor: string, recurrence: string | null | undefined, k: number): string | null {
  const value = recurrenceOption(recurrence).value;
  if (value in DAY_STEPS) return addDays(anchor, k * DAY_STEPS[value]);
  if (!(value in MONTH_STEPS)) return null;
  // shortcut: stepped from the newest row's own day, so a clamped row (Feb 28 for a 31st bill) keeps later dates on the 28th; store the original day if it matters.
  const [y, m, d] = anchor.split("-").map(Number);
  const index = m - 1 + k * MONTH_STEPS[value];
  const year = y + Math.floor(index / 12);
  const month = (index % 12) + 1;
  // Day 0 of the next month is the last day of this one.
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${pad(month)}-${pad(Math.min(d, last))}`;
}

/** Occurrences of a series from `first` (k), inside [today, to], that `keep` allows. */
function occurrences(
  anchor: string,
  recurrence: string | null | undefined,
  first: number,
  today: string,
  to: string,
  keep: (date: string) => boolean
): string[] {
  const dates: string[] = [];
  for (let k = first; ; k++) {
    const date = step(anchor, recurrence, k);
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
    const dates = occurrences(row.date, row.recurrence, first, today, to, (date) => !row.ends_on || date < row.ends_on);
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
    // shortcut: pay day guessed from the day it was added; add a pay-day field if wrong.
    const anchor =
      source.starts_on || (source.created_at ? dayKey(new Date(source.created_at), timeZone) : null);
    if (!anchor) continue;
    // Income's ends_on is the last pay day, so it counts.
    const dates = occurrences(anchor, source.recurrence, 0, today, to, (date) => !source.ends_on || date <= source.ends_on);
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
