/**
 * Spending aggregations from a list of transactions.
 * All amounts are positive numbers (expenses).
 *
 * Every window is cut from the day `now` falls on. `timeZone` says whose day
 * that is: pass the viewer's, or the windows are the server's and a US
 * evening lands on tomorrow. See lib/utils/calendar.ts.
 */

import { today as todayIn, windowStart } from "@/lib/utils/calendar";
import {
  recurrenceOption,
  recurringMonthlyTotal,
} from "@/lib/utils/recurrence";

interface AmountDated {
  amount: number | string;
  date: string; // YYYY-MM-DD
}

/** Whether a stored date sits inside the window that starts at `start`. */
function isOnOrAfter(dateStr: string, start: string): boolean {
  // Both are YYYY-MM-DD, which orders correctly as text. Nothing is parsed,
  // so there's no UTC-midnight trap to fall into.
  return dateStr >= start;
}

/**
 * Total spent in the last 30 days. Used as the baseline for runway math.
 * Returns 0 if there are no transactions in the window.
 */
export function monthlyAverageSpend(
  transactions: AmountDated[],
  now: Date = new Date(),
  timeZone?: string
): number {
  const cutoff = windowStart(todayIn(now, timeZone), 30);
  return transactions
    .filter((t) => isOnOrAfter(t.date, cutoff))
    .reduce((sum, t) => sum + Number(t.amount), 0);
}

/**
 * What the user is committed to spending per month — the figure the runway
 * and projection are built on.
 *
 * This deliberately differs from monthlyAverageSpend, which reports what was
 * actually spent in the last 30 days and stays the number behind the summary
 * tiles and breakdowns. Runway needs a forward-looking rate instead:
 *
 *  - one-off expenses count only while they sit in the 30-day window;
 *  - standing commitments count at their monthly equivalent every month,
 *    whenever they were last logged, so a yearly bill spreads over the year
 *    rather than wrecking the runway on the day it lands.
 *
 * Recurring rows are excluded from the window sum so they aren't counted
 * twice in the month they happen to fall in.
 */
export function monthlyBurnRate(
  recentTransactions: Array<AmountDated & { recurrence?: string | null }>,
  recurringTransactions: Parameters<typeof recurringMonthlyTotal>[0],
  todayKey: string = todayIn()
): number {
  const cutoff = windowStart(todayKey, 30);

  const oneOff = recentTransactions
    .filter((t) => recurrenceOption(t.recurrence).perMonth === 0)
    .filter((t) => isOnOrAfter(t.date, cutoff))
    .reduce((sum, t) => sum + Number(t.amount), 0);

  return oneOff + recurringMonthlyTotal(recurringTransactions, todayKey);
}

/**
 * Today / this week (last 7 days) / this month (last 30 days) totals.
 */
export function spendingSummary(
  transactions: AmountDated[],
  now: Date = new Date(),
  timeZone?: string
): {
  today: number;
  this_week: number;
  this_month: number;
} {
  const todayStart = todayIn(now, timeZone);
  const weekStart = windowStart(todayStart, 7);
  const monthStart = windowStart(todayStart, 30);

  let today = 0;
  let thisWeek = 0;
  let thisMonth = 0;

  for (const t of transactions) {
    const amount = Number(t.amount);
    // A row dated after today (entry allows the day ahead of UTC) isn't spent yet.
    if (t.date > todayStart) continue;
    if (isOnOrAfter(t.date, todayStart)) today += amount;
    if (isOnOrAfter(t.date, weekStart)) thisWeek += amount;
    if (isOnOrAfter(t.date, monthStart)) thisMonth += amount;
  }

  return { today, this_week: thisWeek, this_month: thisMonth };
}
