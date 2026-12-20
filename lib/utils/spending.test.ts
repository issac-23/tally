import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { today } from "@/lib/utils/calendar";
import {
  monthlyAverageSpend,
  monthlyBurnRate,
  spendingSummary,
} from "./spending";

describe("monthlyBurnRate", () => {
  const iso = (daysAgo: number) => {
    const d = new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() - daysAgo);
    return d.toISOString().slice(0, 10);
  };

  it("is zero with nothing logged", () => {
    expect(monthlyBurnRate([], [])).toBe(0);
  });

  it("counts one-off spending inside the 30-day window", () => {
    expect(
      monthlyBurnRate(
        [
          { amount: 100, date: iso(1), recurrence: "once" },
          { amount: 50, date: iso(29), recurrence: "once" },
        ],
        []
      )
    ).toBe(150);
  });

  it("ignores one-off spending outside the window", () => {
    expect(
      monthlyBurnRate([{ amount: 100, date: iso(45), recurrence: "once" }], [])
    ).toBe(0);
  });

  it("adds a standing commitment at its monthly equivalent", () => {
    expect(
      monthlyBurnRate(
        [],
        [
          {
            amount: 1850,
            date: iso(5),
            merchant: "Greystar",
            recurrence: "monthly",
            category_id: "housing",
          },
        ]
      )
    ).toBe(1850);
  });

  it("counts a commitment even when it was last logged long ago", () => {
    // A yearly bill from eight months back is still owed, so it keeps
    // contributing its $100/mo instead of dropping out of the window.
    expect(
      monthlyBurnRate(
        [],
        [
          {
            amount: 1200,
            date: iso(240),
            merchant: "Geico",
            recurrence: "yearly",
            category_id: "insurance",
          },
        ]
      )
    ).toBeCloseTo(100, 6);
  });

  it("does not double count a recurring expense that also sits in the window", () => {
    const rent = {
      amount: 1850,
      date: iso(3),
      merchant: "Greystar",
      recurrence: "monthly",
      category_id: "housing",
    };
    // The same row comes back from both queries; it must contribute 1850.
    expect(monthlyBurnRate([rent], [rent])).toBe(1850);
  });

  it("treats a missing recurrence as one-off, so pre-migration rows keep their meaning", () => {
    expect(monthlyBurnRate([{ amount: 75, date: iso(1) }], [])).toBe(75);
  });
});

// Build a transaction dated N days before the (mocked) "now".
function tx(daysAgoFromNow: number, amount: number | string) {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - daysAgoFromNow);
  return { amount, date: d.toISOString().slice(0, 10) };
}

describe("monthlyAverageSpend", () => {
  beforeEach(() => {
    // Pin "now" to a noon-UTC date for deterministic date math.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-15T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns 0 for an empty transaction list", () => {
    expect(monthlyAverageSpend([])).toBe(0);
  });

  it("sums all transactions within the last 30 days", () => {
    const txs = [tx(0, 50), tx(10, 100), tx(28, 25)];
    expect(monthlyAverageSpend(txs)).toBe(175);
  });

  it("excludes transactions older than 30 days", () => {
    const txs = [tx(10, 100), tx(45, 999)];
    expect(monthlyAverageSpend(txs)).toBe(100);
  });

  it("coerces string amounts to numbers", () => {
    const txs = [{ amount: "25.50", date: tx(5, 0).date }];
    expect(monthlyAverageSpend(txs)).toBe(25.5);
  });

  it("includes today's transactions in the window", () => {
    expect(monthlyAverageSpend([tx(0, 42)])).toBe(42);
  });
});

