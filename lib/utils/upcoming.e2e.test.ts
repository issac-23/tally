/**
 * The next 30 days of recurring charges and income, end to end: seeded into
 * the in-memory store and read back through loadFinancialPicture, the same
 * path the dashboard takes.
 *
 * Ways it can fail, written down before the code:
 *  - a monthly series on the 31st lands on Mar 3 instead of Feb 28 (or Feb 29
 *    in a leap year), or on May 1 instead of Apr 30, or drifts after a short
 *    month and stays on the 28th/30th instead of going back to the 31st;
 *  - a yearly series on Feb 29 skips non-leap years or lands on Mar 1,
 *    instead of Feb 28, and doesn't come back to Feb 29 in the next leap year;
 *  - the newest row of a series is clamped (Feb 28 or Feb 29 for a 29th,
 *    30th or 31st bill, Nov 30 for a quarterly 31st, Feb 28 for a yearly
 *    Feb 29) and later dates stay on the clamped day instead of the day the
 *    older rows show;
 *  - a series that never clamps (the 15th, or the 28th all along) moves;
 *  - a bill really moved to the 28th or 30th (an older row on a day that
 *    isn't its month's end says so) goes back to the 31st;
 *  - a lone row on Feb 28 with nothing older to go by doesn't step from 28;
 *  - a row from another series (same merchant other cadence, other merchant
 *    same cadence) changes the day;
 *  - the day depends on the order the rows are passed in;
 *  - daily, weekly or biweekly steps are off by a day or skip a week;
 *  - quarterly, semiannual or yearly steps break crossing a year boundary
 *    (Nov -> Feb, Sep -> Mar, Dec -> Dec);
 *  - a daylight-saving day (US spring forward Mar 8 2026, fall back Nov 1
 *    2026) shifts a date by a day, or `today` is taken from UTC when the
 *    viewer in America/New_York is still on the evening before;
 *  - a stopped series (ends_on inside the window) still lists the occurrence
 *    dated exactly on its end day, or one after it, or drops the ones before;
 *  - a series whose end day is today or earlier still shows up;
 *  - a stopped series comes back through an older row that has no stop
 *    (the stop sits on the newest row only);
 *  - a newest row dated in the future is skipped, listed twice, ignores its
 *    stop, or shows up although it is beyond the window;
 *  - a newest row dated today is listed again today, or its next step is lost;
 *  - an occurrence due today from an older row is not listed today;
 *  - a one-off expense is listed;
 *  - two series with the same merchant and a different cadence collapse into
 *    one;
 *  - a changed amount (a rent raise) uses an older row's amount;
 *  - income: a future starts_on doesn't start on that day; a past starts_on
 *    is stepped wrong; an ends_on drops the pay on the last day itself
 *    (income's end day is inclusive, unlike a charge's); a source with no
 *    starts_on isn't anchored on the day it was added, in the viewer's zone;
 *    a source with neither crashes instead of being left out;
 *  - the label falls back wrongly (merchant, description, category name,
 *    "Recurring expense");
 *  - totals for charges, income and net are wrong or carry float noise
 *    instead of cents;
 *  - an account with nothing recurring crashes instead of an empty list;
 *  - the window edges: today (day 0) and day 29 are in, day 30 is out;
 *  - the artifact differs between runs (ordering, timestamps, line ends).
 */

import { describe, it, expect } from "vitest";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  createMemoryStore,
  type CategoryRow,
  type IncomeSourceRow,
  type MemoryData,
  type TransactionRow,
} from "@/lib/store/memory-store";
import { loadFinancialPicture } from "@/lib/finance/financial-picture";
import { upcomingRecurring, type UpcomingSummary } from "./upcoming";

const USER = "00000000-0000-4000-8000-000000000001";
const NY = "America/New_York";
const ARTIFACTS = path.join(process.cwd(), "e2e-artifacts");

function category(id: string, name: string): CategoryRow {
  return { id, name, user_id: null, is_preset: true, color: "#111111", icon: "tag", created_at: "2024-01-01T00:00:00.000Z" };
}

