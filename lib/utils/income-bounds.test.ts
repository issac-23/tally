/**
 * Income dates are bounded, and a stored out-of-range pay day can't make the
 * upcoming list crawl (issue #227).
 *
 * Ways it can fail: a far-future or year-0 date is accepted; the bound is
 * off by one at either edge; a stored pay_on of 9999-12-31 on a weekly source
 * walks back ~400,000 times per load; the arithmetic walk-back lands on a
 * different day than the loop it replaced.
 */

import { describe, it, expect } from "vitest";
import { addDays } from "./calendar";
import { validateIncomeInput } from "./income";
import { isIsoDate } from "./input";
import { upcomingRecurring } from "./upcoming";

const TODAY = "2026-12-15";
const MAX = addDays(TODAY, 3653); // ten years on
const input = (o: Record<string, unknown>) => ({ name: "Pay", amount: 100, recurrence: "weekly", ...o });

describe("income date bounds", () => {
  it.each(["starts_on", "ends_on", "pay_on"])("rejects a %s past ten years out and before 1900", (field) => {
    expect(validateIncomeInput(input({ [field]: "9999-12-31" }), TODAY)).toMatchObject({ ok: false });
    expect(validateIncomeInput(input({ [field]: "1899-12-31" }), TODAY)).toMatchObject({ ok: false });
    expect(validateIncomeInput(input({ [field]: "0000-01-01" }), TODAY)).toMatchObject({ ok: false });
  });

  it("accepts both edges", () => {
    expect(validateIncomeInput(input({ pay_on: MAX }), TODAY)).toMatchObject({ ok: true });
    expect(validateIncomeInput(input({ pay_on: addDays(MAX, 1) }), TODAY)).toMatchObject({ ok: false });
    expect(validateIncomeInput(input({ starts_on: "1900-01-01" }), TODAY)).toMatchObject({ ok: true });
  });

  it("says year 0 isn't a real date", () => {
    expect(isIsoDate("0000-01-01")).toBe(false);
  });
});

describe("upcoming with a stored far-future pay day", () => {
  it("renders within a time budget and keeps the weekday", () => {
    const source = { id: "a", name: "Pay", amount: 100, recurrence: "weekly", pay_on: "9999-12-31" };
    const started = Date.now();
    const u = upcomingRecurring([], [source], TODAY);
    expect(Date.now() - started).toBeLessThan(200);
    expect(u.items.length).toBeGreaterThanOrEqual(4);
    const days = new Set(u.items.map((i) => (new Date(`${i.date}T00:00:00Z`).getTime() / 864e5) % 7));
    expect(days.size).toBe(1);
  });
});

// The loop the arithmetic jump replaced, kept to prove the two agree.
function oldWalkBack(anchor: string, today: string, cadence: number): string {
  let from = anchor;
  const floor = addDays(today, -cadence);
  while (addDays(from, -cadence) >= floor) from = addDays(from, -cadence);
  return from;
}

describe("pay day walk-back equals the old loop", () => {
  it("gives the same pay days for every cadence, anchor and today", () => {
    const todays = ["2026-12-15", "2024-02-29", "2027-01-01", "2026-03-31"];
    for (const recurrence of ["weekly", "biweekly"]) {
      const cadence = recurrence === "weekly" ? 7 : 14;
      for (const today of todays) {
        for (let offset = 1; offset <= 120; offset++) {
          const pay_on = addDays(today, offset);
          const source = { id: "a", name: "Pay", amount: 1, recurrence, pay_on };
          const got = upcomingRecurring([], [source], today).items.map((i) => i.date);
          const first = oldWalkBack(pay_on, today, cadence);
          const want: string[] = [];
          for (let d = first; d <= addDays(today, 29); d = addDays(d, cadence)) if (d >= today) want.push(d);
          expect(got).toEqual(want);
        }
      }
    }
  });
});
