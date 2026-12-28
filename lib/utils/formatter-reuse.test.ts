/**
 * Every transaction row shows an amount and a day, and the list redraws on each
 * keystroke in its search box. Building an Intl formatter takes about a
 * hundred times as long as using one, so these share theirs. How sharing could
 * go wrong: a formatter is built per call again; a shared one keeps the zone
 * the machine was in when it was made and shows the day before; a date it
 * can't read (Postgres takes "infinity") throws and takes the page down.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { groupByMonth } from "./aggregation";
import { formatDayKey } from "./calendar";
import { formatCurrency } from "./format";

const homeZone = process.env.TZ;

afterEach(() => {
  vi.restoreAllMocks();
  if (homeZone === undefined) delete process.env.TZ;
  else process.env.TZ = homeZone;
});

describe("formatting a long list", () => {
  it("builds no formatter per row or per month", () => {
    const numbers = vi.spyOn(Intl, "NumberFormat");
    const dates = vi.spyOn(Intl, "DateTimeFormat");
    const localeDates = vi.spyOn(Date.prototype, "toLocaleDateString");

    expect(formatCurrency(12.5)).toBe("$12.50");
    expect(formatCurrency(1250)).toBe("$1,250");
    expect(formatDayKey("2026-05-15")).toBe("May 15");
    expect(groupByMonth([{ date: "2026-05-15", amount: 1 }])[0].label).toBe("May 2026");

    expect(numbers).not.toHaveBeenCalled();
    expect(dates).not.toHaveBeenCalled();
    expect(localeDates).not.toHaveBeenCalled();
  });

  it("shows a date it can't read as it is stored", () => {
    expect(formatDayKey("infinity")).toBe("infinity");
    expect(groupByMonth([{ date: "infinity", amount: 1 }])[0].label).toBe("infinit");
  });

  it("shows the stored day and month after the machine changes zone", () => {
    for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "UTC"]) {
      process.env.TZ = zone;
      expect(formatDayKey("2026-05-01"), zone).toBe("May 1");
      expect(groupByMonth([{ date: "2026-05-01", amount: 1 }])[0].label, zone).toBe("May 2026");
    }
  });
});