const CATEGORIES = [
  category("housing", "Housing"),
  category("fitness", "Fitness"),
  category("insurance", "Insurance"),
  category("utilities", "Utilities"),
  category("entertainment", "Entertainment"),
  category("food", "Food"),
  category("shopping", "Shopping"),
  category("transport", "Transport"),
];

let seq = 0;
function expense(
  date: string,
  amount: number,
  recurrence: string,
  fields: { merchant?: string; description?: string; category_id?: string; ends_on?: string } = {}
): TransactionRow {
  seq++;
  return {
    id: `t-${seq}`,
    user_id: USER,
    amount,
    date,
    recurrence,
    merchant: fields.merchant ?? null,
    description: fields.description ?? null,
    category_id: fields.category_id ?? null,
    ends_on: fields.ends_on ?? null,
    created_at: `2024-01-01T00:00:${String(seq % 60).padStart(2, "0")}.000Z`,
  };
}

function income(
  name: string,
  amount: number,
  recurrence: string,
  fields: { starts_on?: string; ends_on?: string; pay_on?: string; created_at?: string } = {}
): IncomeSourceRow {
  seq++;
  return {
    id: `i-${seq}`,
    user_id: USER,
    name,
    amount,
    recurrence,
    starts_on: fields.starts_on ?? null,
    ends_on: fields.ends_on ?? null,
    pay_on: fields.pay_on ?? null,
    created_at: fields.created_at ?? `2024-01-01T00:00:${String(seq % 60).padStart(2, "0")}.000Z`,
  };
}

async function upcoming(
  transactions: TransactionRow[],
  incomeSources: IncomeSourceRow[],
  now: Date,
  timeZone: string
): Promise<UpcomingSummary> {
  const data: MemoryData = {
    profile: { id: USER, savings_balance: 10000, onboarded: true },
    categories: CATEGORIES,
    transactions,
    incomeSources,
  };
  const result = await loadFinancialPicture(createMemoryStore({ viewerId: USER, data }), USER, now, timeZone);
  if (result.status !== "ready") throw new Error(`picture ${result.status}`);
  return result.picture.upcoming;
}

/** One line per item, so a failing case reads as a diff of dates. */
const lines = (u: UpcomingSummary) => u.items.map((i) => `${i.date} ${i.kind} ${i.label} ${i.amount}`);

// ------------------------------------------------------------ main scenario

// 21:30 on Jan 30 in New York, already Jan 31 in UTC. 2027 is not a leap year.
const MAIN_NOW = new Date("2027-01-31T02:30:00.000Z");

const mainAccount = () => ({
  transactions: [
    // Rent on the 31st, raised in December. The November row is dated the
    // 30th (no Nov 31), and anchoring on it would put rent on today, Jan 30.
    expense("2026-11-30", 1800, "monthly", { merchant: "Landlord", category_id: "housing" }),
    expense("2026-12-31", 1850, "monthly", { merchant: "Landlord", category_id: "housing" }),
    expense("2027-01-16", 45, "weekly", { merchant: "Iron Gym", category_id: "fitness" }),
    expense("2027-01-23", 45, "weekly", { merchant: "Iron Gym", category_id: "fitness" }),
    // Feb 29 2024, so Feb 28 in 2027.
    expense("2024-02-29", 1200, "yearly", { merchant: "Allstate", category_id: "insurance" }),
    expense("2026-11-05", 90.15, "quarterly", { merchant: "City Water", category_id: "utilities" }),
    // Stopped on Jan 15: the November row has no stop and would say Feb 15.
    expense("2026-11-15", 15.49, "monthly", { merchant: "Netflix", category_id: "entertainment" }),
    expense("2026-12-15", 15.49, "monthly", { merchant: "Netflix", category_id: "entertainment", ends_on: "2027-01-15" }),
    // Stopped inside the window: Feb 4 counts, Feb 11 (the end day) doesn't.
    expense("2027-01-28", 69.99, "weekly", { merchant: "HelloFresh", category_id: "food", ends_on: "2027-02-11" }),
    // Scheduled ahead: on its date; one stopped on its own date; one past the window.
    expense("2027-02-14", 210, "yearly", { merchant: "DMV", category_id: "transport" }),
    expense("2027-02-03", 49, "monthly", { merchant: "Coursera", ends_on: "2027-02-03" }),
    expense("2027-03-15", 300, "yearly", { merchant: "TurboTax" }),
    // Logged today: not again today, next on Feb 28 (30th clamped).
    expense("2027-01-30", 65, "monthly", { merchant: "Verizon", category_id: "utilities" }),
    expense("2027-02-01", 500, "once", { merchant: "Best Buy", category_id: "shopping" }),
    // Same merchant, two cadences: two series.
    expense("2027-01-05", 14.99, "monthly", { merchant: "Amazon", category_id: "shopping" }),
    expense("2026-02-10", 139, "yearly", { merchant: "Amazon", category_id: "shopping" }),
    // Label fallbacks: description, category name, nothing at all.
    expense("2027-01-12", 120, "monthly", { description: "Storage unit", category_id: "housing" }),
    expense("2026-12-25", 75.5, "monthly", { category_id: "utilities" }),
    expense("2026-08-14", 250, "semiannual"),
  ],
  incomeSources: [
    income("Paycheck", 2450.5, "biweekly", { starts_on: "2026-12-04" }),
    // ends_on is the last pay day, and it is paid.
    income("Acme retainer", 1500, "monthly", { starts_on: "2026-09-15", ends_on: "2027-02-15" }),
    income("New job", 5200, "monthly", { starts_on: "2027-02-22" }),
    // No start: added at 21:00 Nov 2 in New York (Nov 3 in UTC), so the 2nd.
    income("Rental income", 900, "monthly", { created_at: "2026-11-03T02:00:00.000Z" }),
    income("Old gig", 300, "monthly", { starts_on: "2026-06-10", ends_on: "2026-12-10" }),
  ],
});

