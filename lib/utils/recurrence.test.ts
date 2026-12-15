import { describe, it, expect } from "vitest";
import {
  isRecurrence,
  monthlyEquivalent,
  recurrenceBadge,
  recurringMonthlyTotal,
  recurringSeries,
  seriesKey,
} from "./recurrence";

// Ways an unnamed series (no merchant) could be keyed wrong:
// - two different unnamed expenses in one category share a key, so one hides
// - null, "" and whitespace-only merchants key differently
// - case or padding in the description splits one series in two
// - a blank or whitespace-only description stops keying as it always did
// - a named merchant and an unnamed row whose note reads the same merge
// - a named merchant's notes start splitting its series
describe("seriesKey", () => {
  const unnamed = (merchant: string | null, description: string | null) => ({
    recurrence: "monthly",
    category_id: "subs",
    merchant,
    description,
  });

  it("tells two unnamed expenses apart by their description", () => {
    expect(seriesKey(unnamed(null, "Streaming"))).not.toBe(seriesKey(unnamed(null, "Music")));
    expect(
      recurringMonthlyTotal(
        [
          { ...unnamed(null, "Streaming"), amount: 15.99, date: "2026-11-01" },
          { ...unnamed(null, "Music"), amount: 9.99, date: "2026-11-02" },
        ],
        "2026-11-27"
      )
    ).toBeCloseTo(25.98, 2);
  });

  it("treats a null, empty or blank merchant alike and ignores case and padding", () => {
    const key = seriesKey(unnamed(null, "Streaming"));
    expect(seriesKey(unnamed("", "Streaming"))).toBe(key);
    expect(seriesKey(unnamed("   ", " streaming  "))).toBe(key);
  });

  it("keys a row with no merchant and no description as it always did", () => {
    const old = "monthly|subs|";
    expect(seriesKey(unnamed(null, null))).toBe(old);
    expect(seriesKey(unnamed("", ""))).toBe(old);
    expect(seriesKey(unnamed(" ", "  "))).toBe(old);
    expect(seriesKey({ recurrence: "monthly", category_id: "subs" })).toBe(old);
  });

  it("keeps a merchant apart from an unnamed row whose note reads the same", () => {
    expect(seriesKey(unnamed("Netflix", null))).not.toBe(seriesKey(unnamed(null, "netflix")));
  });

  it("ignores the description once there is a merchant", () => {
    expect(seriesKey(unnamed("Netflix", "March"))).toBe(seriesKey(unnamed("netflix", null)));
  });
});

describe("isRecurrence", () => {
  it("rejects anything else", () => {
    expect(isRecurrence("fortnightly")).toBe(false);
    expect(isRecurrence("")).toBe(false);
    expect(isRecurrence(null)).toBe(false);
    expect(isRecurrence(3)).toBe(false);
  });
});

describe("monthlyEquivalent", () => {
  it("is zero for a one-off, whatever the amount", () => {
    expect(monthlyEquivalent(2000, "once")).toBe(0);
  });

  it("spreads a yearly bill over twelve months", () => {
    expect(monthlyEquivalent(1200, "yearly")).toBeCloseTo(100, 6);
  });

  it("spreads a six-monthly bill over six", () => {
    expect(monthlyEquivalent(600, "semiannual")).toBeCloseTo(100, 6);
  });

  it("treats quarterly as a third of the amount", () => {
    expect(monthlyEquivalent(300, "quarterly")).toBeCloseTo(100, 6);
  });

  it("uses average weeks per month, not a flat four", () => {
    // 365.25 days / 12 months / 7 = 4.348 weeks, so $100/week is $435, not
    // $400. Using four would understate a weekly cost by ~8%.
    expect(monthlyEquivalent(100, "weekly")).toBeCloseTo(434.82, 2);
    expect(monthlyEquivalent(100, "biweekly")).toBeCloseTo(217.41, 2);
  });

  it("uses average days per month for daily", () => {
    expect(monthlyEquivalent(10, "daily")).toBeCloseTo(304.375, 2);
  });

  it("coerces string amounts, as Postgres numerics arrive", () => {
    expect(monthlyEquivalent("1850.00", "monthly")).toBe(1850);
  });

  it("falls back to one-off for an unknown or missing value", () => {
    expect(monthlyEquivalent(500, "whenever")).toBe(0);
    expect(monthlyEquivalent(500, null)).toBe(0);
    expect(monthlyEquivalent(500, undefined)).toBe(0);
  });

  it("returns zero rather than NaN for a junk amount", () => {
    expect(monthlyEquivalent("abc", "monthly")).toBe(0);
  });
});

