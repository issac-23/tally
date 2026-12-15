import { describe, it, expect } from "vitest";
import {
  displayMonths,
  runwayStatus,
  runwayLabel,
  monthlyBudgetLimit,
  calculateRunway,
} from "./runway";

describe("runwayStatus", () => {
  it("returns green at and above 6 months", () => {
    expect(runwayStatus(6)).toBe("green");
    expect(runwayStatus(12)).toBe("green");
    expect(runwayStatus(Infinity)).toBe("green");
  });

  it("returns yellow between 3 and 6 months (3 inclusive)", () => {
    expect(runwayStatus(3)).toBe("yellow");
    expect(runwayStatus(4.5)).toBe("yellow");
    expect(runwayStatus(5.99)).toBe("yellow");
  });

  it("returns orange between 1 and 3 months (1 inclusive)", () => {
    expect(runwayStatus(1)).toBe("orange");
    expect(runwayStatus(2)).toBe("orange");
    expect(runwayStatus(2.99)).toBe("orange");
  });

  it("returns red below 1 month", () => {
    expect(runwayStatus(0)).toBe("red");
    expect(runwayStatus(0.5)).toBe("red");
    expect(runwayStatus(0.99)).toBe("red");
  });
});

describe("runwayLabel", () => {
  it("shows 'Indefinite' for infinite runway", () => {
    expect(runwayLabel(Infinity)).toBe("Indefinite");
  });

  it("formats sub-month runway in days", () => {
    expect(runwayLabel(0.5)).toBe("~15 days left");
    expect(runwayLabel(0)).toBe("~0 days left");
  });

  it("uses singular 'day' when exactly 1 day", () => {
    expect(runwayLabel(1 / 30)).toBe("~1 day left");
  });

  it("uses singular 'month' when exactly 1", () => {
    expect(runwayLabel(1)).toBe("~1 month left");
  });

  it("rounds months to one decimal", () => {
    expect(runwayLabel(5.27)).toBe("~5.3 months left");
    expect(runwayLabel(7.91)).toBe("~7.9 months left");
  });
});

describe("monthlyBudgetLimit", () => {
  it("equals salary when savings is zero", () => {
    expect(monthlyBudgetLimit(0, 5000)).toBe(5000);
  });

  it("equals savings/12 when salary is zero", () => {
    expect(monthlyBudgetLimit(24000, 0)).toBe(2000);
  });
});