const MAIN_ITEMS: [string, "charge" | "income", string, number, string | null][] = [
  ["2027-01-30", "charge", "Iron Gym", 45, "Fitness"],
  ["2027-01-31", "charge", "Landlord", 1850, "Housing"],
  ["2027-02-02", "income", "Rental income", 900, null],
  ["2027-02-04", "charge", "HelloFresh", 69.99, "Food"],
  ["2027-02-05", "charge", "Amazon", 14.99, "Shopping"],
  ["2027-02-05", "charge", "City Water", 90.15, "Utilities"],
  ["2027-02-06", "charge", "Iron Gym", 45, "Fitness"],
  ["2027-02-10", "charge", "Amazon", 139, "Shopping"],
  ["2027-02-12", "charge", "Storage unit", 120, "Housing"],
  ["2027-02-12", "income", "Paycheck", 2450.5, null],
  ["2027-02-13", "charge", "Iron Gym", 45, "Fitness"],
  ["2027-02-14", "charge", "DMV", 210, "Transport"],
  ["2027-02-14", "charge", "Recurring expense", 250, null],
  ["2027-02-15", "income", "Acme retainer", 1500, null],
  ["2027-02-20", "charge", "Iron Gym", 45, "Fitness"],
  ["2027-02-22", "income", "New job", 5200, null],
  ["2027-02-25", "charge", "Utilities", 75.5, "Utilities"],
  ["2027-02-26", "income", "Paycheck", 2450.5, null],
  ["2027-02-27", "charge", "Iron Gym", 45, "Fitness"],
  ["2027-02-28", "charge", "Allstate", 1200, "Insurance"],
  ["2027-02-28", "charge", "Landlord", 1850, "Housing"],
  ["2027-02-28", "charge", "Verizon", 65, "Utilities"],
];

const MAIN_CSV = `date,kind,name,amount
2027-01-30,charge,Iron Gym,45.00
2027-01-31,charge,Landlord,1850.00
2027-02-02,income,Rental income,900.00
2027-02-04,charge,HelloFresh,69.99
2027-02-05,charge,Amazon,14.99
2027-02-05,charge,City Water,90.15
2027-02-06,charge,Iron Gym,45.00
2027-02-10,charge,Amazon,139.00
2027-02-12,charge,Storage unit,120.00
2027-02-12,income,Paycheck,2450.50
2027-02-13,charge,Iron Gym,45.00
2027-02-14,charge,DMV,210.00
2027-02-14,charge,Recurring expense,250.00
2027-02-15,income,Acme retainer,1500.00
2027-02-20,charge,Iron Gym,45.00
2027-02-22,income,New job,5200.00
2027-02-25,charge,Utilities,75.50
2027-02-26,income,Paycheck,2450.50
2027-02-27,charge,Iron Gym,45.00
2027-02-28,charge,Allstate,1200.00
2027-02-28,charge,Landlord,1850.00
2027-02-28,charge,Verizon,65.00
total,charge,,6159.63
total,income,,12501.00
total,net,,6341.37
`;

