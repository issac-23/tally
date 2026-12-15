import { describe, it, expect } from "vitest";
import { limitGroups, PAGE_SIZE } from "./transaction-paging";

const g = (key: string, n: number, total = n * 10) => ({
  key,
  label: key,
  total,
  transactions: Array.from({ length: n }, (_, i) => ({ id: `${key}-${i}` })),
});

describe("limitGroups", () => {
  const groups = [g("2026-03", 3), g("2026-02", 4), g("2026-01", 2)];

  it("keeps everything when under the limit", () => {
    const r = limitGroups(groups, 100);
    expect(r.shown).toBe(9);
    expect(r.remaining).toBe(0);
    expect(r.groups).toHaveLength(3);
  });

  it("cuts mid-month, keeps the month's full total, drops empty months", () => {
    const r = limitGroups(groups, 5);
    expect(r.shown).toBe(5);
    expect(r.remaining).toBe(4);
    expect(r.groups.map((x) => x.key)).toEqual(["2026-03", "2026-02"]);
    expect(r.groups[1].transactions).toHaveLength(2);
    expect(r.groups[1].total).toBe(40);
  });

  it("handles an exact month boundary and empty input", () => {
    expect(limitGroups(groups, 3).groups).toHaveLength(1);
    expect(limitGroups([], 5)).toEqual({ groups: [], shown: 0, remaining: 0 });
  });

  it("page size is sane", () => {
    expect(PAGE_SIZE).toBe(200);
  });
});