describe("spendingSummary", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-15T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns all zeros for an empty list", () => {
    expect(spendingSummary([])).toEqual({
      today: 0,
      this_week: 0,
      this_month: 0,
    });
  });

  it("counts a today transaction in today, week, and month", () => {
    expect(spendingSummary([tx(0, 50)])).toEqual({
      today: 50,
      this_week: 50,
      this_month: 50,
    });
  });

  it("counts a 3-day-old transaction in week and month, not today", () => {
    expect(spendingSummary([tx(3, 100)])).toEqual({
      today: 0,
      this_week: 100,
      this_month: 100,
    });
  });

  it("counts a 15-day-old transaction in month only", () => {
    expect(spendingSummary([tx(15, 200)])).toEqual({
      today: 0,
      this_week: 0,
      this_month: 200,
    });
  });

  it("counts exactly 7 and 30 days, today included", () => {
    expect(spendingSummary([tx(6, 1), tx(7, 10), tx(29, 100), tx(30, 1000)])).toEqual({
      today: 0,
      this_week: 1,
      this_month: 111,
    });
  });

  it("excludes a 35-day-old transaction from every window", () => {
    expect(spendingSummary([tx(35, 999)])).toEqual({
      today: 0,
      this_week: 0,
      this_month: 0,
    });
  });
});

describe("spendingSummary in the viewer's zone", () => {
  // 02:00 UTC on 10 March is still 9pm on the 9th in New York. A US user
  // logging an expense that evening stores it under 2026-03-09; a server in
  // UTC calls today the 10th and shows them nothing.
  const lateEvening = new Date("2026-03-10T02:00:00Z");
  const theirEvening = [{ amount: 42, date: "2026-03-09" }];

  it("counts their evening as today", () => {
    expect(spendingSummary(theirEvening, lateEvening, "America/New_York")).toEqual({
      today: 42,
      this_week: 42,
      this_month: 42,
    });
  });

  it("does not, read in UTC", () => {
    // The bug, pinned: the row is yesterday's as far as the server is
    // concerned, so Today is nothing while the week and month still see it.
    expect(spendingSummary(theirEvening, lateEvening, "UTC")).toEqual({
      today: 0,
      this_week: 42,
      this_month: 42,
    });
  });

  it("carries the zone into the burn rate and the 30-day average", () => {
    // The window's far edge moves with today too: the 30 days ending on the
    // 9th start on 8 February, those ending on the 10th start on the 9th, so
    // this one is inside the window in New York and has just dropped out of
    // it in UTC.
    const edge = [{ amount: 10, date: "2026-02-08" }];
    expect(monthlyAverageSpend(edge, lateEvening, "America/New_York")).toBe(10);
    expect(monthlyAverageSpend(edge, lateEvening, "UTC")).toBe(0);
    expect(
      monthlyBurnRate(
        edge.map((t) => ({ ...t, recurrence: "once" })),
        [],
        today(lateEvening, "America/New_York")
      )
    ).toBe(10);
    expect(
      monthlyBurnRate(
        edge.map((t) => ({ ...t, recurrence: "once" })),
        [],
        today(lateEvening, "UTC")
      )
    ).toBe(0);
  });
});

/*
 * Ways the today/week/month windows can fail on a future row (#305):
 *  - a row dated tomorrow (entry allows up to today + 14h UTC) lands in Today,
 *    the week and the month because the windows have no upper bound.
 *  - the bound is off by one: a row dated today is dropped, or tomorrow kept.
 *  - the bound uses the server's day, not the viewer's: in New York at 9pm the
 *    9th, a row for the 10th (UTC's today) is the future, and one for the 9th
 *    is today.
 *  - the fix leaks into the 30-day average / burn rate, which the issue does
 *    not name and which are tested above as before.
 */
describe("spendingSummary ignores rows dated after today", () => {
  const lateEvening = new Date("2026-03-10T02:00:00Z"); // 9pm on the 9th in New York

  it("leaves tomorrow out of every window, keeps today in", () => {
    const rows = [
      { amount: 5, date: "2026-03-09" },
      { amount: 100, date: "2026-03-10" },
    ];
    expect(spendingSummary(rows, lateEvening, "America/New_York")).toEqual({
      today: 5,
      this_week: 5,
      this_month: 5,
    });
  });

  it("reads the same rows as today and tomorrow in UTC", () => {
    const rows = [
      { amount: 5, date: "2026-03-09" },
      { amount: 100, date: "2026-03-10" },
      { amount: 1000, date: "2026-03-11" },
    ];
    expect(spendingSummary(rows, lateEvening, "UTC")).toEqual({
      today: 100,
      this_week: 105,
      this_month: 105,
    });
  });
});