describe("calculateRunway", () => {
  it("reports infinite runway when saving (salary > spend)", () => {
    const r = calculateRunway(10000, 3000, 1000);
    expect(r.months_remaining).toBe(Infinity);
    expect(r.status).toBe("green");
    expect(r.label).toBe("Indefinite");
  });

  it("reports infinite runway at breakeven (salary == spend)", () => {
    const r = calculateRunway(10000, 3000, 3000);
    expect(r.months_remaining).toBe(Infinity);
    expect(r.status).toBe("green");
  });

  it("computes runway from savings divided by burn rate", () => {
    // burn = 4000 - 2000 = 2000/mo, savings = 12000 → 6 months
    const r = calculateRunway(12000, 2000, 4000);
    expect(r.months_remaining).toBe(6);
    expect(r.status).toBe("green");
  });

  it("flips to red when runway is under a month", () => {
    // burn = 2000/mo, savings = 1000 → 0.5 months
    const r = calculateRunway(1000, 2000, 4000);
    expect(r.months_remaining).toBe(0.5);
    expect(r.status).toBe("red");
  });

  it("returns 0 months when broke and still burning", () => {
    const r = calculateRunway(0, 2000, 3000);
    expect(r.months_remaining).toBe(0);
    expect(r.status).toBe("red");
  });

  it("returns infinite runway when broke but income covers spending", () => {
    const r = calculateRunway(0, 3000, 2000);
    expect(r.months_remaining).toBe(Infinity);
    expect(r.status).toBe("green");
  });

  it("includes monthly_avg_spend and budget limit in the result", () => {
    const r = calculateRunway(12000, 3000, 2000);
    expect(r.monthly_avg_spend).toBe(2000);
    expect(r.monthly_budget_limit).toBe(4000); // 3000 + 12000/12
  });

  it("caps a one-cent deficit instead of reporting a million months", () => {
    const r = calculateRunway(10000, 3000, 3000.01);
    expect(r.months_remaining).toBe(600);
    expect(r.status).toBe("green");
    expect(r.label).toBe("Over 50 years");
  });

  it("tells a capped deficit apart from a surplus", () => {
    const surplus = calculateRunway(10000, 3000, 1000);
    const capped = calculateRunway(10000, 3000, 3000.01);
    expect(isFinite(surplus.months_remaining)).toBe(false);
    expect(isFinite(capped.months_remaining)).toBe(true);
    expect(capped.label).not.toBe(surplus.label);
  });

  it("agrees between label and displayed months in the 0.95-0.99 band", () => {
    const r = calculateRunway(960, 0, 1000); // 0.96 months
    expect(displayMonths(r.months_remaining)).toBe(1);
    expect(r.label).toBe("~1 month left");
    expect(r.status).toBe("orange");
  });

  it("treats breakeven from summed floats as indefinite", () => {
    const spend = 0.1 + 0.2; // 0.30000000000000004
    const r = calculateRunway(10000, 0.3, spend);
    expect(r.months_remaining).toBe(Infinity);
    expect(r.label).toBe("Indefinite");
  });

  it("keeps status and label consistent when the label rounds up", () => {
    // 5.96 months shows as ~6 months, so it must be green
    const a = calculateRunway(5960, 0, 1000);
    expect(a.label).toBe("~6 months left");
    expect(a.status).toBe("green");
    // 2.96 months shows as ~3 months, so it must be yellow
    const b = calculateRunway(2960, 0, 1000);
    expect(b.label).toBe("~3 months left");
    expect(b.status).toBe("yellow");
  });

  it("keeps exact boundaries at 6, 3 and 1 months", () => {
    expect(calculateRunway(6000, 0, 1000).status).toBe("green");
    expect(calculateRunway(3000, 0, 1000).status).toBe("yellow");
    expect(calculateRunway(1000, 0, 1000).status).toBe("orange");
    expect(calculateRunway(940, 0, 1000).status).toBe("red");
  });
});

describe("calculateRunway with an income schedule", () => {
  it("runs out when income stops, instead of reading this month alone", () => {
    const r = calculateRunway(5000, [3000, ...Array(24).fill(0)], 2500);
    expect(r.months_remaining).toBeCloseTo(3.2, 1);
    expect(r.status).toBe("yellow");
  });

  it("is indefinite while the whole schedule covers spending", () => {
    expect(calculateRunway(5000, Array(25).fill(3000), 2500).months_remaining).toBe(Infinity);
  });

  it("keeps draining past the window at the last entry's rate", () => {
    const r = calculateRunway(1_000_000, Array(25).fill(0), 1000);
    expect(r.months_remaining).toBeCloseTo(600, 0);
  });

  it("budgets from the mean of the first 12 months", () => {
    const r = calculateRunway(12000, [1200, ...Array(24).fill(0)], 500);
    expect(r.monthly_budget_limit).toBe(100 + 1000);
  });

  it("sees a later deficit when savings are zero", () => {
    const r = calculateRunway(0, [3000, ...Array(24).fill(0)], 2500);
    expect(r.months_remaining).toBeCloseTo(1.2, 1);
  });

  it("holds a short schedule's last entry when budgeting", () => {
    expect(calculateRunway(12000, [3000, 0], 500).monthly_budget_limit).toBe(250 + 1000);
  });

  it("treats an empty schedule as zero income", () => {
    const r = calculateRunway(5000, [], 1000);
    expect(r.months_remaining).toBeCloseTo(5, 5);
    expect(r.monthly_budget_limit).toBeCloseTo(5000 / 12, 5);
  });
});