describe("the next 30 days, through loadFinancialPicture", () => {
  it("lists a realistic account's charges and pay days, and leaves the list in e2e-artifacts", async () => {
    const { transactions, incomeSources } = mainAccount();
    const u = await upcoming(transactions, incomeSources, MAIN_NOW, NY);

    expect({ from: u.from, to: u.to }).toEqual({ from: "2027-01-30", to: "2027-02-28" });
    expect(u.items.map((i) => [i.date, i.kind, i.label, i.amount, i.category?.name ?? null])).toEqual(MAIN_ITEMS);
    expect(new Set(u.items.map((i) => i.key)).size).toBe(u.items.length);
    expect({ charges: u.charges, income: u.income, net: u.net }).toEqual({
      charges: 6159.63,
      income: 12501,
      net: 6341.37,
    });

    const csv =
      ["date,kind,name,amount"]
        .concat(u.items.map((i) => `${i.date},${i.kind},${i.label},${i.amount.toFixed(2)}`))
        .concat([
          `total,charge,,${u.charges.toFixed(2)}`,
          `total,income,,${u.income.toFixed(2)}`,
          `total,net,,${u.net.toFixed(2)}`,
        ])
        .join("\n") + "\n";
    const json =
      JSON.stringify(
        {
          from: u.from,
          to: u.to,
          charges: u.charges,
          income: u.income,
          net: u.net,
          items: u.items.map((i) => ({
            date: i.date,
            kind: i.kind,
            name: i.label,
            amount: i.amount,
            category: i.category?.name ?? null,
          })),
        },
        null,
        2
      ) + "\n";

    mkdirSync(ARTIFACTS, { recursive: true });
    writeFileSync(path.join(ARTIFACTS, "upcoming-30-days.csv"), csv);
    writeFileSync(path.join(ARTIFACTS, "upcoming-30-days.json"), json);

    expect(readFileSync(path.join(ARTIFACTS, "upcoming-30-days.csv"), "utf8")).toBe(MAIN_CSV);
    // Compared as text, so key order, indentation and the final newline are pinned too.
    const expectedJson =
      JSON.stringify(
        {
          from: "2027-01-30",
          to: "2027-02-28",
          charges: 6159.63,
          income: 12501,
          net: 6341.37,
          items: MAIN_ITEMS.map(([date, kind, name, amount, category]) => ({ date, kind, name, amount, category })),
        },
        null,
        2
      ) + "\n";
    expect(readFileSync(path.join(ARTIFACTS, "upcoming-30-days.json"), "utf8")).toBe(expectedJson);
  });

  const cases: {
    name: string;
    now: string;
    zone: string;
    window: [string, string];
    transactions: () => TransactionRow[];
    incomeSources?: () => IncomeSourceRow[];
    expected: string[];
  }[] = [
    {
      name: "leap year: the 31st lands on Feb 29, and a Feb 29 yearly bill is back on Feb 29",
      now: "2028-01-31T12:00:00.000Z",
      zone: "UTC",
      window: ["2028-01-31", "2028-02-29"],
      transactions: () => [
        expense("2027-12-31", 1850, "monthly", { merchant: "Landlord" }),
        expense("2024-02-29", 1200, "yearly", { merchant: "Allstate" }),
      ],
      expected: [
        "2028-01-31 charge Landlord 1850",
        "2028-02-29 charge Allstate 1200",
        "2028-02-29 charge Landlord 1850",
      ],
    },
    {
      name: "no drift: back on Mar 31 after clamping to Feb 28",
      now: "2027-03-02T12:00:00.000Z",
      zone: "UTC",
      window: ["2027-03-02", "2027-03-31"],
      transactions: () => [expense("2027-01-31", 1850, "monthly", { merchant: "Landlord" })],
      expected: ["2027-03-31 charge Landlord 1850"],
    },
    {
      name: "a 30-day month clamps the 31st to Apr 30 and the next is past the window",
      now: "2027-04-15T12:00:00.000Z",
      zone: "UTC",
      window: ["2027-04-15", "2027-05-14"],
      transactions: () => [expense("2027-03-31", 1850, "monthly", { merchant: "Landlord" })],
      expected: ["2027-04-30 charge Landlord 1850"],
    },
    {
      name: "spring forward: evening of Mar 7 in New York, already Mar 8 in UTC",
      now: "2026-03-08T03:30:00.000Z",
      zone: NY,
      window: ["2026-03-07", "2026-04-05"],
      transactions: () => [
        expense("2026-02-28", 45, "weekly", { merchant: "Iron Gym" }),
        // Logged today, stopped on the 11th.
        expense("2026-03-07", 12, "daily", { merchant: "Parking", ends_on: "2026-03-11" }),
        expense("2026-02-22", 80, "biweekly", { merchant: "Cleaner" }),
        expense("2026-02-08", 30, "monthly", { merchant: "Gas" }),
      ],
      incomeSources: () => [income("Retainer", 1000, "monthly", { starts_on: "2026-01-08" })],
      expected: [
        "2026-03-07 charge Iron Gym 45",
        "2026-03-08 charge Cleaner 80",
        "2026-03-08 charge Gas 30",
        "2026-03-08 charge Parking 12",
        "2026-03-08 income Retainer 1000",
        "2026-03-09 charge Parking 12",
        "2026-03-10 charge Parking 12",
        "2026-03-14 charge Iron Gym 45",
        "2026-03-21 charge Iron Gym 45",
        "2026-03-22 charge Cleaner 80",
        "2026-03-28 charge Iron Gym 45",
        "2026-04-04 charge Iron Gym 45",
        "2026-04-05 charge Cleaner 80",
      ],
    },
    {
      name: "fall back: evening of Oct 31 in New York, already Nov 1 in UTC; day 30 is out",
      now: "2026-11-01T03:30:00.000Z",
      zone: NY,
      window: ["2026-10-31", "2026-11-29"],
      transactions: () => [
        expense("2026-10-30", 12, "daily", { merchant: "Parking", ends_on: "2026-11-03" }),
        expense("2026-10-25", 45, "weekly", { merchant: "Iron Gym" }),
        expense("2026-08-15", 90, "quarterly", { merchant: "City Water" }),
        expense("2025-11-29", 99, "yearly", { merchant: "Costco" }),
        // Day 30 of the window, Nov 30: out.
        expense("2026-10-30", 20, "monthly", { merchant: "iCloud" }),
        // Ended today: gone, though it would be due Nov 5.
        expense("2026-10-05", 15.49, "monthly", { merchant: "Netflix", ends_on: "2026-10-31" }),
      ],
      expected: [
        "2026-10-31 charge Parking 12",
        "2026-11-01 charge Iron Gym 45",
        "2026-11-01 charge Parking 12",
        "2026-11-02 charge Parking 12",
        "2026-11-08 charge Iron Gym 45",
        "2026-11-15 charge City Water 90",
        "2026-11-15 charge Iron Gym 45",
        "2026-11-22 charge Iron Gym 45",
        "2026-11-29 charge Costco 99",
        "2026-11-29 charge Iron Gym 45",
      ],
    },
    {
      name: "quarterly, semiannual and yearly across the new year",
      now: "2026-12-20T12:00:00.000Z",
      zone: "UTC",
      window: ["2026-12-20", "2027-01-18"],
      transactions: () => [
        expense("2026-10-01", 90, "quarterly", { merchant: "City Water" }),
        expense("2026-07-10", 250, "semiannual", { merchant: "Car insurance" }),
        expense("2025-12-25", 99, "yearly", { merchant: "Costco" }),
        expense("2026-11-30", 1850, "monthly", { merchant: "Landlord" }),
      ],
      incomeSources: () => [
        income("Dividend", 400, "semiannual", { starts_on: "2026-07-15" }),
        income("Bonus", 3000, "yearly", { starts_on: "2025-01-18" }),
        // Last pay Dec 22, paid; nothing in January.
        income("Contract", 2000, "monthly", { starts_on: "2026-06-22", ends_on: "2026-12-22" }),
      ],
      expected: [
        "2026-12-22 income Contract 2000",
        "2026-12-25 charge Costco 99",
        "2026-12-30 charge Landlord 1850",
        "2027-01-01 charge City Water 90",
        "2027-01-10 charge Car insurance 250",
        "2027-01-15 income Dividend 400",
        "2027-01-18 income Bonus 3000",
      ],
    },
    {
      name: "a 31st bill whose newest row is clamped to Feb 28",
      now: "2027-03-15T12:00:00.000Z",
      zone: "UTC",
      window: ["2027-03-15", "2027-04-13"],
      transactions: () => [
        expense("2027-01-31", 1850, "monthly", { merchant: "Landlord" }),
        expense("2027-02-28", 1850, "monthly", { merchant: "Landlord" }),
      ],
      expected: ["2027-03-31 charge Landlord 1850"],
    },
    {
      name: "an account with nothing recurring",
      now: "2027-01-31T02:30:00.000Z",
      zone: NY,
      window: ["2027-01-30", "2027-02-28"],
      transactions: () => [expense("2027-01-29", 12, "once", { merchant: "Lunch" })],
      expected: [],
    },
  ];

  it.each(cases)("$name", async (c) => {
    const u = await upcoming(c.transactions(), c.incomeSources?.() ?? [], new Date(c.now), c.zone);
    expect([u.from, u.to]).toEqual(c.window);
    expect(lines(u)).toEqual(c.expected);
  });
});

