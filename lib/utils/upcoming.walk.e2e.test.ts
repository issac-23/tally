/**
 * `occurrences` must jump to the window instead of walking from the anchor.
 *
 * Ways it can fail, written down before the code:
 *  - a daily series dated 1900 is walked step by step on every render (slow);
 *  - the jump lands one step too late and drops the occurrence on today, or
 *    the first one in the window;
 *  - a month-end day (the 31st, Feb 29) clamps differently after a jump;
 *  - an anchor in the future (first = 0) is jumped past, or its anchor date
 *    itself is lost;
 *  - a keep() filter or an end date sees different dates than the old loop.
 */

import { describe, it, expect } from "vitest";
import { addDays } from "./calendar";
import { occurrences, upcomingRecurring } from "./upcoming";

const DAY_STEPS: Record<string, number> = { daily: 1, weekly: 7, biweekly: 14 };
const MONTH_STEPS: Record<string, number> = { monthly: 1, quarterly: 3, semiannual: 6, yearly: 12 };
const pad = (n: number) => String(n).padStart(2, "0");
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// The old loop, kept as the reference: every k from `first`, no jump.
function referenceOccurrences(
  anchor: string,
  recurrence: string,
  first: number,
  today: string,
  to: string,
  keep: (date: string) => boolean,
  day?: number
): string[] {
  const step = (k: number): string => {
    if (recurrence in DAY_STEPS) return addDays(anchor, k * DAY_STEPS[recurrence]);
    const [y, m, d] = anchor.split("-").map(Number);
    const index = m - 1 + k * MONTH_STEPS[recurrence];
    const year = y + Math.floor(index / 12);
    const month = (index % 12) + 1;
    return `${year}-${pad(month)}-${pad(Math.min(day ?? d, lastDay(year, month)))}`;
  };
  const dates: string[] = [];
  for (let k = first; ; k++) {
    const date = step(k);
    if (date > to) return dates;
    if (date >= today && keep(date)) dates.push(date);
  }
}

describe("occurrences jumps to the window", () => {
  it("lists 2000 daily series dated 1900-01-01 fast", { timeout: 30_000 }, () => {
    const sources = Array.from({ length: 2000 }, (_, i) => ({
      id: `s${i}`,
      name: `Pay ${i}`,
      amount: 1,
      recurrence: "daily",
      starts_on: "1900-01-01",
    }));
    const started = performance.now();
    const u = upcomingRecurring([], sources, "2026-12-15", "America/New_York");
    const elapsed = performance.now() - started;
    expect(u.items).toHaveLength(2000 * 30);
    // Under 1s on an idle machine; the budget is loose for loaded CI. The old walk takes minutes.
    expect(elapsed).toBeLessThan(10_000);
  });

  it("gives the same dates as the old loop over many anchors, cadences, todays and windows", { timeout: 120_000 }, () => {
    // Month ends and leap days on purpose.
    const anchors = [
      "1900-01-01", "1900-02-28", "1999-12-31", "2000-02-29", "2023-01-31", "2024-02-29",
      "2025-03-30", "2026-04-30", "2026-12-14", "2026-12-15", "2026-12-16", "2027-01-31", "2028-02-29", "2030-06-15",
    ];
    const todays = ["2024-02-28", "2024-02-29", "2024-03-01", "2025-01-31", "2026-02-28", "2026-12-15", "2028-02-29", "2028-12-31"];
    const windows = [1, 2, 30, 31, 90, 400];
    let cases = 0;
    for (const recurrence of [...Object.keys(DAY_STEPS), ...Object.keys(MONTH_STEPS)]) {
      // The reference walks from the anchor, so keep day cadences to recent anchors.
      for (const anchor of recurrence in DAY_STEPS ? anchors.filter((a) => a >= "2023") : anchors) {
        for (const today of todays) {
          for (const days of windows) {
            const to = addDays(today, days - 1);
            const stopAt = addDays(today, 10);
            for (const first of [0, 1]) {
              for (const day of recurrence in MONTH_STEPS ? [undefined, 31, 29] : [undefined]) {
                const keep = (date: string) => date !== stopAt && date < addDays(today, 200);
                const want = referenceOccurrences(anchor, recurrence, first, today, to, keep, day);
                const got = occurrences(anchor, recurrence, first, today, to, keep, day);
                if (JSON.stringify(got) !== JSON.stringify(want)) {
                  throw new Error(`${recurrence} ${anchor} today=${today} days=${days} first=${first} day=${day}`);
                }
                cases++;
              }
            }
          }
        }
      }
    }
    expect(cases).toBeGreaterThan(10000);
  });
});
