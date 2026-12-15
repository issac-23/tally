/**
 * What comes in each month.
 *
 * A single `monthly_salary` said one number, forever. Real income is a set
 * of things with their own cadences — a paycheck every two weeks, a retainer
 * every month, a dividend twice a year.
 */

import { addDays, latestDayOnEarth, monthKey } from "./calendar";
import { RECURRENCE_OPTIONS, monthlyEquivalent } from "./recurrence";
import {
  type Field,
  optionalIsoDate,
  positiveMoney,
  recurrenceField,
  requiredText,
} from "./fields";
import { MAX_INCOME_NAME_LENGTH } from "./limits";

/**
 * The cadences income can have.
 *
 * "One-off" and "daily" are dropped: a single payment isn't a source, and
 * nobody is paid daily. Sharing the rest with expenses means a fortnightly
 * paycheck and a fortnightly bill are described the same way.
 */
export const INCOME_RECURRENCE_OPTIONS = RECURRENCE_OPTIONS.filter(
  (option) => option.value !== "once" && option.value !== "daily"
);

export interface IncomeSource {
  id: string;
  name: string;
  amount: number | string;
  recurrence: string;
  /** Null means it's already running. */
  starts_on?: string | null;
  /** Null means no end in sight. */
  ends_on?: string | null;
  /** Any day it pays out, past or future; the upcoming list steps from it. */
  pay_on?: string | null;
}

/**
 * Whether a source pays out during the calendar month containing `date`.
 *
 * Compared at month granularity, not day: a contract ending on the 14th
 * still pays that month, and treating it as already over would understate
 * the runway.
 */
export function isActiveIn(
  source: IncomeSource,
  date: Date,
  timeZone?: string
): boolean {
  const month = monthKey(date, timeZone);
  if (source.starts_on && monthKeyOf(source.starts_on) > month) return false;
  if (source.ends_on && monthKeyOf(source.ends_on) < month) return false;
  return true;
}

/**
 * Income for each of the next `months` months, index 0 being this one.
 *
 * The projection walks this rather than multiplying one number, which is
 * what makes a contract ending mid-window visible as a bend in the line.
 */
export function incomeByMonth(
  sources: IncomeSource[],
  months: number,
  from: Date = new Date(),
  timeZone?: string
): number[] {
  // The zone is used once, to find which month `from` is in — just after
  // midnight on the 1st, the server and the viewer can be in different ones.
  // The months after it are counted off that, and each one is built and read
  // back in the same zone, so handing the zone on would shift them twice.
  const [year, month] = monthKey(from, timeZone).split("-").map(Number);
  const schedule: number[] = [];
  for (let m = 0; m <= months; m++) {
    // Day 1 avoids the month-end rollover: adding a month to 31 March gives
    // 31 April, which is 1 May.
    schedule.push(monthlyIncome(sources, new Date(year, month - 1 + m, 1)));
  }
  return schedule;
}

/** YYYY-MM-DD → YYYY-MM, without going through Date and its timezones. */
function monthKeyOf(isoDate: string): string {
  return isoDate.slice(0, 7);
}

/** What one source contributes per month, whatever its cadence. */
export function sourceMonthlyAmount(source: IncomeSource): number {
  return monthlyEquivalent(source.amount, source.recurrence);
}

/** Everything paying out in the month containing `on`, combined. */
export function monthlyIncome(
  sources: IncomeSource[],
  on: Date = new Date(),
  timeZone?: string
): number {
  return sources
    .filter((s) => isActiveIn(s, on, timeZone))
    .reduce((sum, s) => sum + sourceMonthlyAmount(s), 0);
}

export interface IncomeInput {
  name: string;
  amount: number | string;
  recurrence: string;
  starts_on?: string | null;
  ends_on?: string | null;
  pay_on?: string | null;
}

export interface IncomeFields {
  name: string;
  amount: number;
  recurrence: string;
  starts_on: string | null;
  ends_on: string | null;
  pay_on: string | null;
}

export type IncomeValidation =
  | { ok: true; fields: IncomeFields }
  | { ok: false; error: string };

/** Postgres `date` has no year 0, and a typo'd year shouldn't be storable. */
const MIN_DATE = "1900-01-01";
/** About ten years ahead: far enough for any real contract, not a 9999 typo. */
const MAX_YEARS_AHEAD_DAYS = 3653;

function boundedDate(input: string | null | undefined, what: string, today: string): Field<string | null> {
  const date = optionalIsoDate(input, `That ${what} isn't a real date.`);
  if (!date.ok || date.value === null) return date;
  if (date.value < MIN_DATE) return { ok: false, error: `That ${what} is too far in the past.` };
  if (date.value > addDays(today, MAX_YEARS_AHEAD_DAYS)) {
    return { ok: false, error: `That ${what} is too far ahead.` };
  }
  return date;
}

/**
 * Checked here as well as by the CHECK constraints, so a bad value comes
 * back as a readable message instead of a Postgres error.
 */
export function validateIncomeInput(
  input: IncomeInput,
  today: string = latestDayOnEarth()
): IncomeValidation {
  const name = requiredText(
    input.name,
    MAX_INCOME_NAME_LENGTH,
    "name",
    "Give it a name."
  );
  if (!name.ok) return name;

  const amount = positiveMoney(input.amount);
  if (!amount.ok) return amount;

  const recurrence = recurrenceField(
    input.recurrence,
    "Pick how often it's paid.",
    INCOME_RECURRENCE_OPTIONS
  );
  if (!recurrence.ok) return recurrence;

  const startsOn = boundedDate(input.starts_on, "start date", today);
  if (!startsOn.ok) return startsOn;
  const endsOn = boundedDate(input.ends_on, "end date", today);
  if (!endsOn.ok) return endsOn;
  if (startsOn.value && endsOn.value && endsOn.value < startsOn.value) {
    return { ok: false, error: "It can't end before it starts." };
  }
  const payOn = boundedDate(input.pay_on, "pay day", today);
  if (!payOn.ok) return payOn;
  // Either would never be paid (income_sources_pay_on_in_range, migration 011).
  if (payOn.value && endsOn.value && payOn.value > endsOn.value) {
    return { ok: false, error: "The pay day can't be after it ends." };
  }
  if (payOn.value && startsOn.value && payOn.value < startsOn.value) {
    return { ok: false, error: "The pay day can't be before it starts." };
  }

  return {
    ok: true,
    fields: {
      name: name.value,
      amount: amount.value,
      recurrence: recurrence.value,
      starts_on: startsOn.value,
      ends_on: endsOn.value,
      pay_on: payOn.value,
    },
  };
}
