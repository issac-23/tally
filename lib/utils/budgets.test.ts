import { describe, it, expect } from "vitest";
import { budgetPercent } from "./budgets";

describe("budgetPercent", () => {
  it("rounds to a whole percent without clamping by default", () => {
    expect(budgetPercent(0.804)).toBe(80);
    expect(budgetPercent(1.26)).toBe(126);
  });

  it("clamps to 100 when asked", () => {
    expect(budgetPercent(1.26, true)).toBe(100);
    expect(budgetPercent(0.5, true)).toBe(50);
  });
});