/**
 * A source's pay day (pay_on, migration 011): any date it pays out, past or
 * future. It anchors every cadence, ahead of starts_on and the day it was added.
 *
 * Ways it can fail, written down before the code:
 *  - pay_on is set and starts_on empty, but the dates still follow created_at
 *    (weekly, biweekly, monthly across a month boundary and the 31st clamping
 *    to Feb 28, yearly);
 *  - starts_on or created_at wins over pay_on;
 *  - a pay_on years back is stepped wrong, or only its first steps are listed;
 *  - a pay_on in the future hides the earlier pay days of its running cadence,
 *    or lists any before starts_on;
 *  - pay days after ends_on are listed, or the one on ends_on itself is dropped.
 * Each pay_on below is out of phase with its created_at and starts_on, so the
 * old anchor gives different dates.
 */
describe("pay day (pay_on), through loadFinancialPicture", () => {
  // A Tuesday, Nov 3 2026 in New York.
  const ADDED = "2026-11-03T17:00:00.000Z";
  const paid = (
    name: string,
    amount: number,
    recurrence: string,
    fields: { pay_on: string; starts_on?: string; ends_on?: string }
  ) => income(name, amount, recurrence, { created_at: ADDED, ...fields });

  const cases: { name: string; incomeSources: () => IncomeSourceRow[]; expected: string[] }[] = [
    {
      name: "weekly, biweekly, monthly and yearly follow pay_on, not the day the source was added",
      incomeSources: () => [
        // Fridays.
        paid("Wages", 500, "weekly", { pay_on: "2027-01-08" }),
        paid("Fortnightly", 1000, "biweekly", { pay_on: "2027-01-15" }),
        // The 31st: Jan 31, then Feb 28.
        paid("Rent in", 900, "monthly", { pay_on: "2026-10-31" }),
        paid("Bonus", 3000, "yearly", { pay_on: "2025-02-14" }),
      ],
      expected: [
        "2027-01-31 income Rent in 900",
        "2027-02-05 income Wages 500",
        "2027-02-12 income Fortnightly 1000",
        "2027-02-12 income Wages 500",
        "2027-02-14 income Bonus 3000",
        "2027-02-19 income Wages 500",
        "2027-02-26 income Fortnightly 1000",
        "2027-02-26 income Wages 500",
        "2027-02-28 income Rent in 900",
      ],
    },
    {
      name: "pay_on beats starts_on and created_at",
      // starts_on alone would say Feb 10, created_at alone Feb 3.
      incomeSources: () => [paid("Retainer", 1200, "monthly", { pay_on: "2026-07-25", starts_on: "2026-06-10" })],
      expected: ["2027-02-25 income Retainer 1200"],
    },
    {
      name: "a pay_on years back still lands on the right dates",
      incomeSources: () => [
        paid("Pension", 700, "monthly", { pay_on: "2010-03-17" }),
        // A Friday.
        paid("Allowance", 50, "weekly", { pay_on: "2015-01-02" }),
      ],
      expected: [
        "2027-02-05 income Allowance 50",
        "2027-02-12 income Allowance 50",
        "2027-02-17 income Pension 700",
        "2027-02-19 income Allowance 50",
        "2027-02-26 income Allowance 50",
      ],
    },
    {
      name: "a pay_on in the future keeps the earlier pay days of its cadence",
      incomeSources: () => [
        paid("New contract", 2000, "monthly", { pay_on: "2027-03-09" }),
        paid("Tutoring", 80, "biweekly", { pay_on: "2027-03-19" }),
        // Fridays, weeks past the window's end.
        paid("Wages", 500, "weekly", { pay_on: "2027-03-12" }),
        // A Feb 29 pay day moved back a year still clamps to Feb 28.
        paid("Leap bonus", 100, "yearly", { pay_on: "2028-02-29" }),
      ],
      expected: [
        "2027-02-05 income Tutoring 80",
        "2027-02-05 income Wages 500",
        "2027-02-09 income New contract 2000",
        "2027-02-12 income Wages 500",
        "2027-02-19 income Tutoring 80",
        "2027-02-19 income Wages 500",
        "2027-02-26 income Wages 500",
        "2027-02-28 income Leap bonus 100",
      ],
    },
    {
      name: "a future pay_on still starts no earlier than starts_on",
      incomeSources: () => [paid("Wages", 500, "weekly", { pay_on: "2027-03-12", starts_on: "2027-02-15" })],
      expected: ["2027-02-19 income Wages 500", "2027-02-26 income Wages 500"],
    },
    {
      name: "nothing after ends_on, and a pay day on ends_on itself is paid",
      incomeSources: () => [
        paid("Temp job", 600, "weekly", { pay_on: "2027-01-08", ends_on: "2027-02-15" }),
        paid("Last contract", 400, "weekly", { pay_on: "2027-01-08", ends_on: "2027-02-19" }),
      ],
      expected: [
        "2027-02-05 income Last contract 400",
        "2027-02-05 income Temp job 600",
        "2027-02-12 income Last contract 400",
        "2027-02-12 income Temp job 600",
        "2027-02-19 income Last contract 400",
      ],
    },
  ];

  it.each(cases)("$name", async (c) => {
    // Jan 30 in New York, as in the main scenario.
    const u = await upcoming([], c.incomeSources(), MAIN_NOW, NY);
    expect([u.from, u.to]).toEqual(["2027-01-30", "2027-02-28"]);
    expect(lines(u)).toEqual(c.expected);
  });
});

