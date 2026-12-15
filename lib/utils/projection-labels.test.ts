import { describe, it, expect } from "vitest";
import { buildLabels } from "./projection";

describe("buildLabels", () => {
  // 9pm Dec 31 in New York is already Jan 1 in UTC, which is where the
  // server runs: the first month label must follow the viewer, not the server.
  const now = new Date("2027-01-01T02:00:00Z");
  const monthly = { unit: "month", periods: 3, periodMonths: 1 } as never;

  it("starts the monthly labels from the viewer's month", () => {
    expect(buildLabels(monthly, now, "America/New_York")).toEqual(["Today", "Jan", "Feb", "Mar"]);
    expect(buildLabels(monthly, now, "UTC")).toEqual(["Today", "Feb", "Mar", "Apr"]);
  });
});