describe("recurrenceLabel / recurrenceBadge", () => {
  it("gives one-off an empty badge so no chip renders", () => {
    expect(recurrenceBadge("once")).toBe("");
    expect(recurrenceBadge(null)).toBe("");
  });
});

describe("recurringSeries", () => {
  const rent = (date: string, amount: number) => ({
    date,
    amount,
    merchant: "Greystar",
    recurrence: "monthly",
    category_id: "housing",
  });

  it("drops a series once its newest row has ended, however old rows read", () => {
    const rows = [
      { ...rent("2026-08-01", 1850), ends_on: "2026-09-10" },
      rent("2026-07-01", 1850), // no end date, but not the newest
    ];
    expect(recurringSeries(rows, "2026-09-09")).toHaveLength(1);
    expect(recurringSeries(rows, "2026-09-10")).toEqual([]);
    expect(recurringSeries(rows, "2026-12-01")).toEqual([]);
    // Without a day to judge by, nothing is treated as ended.
    expect(recurringSeries(rows)).toHaveLength(1);
  });

  it("starts counting again when the expense is logged after it ended", () => {
    const rows = [
      rent("2026-11-01", 1900),
      { ...rent("2026-08-01", 1850), ends_on: "2026-09-10" },
    ];
    expect(recurringSeries(rows, "2026-12-01")).toHaveLength(1);
  });

  it("ignores one-off transactions entirely", () => {
    expect(
      recurringSeries([
        { date: "2026-08-01", amount: 50, recurrence: "once" },
        { date: "2026-08-02", amount: 50, recurrence: null },
      ])
    ).toEqual([]);
  });

  it("collapses repeated logs of the same commitment into one", () => {
    const series = recurringSeries([
      rent("2026-08-01", 1850),
      rent("2026-07-01", 1850),
      rent("2026-06-01", 1850),
    ]);
    expect(series).toHaveLength(1);
  });

  it("keeps the newest amount, so a rent rise updates rather than duplicates", () => {
    const series = recurringSeries([
      rent("2026-06-01", 1850),
      rent("2026-08-01", 1900), // newest
      rent("2026-07-01", 1850),
    ]);
    expect(series).toHaveLength(1);
    expect(series[0].amount).toBe(1900);
  });

  it("treats different merchants as different commitments", () => {
    const series = recurringSeries([
      { date: "2026-08-01", amount: 15, merchant: "Netflix", recurrence: "monthly", category_id: "fun" },
      { date: "2026-08-01", amount: 12, merchant: "Spotify", recurrence: "monthly", category_id: "fun" },
    ]);
    expect(series).toHaveLength(2);
  });

  it("treats different frequencies as different commitments", () => {
    const series = recurringSeries([
      { date: "2026-08-01", amount: 15, merchant: "Acme", recurrence: "monthly", category_id: "c" },
      { date: "2026-08-01", amount: 150, merchant: "Acme", recurrence: "yearly", category_id: "c" },
    ]);
    expect(series).toHaveLength(2);
  });

  it("matches merchants case- and whitespace-insensitively", () => {
    const series = recurringSeries([
      { date: "2026-08-01", amount: 15, merchant: " netflix ", recurrence: "monthly", category_id: "fun" },
      { date: "2026-07-01", amount: 15, merchant: "Netflix", recurrence: "monthly", category_id: "fun" },
    ]);
    expect(series).toHaveLength(1);
  });

  it("reads the category off a joined object as well as a flat id", () => {
    const series = recurringSeries([
      { date: "2026-08-01", amount: 15, merchant: "Acme", recurrence: "monthly", category: { id: "a" } },
      { date: "2026-08-01", amount: 15, merchant: "Acme", recurrence: "monthly", category: { id: "b" } },
    ]);
    expect(series).toHaveLength(2);
  });
});

describe("recurringMonthlyTotal", () => {
  it("is zero with no transactions", () => {
    expect(recurringMonthlyTotal([])).toBe(0);
  });

  it("sums monthly equivalents across commitments", () => {
    const total = recurringMonthlyTotal([
      { date: "2026-08-01", amount: 1850, merchant: "Greystar", recurrence: "monthly", category_id: "housing" },
      { date: "2026-08-01", amount: 1200, merchant: "Geico", recurrence: "yearly", category_id: "insurance" },
      { date: "2026-08-01", amount: 15, merchant: "Netflix", recurrence: "monthly", category_id: "fun" },
    ]);
    expect(total).toBeCloseTo(1850 + 100 + 15, 6);
  });

  it("does not multiply a commitment that was logged every month", () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({
      date: `2026-${String(i + 1).padStart(2, "0")}-01`,
      amount: 1850,
      merchant: "Greystar",
      recurrence: "monthly",
      category_id: "housing",
    }));
    expect(recurringMonthlyTotal(rows)).toBe(1850);
  });
});