describe("upcomingRecurring on its own", () => {
  it("skips a source with no start and no created_at, and rounds totals to cents", () => {
    const u = upcomingRecurring(
      [{ amount: 0.1, date: "2027-01-01", recurrence: "weekly", merchant: "Tip jar" }],
      [
        { id: "a", name: "Lost", amount: 5, recurrence: "weekly" },
        { id: "b", name: "Change", amount: 0.2, recurrence: "weekly", starts_on: "2027-01-02" },
      ],
      "2027-01-01",
      NY,
      15
    );
    expect(lines(u)).toEqual([
      "2027-01-02 income Change 0.2",
      "2027-01-08 charge Tip jar 0.1",
      "2027-01-09 income Change 0.2",
      "2027-01-15 charge Tip jar 0.1",
    ]);
    // 0.1 + 0.1 and 0.2 + 0.2 - 0.2 are float noise without rounding.
    expect({ charges: u.charges, income: u.income, net: u.net }).toEqual({ charges: 0.2, income: 0.4, net: 0.2 });
  });
});

describe("a clamped newest row steps from the series' own day", () => {
  const bill = (date: string, recurrence = "monthly", merchant = "Landlord") => ({
    amount: 10,
    date,
    recurrence,
    merchant,
  });

  const cases = [
    {
      name: "31st, newest Feb 28",
      rows: [bill("2027-01-31"), bill("2027-02-28")],
      today: "2027-03-01",
      days: 92,
      expected: ["2027-03-31", "2027-04-30", "2027-05-31"],
    },
    {
      name: "31st, rows passed newest first",
      rows: [bill("2027-02-28"), bill("2027-01-31")],
      today: "2027-03-01",
      days: 31,
      expected: ["2027-03-31"],
    },
    {
      name: "30th, newest Feb 28",
      rows: [bill("2027-01-30"), bill("2027-02-28")],
      today: "2027-03-01",
      days: 92,
      expected: ["2027-03-30", "2027-04-30", "2027-05-30"],
    },
    {
      name: "29th in a non-leap year, newest Feb 28",
      rows: [bill("2027-01-29"), bill("2027-02-28")],
      today: "2027-03-01",
      days: 31,
      expected: ["2027-03-29"],
    },
    {
      name: "31st in a leap year, newest Feb 29",
      rows: [bill("2028-01-31"), bill("2028-02-29")],
      today: "2028-03-01",
      days: 31,
      expected: ["2028-03-31"],
    },
    {
      name: "29th in a leap year, newest Feb 29",
      rows: [bill("2028-01-29"), bill("2028-02-29")],
      today: "2028-03-01",
      days: 31,
      expected: ["2028-03-29"],
    },
    {
      name: "yearly on Feb 29, newest Feb 28",
      rows: [bill("2024-02-29", "yearly"), bill("2025-02-28", "yearly")],
      today: "2025-03-01",
      // To Feb 29 2028.
      days: 1096,
      expected: ["2026-02-28", "2027-02-28", "2028-02-29"],
    },
    {
      name: "quarterly on the 31st, newest Nov 30",
      rows: [bill("2026-08-31", "quarterly"), bill("2026-11-30", "quarterly")],
      today: "2027-01-01",
      days: 151,
      expected: ["2027-02-28", "2027-05-31"],
    },
    {
      name: "the 15th never clamps",
      rows: [bill("2027-01-15"), bill("2027-02-15")],
      today: "2027-03-01",
      days: 31,
      expected: ["2027-03-15"],
    },
    {
      name: "the 28th all along stays on the 28th",
      rows: [bill("2026-12-28"), bill("2027-01-28"), bill("2027-02-28")],
      today: "2027-03-01",
      days: 61,
      expected: ["2027-03-28", "2027-04-28"],
    },
    {
      name: "moved from the 31st to the 28th",
      rows: [bill("2027-01-31"), bill("2027-02-28"), bill("2027-03-28")],
      today: "2027-04-01",
      days: 30,
      expected: ["2027-04-28"],
    },
    {
      name: "moved from the 31st to the 30th",
      rows: [bill("2027-01-31"), bill("2027-03-30"), bill("2027-04-30")],
      today: "2027-05-01",
      days: 31,
      expected: ["2027-05-30"],
    },
    {
      name: "a lone row on Feb 28",
      rows: [bill("2027-02-28")],
      today: "2027-03-01",
      days: 61,
      expected: ["2027-03-28", "2027-04-28"],
    },
  ];

  it.each(cases)("$name", (c) => {
    const u = upcomingRecurring(c.rows, [], c.today, "UTC", c.days);
    expect(u.items.map((i) => i.date)).toEqual(c.expected);
  });

  it("only counts rows of the same series", () => {
    const u = upcomingRecurring(
      [
        bill("2027-02-28"),
        // Same merchant, other cadence; other merchant, same cadence.
        bill("2027-01-31", "yearly"),
        bill("2027-01-31", "monthly", "Gym"),
      ],
      [],
      "2027-03-01",
      "UTC",
      61
    );
    expect(lines(u)).toEqual([
      "2027-03-28 charge Landlord 10",
      "2027-03-31 charge Gym 10",
      "2027-04-28 charge Landlord 10",
      "2027-04-30 charge Gym 10",
    ]);
  });
});
