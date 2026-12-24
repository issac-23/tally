/**
 * Monthly budgets, end to end, against the in-memory store (the same store
 * the dev fixtures and the demo run on; the tests don't reach Supabase):
 * set budgets, log spending, and read the dashboard's picture back.
 *
 * Ways it can fail, written down before the code (issue #144):
 *  1. the budgets table is missing in production and the dashboard breaks;
 *  2. a budget read fails for another reason and takes the dashboard with it;
 *  3. an amount of 0, below 0, NaN, over MAX_AMOUNT or with more than two
 *     decimals is stored as given;
 *  4. a budget lands on a category the user can't see;
 *  5. setting a category's budget twice makes two rows;
 *  6. deleting a category leaves its budget behind;
 *  7. the month is cut wrong: last month's last day or next month's first
 *     day counted, this month's first day missed, or the server's zone used;
 *  8. the thresholds are off: 79.99% warns, 80% doesn't, exactly 100% is
 *     "over", or floats turn 80.00 into 79.999...;
 *  9. spending in other categories, or with no category, is counted;
 * 10. another user's budgets show, or a write for another user goes through;
 * 11. the per-user row cap isn't enforced;
 * 12. the read-only demo store fails to list, or claims a write saved.
 *
 * The thresholds the picture works out are written to
 * e2e-artifacts/budget-thresholds.json from a fixed "now" and zone, so the
 * file is the same on every run and a change in it is a change in behaviour.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createMemoryStore, type CategoryRow, type MemoryData, type TransactionRow } from "@/lib/store/memory-store";
import { stored, type Store } from "@/lib/store/types";
import { createReadOnlyDemoStore } from "@/lib/demo/read-only-store";
import { DEMO_USER_ID } from "@/lib/demo/data";
import { loadFinancialPicture, type FinancialPicture } from "@/lib/finance/financial-picture";
import { budgetUsage } from "@/lib/utils/budgets";
import { MAX_AMOUNT, MAX_AMOUNT_MESSAGE, MAX_BUDGETS, rowLimitMessage } from "@/lib/utils/limits";
import { removeBudget, setBudget } from "./budget";
import { deleteCategory } from "./category";
import { CATEGORY_UNAVAILABLE_MESSAGE } from "./category-access";
import { DEMO_READ_ONLY, PAGES } from "./write";
import { OTHER, USER } from "@/lib/test-support";

// 05:00 UTC on March 1st is still 21:00 on February 28th in Los Angeles, so
// the server's month and the viewer's month differ.
const NOW = new Date("2026-03-01T05:00:00Z");
const TZ = "America/Los_Angeles";
const ARTIFACTS = path.join(process.cwd(), "e2e-artifacts");

function category(id: string, name: string, user_id: string | null = null): CategoryRow {
  return { id, name, user_id, is_preset: user_id === null, color: "#111111", icon: "tag", created_at: "2024-01-01T00:00:00.000Z" };
}

let seq = 0;
function spend(date: string, amount: number, category_id: string | null, over: Partial<TransactionRow> = {}): TransactionRow {
  seq++;
  return {
    id: `t-${seq}`,
    user_id: USER,
    amount,
    description: null,
    merchant: null,
    category_id,
    date,
    recurrence: "once",
    created_at: `${date}T00:00:00.000Z`,
    ...over,
  };
}

function seed(): { store: Store; data: MemoryData } {
  const data: MemoryData = {
    profile: { id: USER, savings_balance: 5000, onboarded: true },
    categories: [
      category("cat-food", "Food"),
      category("cat-groceries", "Groceries"),
      category("cat-transport", "Transport"),
      category("cat-fun", "Entertainment"),
      category("cat-shopping", "Shopping"),
      category("cat-pets", "Pets", USER),
      category("cat-theirs", "Their hobby", OTHER),
    ],
    transactions: [
      // Food: 9.99 + 70.00 in February is 79.99 of 100.
      spend("2026-01-15", 40, "cat-food", { recurrence: "monthly" }), // recurring, logged last month: not counted (the known limit in budgetUsage)
      spend("2026-01-31", 500, "cat-food"), // last day of the previous month
      spend("2026-02-01", 9.99, "cat-food"), // first day of this month
      spend("2026-02-28", 70, "cat-food"),
      spend("2026-03-01", 7, "cat-food"), // next month's first day: today in UTC, tomorrow in LA
      // Groceries: amounts whose float sum isn't exactly 80.
      spend("2026-02-03", 10.1, "cat-groceries"),
      spend("2026-02-04", 20.2, "cat-groceries"),
      spend("2026-02-05", 49.7, "cat-groceries"),
      // Transport: exactly on budget.
      spend("2026-02-10", 25, "cat-transport"),
      spend("2026-02-20", 25, "cat-transport"),
      // Entertainment: one cent over.
      spend("2026-02-14", 20.01, "cat-fun"),
      // No budget, and no category: neither is counted anywhere.
      spend("2026-02-15", 300, "cat-shopping"),
      spend("2026-02-16", 1000, null),
      // Someone else's spending in a category the user budgets.
      spend("2026-02-17", 999, "cat-food", { user_id: OTHER }),
    ],
    incomeSources: [],
    // Someone else's budget, on their own category.
    budgets: [{ id: "b-theirs", user_id: OTHER, category_id: "cat-theirs", amount: 5, created_at: "2024-01-01T00:00:00.000Z" }],
  };
  return { store: createMemoryStore({ viewerId: USER, data }), data };
}

async function listed(store: Store) {
  const result = await store.budgets.list();
  if (!result.ok || result.value === null) throw new Error("budgets read failed");
  return result.value.map((b) => ({ category_id: b.category_id, amount: b.amount }));
}

async function picture(store: Store): Promise<FinancialPicture> {
  const result = await loadFinancialPicture(store, USER, NOW, TZ);
  if (result.status !== "ready") throw new Error(`picture is ${result.status}`);
  return result.picture;
}

/** JSON with every object's keys sorted, so the artifact can't reorder between runs. */
function stableJson(value: unknown): string {
  return (
    JSON.stringify(
      value,
      (_key, v) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
          : v,
      2
    ) + "\n"
  );
}

let consoleError: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  // failStore logs the failures it can't explain; those are expected here.
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => consoleError.mockRestore());

describe("budgets, set and read back on the dashboard", () => {
  it("works out each category's month and threshold, and writes the artifact", async () => {
    const { store } = seed();
    const changed = { ok: true, refresh: [PAGES.dashboard, PAGES.settings] };

    // 5: setting twice keeps one row with the new amount.
    expect(await setBudget(store, USER, "cat-food", 120)).toEqual(changed);
    expect(await setBudget(store, USER, "cat-food", "100")).toEqual(changed);
    expect(await setBudget(store, USER, "cat-groceries", 100)).toEqual(changed);
    expect(await setBudget(store, USER, "cat-transport", 50)).toEqual(changed);
    expect(await setBudget(store, USER, "cat-fun", 20)).toEqual(changed);
    // 3: more than two decimals is rounded to cents, not refused.
    expect(await setBudget(store, USER, "cat-pets", "33.334")).toEqual(changed);

    // 10: the other user's budget isn't listed.
    expect(await listed(store)).toEqual([
      { category_id: "cat-food", amount: 100 },
      { category_id: "cat-groceries", amount: 100 },
      { category_id: "cat-transport", amount: 50 },
      { category_id: "cat-fun", amount: 20 },
      { category_id: "cat-pets", amount: 33.33 },
    ]);

    // 7, 8, 9: February in Los Angeles, worst first.
    const { budgets } = await picture(store);
    expect(budgets.map((b) => [b.name, b.spent, b.budget, b.level])).toEqual([
      ["Entertainment", 20.01, 20, "over"],
      ["Transport", 50, 50, "warning"],
      ["Groceries", 80, 100, "warning"],
      ["Food", 79.99, 100, "ok"],
      ["Pets", 0, 33.33, "ok"],
    ]);
    expect(budgets.find((b) => b.name === "Groceries")?.ratio).toBe(0.8);

    // 7: in UTC it is already March, so only the 1st's row is this month.
    const rows = await store.transactions.listAll();
    const records = await store.budgets.list();
    if (!rows.ok || !records.ok || !records.value) throw new Error("read failed");
    const utc = budgetUsage(records.value, rows.value, NOW, "UTC");
    expect(utc.find((b) => b.name === "Food")?.spent).toBe(7);
    expect(utc.find((b) => b.name === "Groceries")?.spent).toBe(0);

    mkdirSync(ARTIFACTS, { recursive: true });
    writeFileSync(
      path.join(ARTIFACTS, "budget-thresholds.json"),
      stableJson({
        now: NOW.toISOString(),
        timeZone: TZ,
        month: "2026-02",
        rule: { ok: "below 80%", warning: "80% up to and including 100%", over: "above 100%" },
        budgets,
        sameBudgetsInUtc: utc.map((b) => ({ name: b.name, spent: b.spent, level: b.level })),
      })
    );
  });

  it("leaves out a row dated after the viewer's today", async () => {
    const { store } = seed();
    await setBudget(store, USER, "cat-food", 100);
    // The 27th in Los Angeles: the 70 dated the 28th is tomorrow.
    const result = await loadFinancialPicture(store, USER, new Date("2026-02-27T20:00:00Z"), TZ);
    expect(result.status === "ready" && result.picture.budgets[0]?.spent).toBe(9.99);
  });

  it("refuses amounts that can't be a budget and stores nothing", async () => {
    const { store } = seed();
    const positive = "Amount must be greater than zero.";
    // 3
    for (const [amount, error] of [
      [0, positive],
      [-5, positive],
      [Number.NaN, positive],
      ["abc", positive],
      ["", positive],
      [0.004, positive],
      [MAX_AMOUNT + 1, MAX_AMOUNT_MESSAGE],
      [9_999_999_999.999, MAX_AMOUNT_MESSAGE],
    ] as const) {
      expect(await setBudget(store, USER, "cat-food", amount)).toEqual({ ok: false, error });
    }
    expect(await setBudget(store, USER, "cat-food", MAX_AMOUNT)).toMatchObject({ ok: true });
    // The store holds the database's CHECK on its own, for a caller that skips the entity.
    for (const amount of [0, -1, MAX_AMOUNT + 1, Number.NaN]) {
      const result = await store.budgets.set(USER, "cat-groceries", amount);
      expect(result.ok).toBe(false);
    }
    expect(await listed(store)).toEqual([{ category_id: "cat-food", amount: MAX_AMOUNT }]);
  });

  it("turns down a category the user can't use, and writes for someone else", async () => {
    const { store, data } = seed();
    // 4
    expect(await setBudget(store, USER, "cat-theirs", 10)).toEqual({ ok: false, error: CATEGORY_UNAVAILABLE_MESSAGE });
    expect(await setBudget(store, USER, "cat-nope", 10)).toEqual({ ok: false, error: CATEGORY_UNAVAILABLE_MESSAGE });
    expect(await setBudget(store, USER, "", 10)).toEqual({ ok: false, error: "Pick a category." });
    expect(await store.budgets.set(USER, "cat-theirs", 10)).toEqual({ ok: false, error: { kind: "category-unavailable" } });

    // 10: row-level security refuses another user's writes.
    expect((await setBudget(store, OTHER, "cat-food", 10)).ok).toBe(false);
    expect((await removeBudget(store, OTHER, "cat-theirs")).ok).toBe(false);
    expect(await listed(store)).toEqual([]);
    expect(data.budgets).toEqual([expect.objectContaining({ id: "b-theirs", user_id: OTHER })]);
  });

  it("removes a budget, and deleting a category deletes its budget", async () => {
    const { store } = seed();
    await setBudget(store, USER, "cat-food", 100);
    await setBudget(store, USER, "cat-pets", 30);

    expect(await removeBudget(store, USER, "cat-food")).toMatchObject({ ok: true });
    expect(await removeBudget(store, USER, "cat-food")).toMatchObject({ ok: true });
    // 6
    expect(await deleteCategory(store, USER, "cat-pets")).toMatchObject({ ok: true });
    expect(await listed(store)).toEqual([]);
    expect((await picture(store)).budgets).toEqual([]);
  });

  it("stops at the per-user row cap", async () => {
    // 11: seeded straight into the table, as a script past the app might.
    const { store, data } = seed();
    data.budgets = Array.from({ length: MAX_BUDGETS - 1 }, (_, i) => ({
      id: `b-${i}`,
      user_id: USER,
      category_id: `seed-${i}`,
      amount: 1,
      created_at: "2024-01-01T00:00:00.000Z",
    }));
    expect(await setBudget(store, USER, "cat-food", 10)).toMatchObject({ ok: true });
    expect(await setBudget(store, USER, "cat-groceries", 10)).toEqual({
      ok: false,
      error: rowLimitMessage(MAX_BUDGETS, "budgets"),
    });
    expect(data.budgets).toHaveLength(MAX_BUDGETS);
  });
});

describe("the dashboard when budgets can't be read", () => {
  async function withBudgets(list: Store["budgets"]["list"]) {
    const { store } = seed();
    await setBudget(store, USER, "cat-food", 100);
    const healthy = await picture(store);
    consoleError.mockClear();
    const result = await loadFinancialPicture({ ...store, budgets: { ...store.budgets, list } }, USER, NOW, TZ);
    return { healthy, result };
  }

  const withoutBudgets = (p: FinancialPicture) => ({ ...p, budgets: "not compared" });

  it("is ready, with no budgets and no error logged, when the table is missing", async () => {
    // 1
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { healthy, result } = await withBudgets(async () => stored(null));
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(healthy.budgets).toHaveLength(1);
    expect(result.status).toBe("ready");
    if (result.status !== "ready") return;
    expect(result.picture.budgets).toEqual([]);
    expect(withoutBudgets(result.picture)).toEqual(withoutBudgets(healthy));
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("is ready, with no budgets and the failure logged, when the read fails or throws", async () => {
    // 2
    const broken = createMemoryStore({ viewerId: USER, data: seed().data, failReads: "error" });
    for (const list of [broken.budgets.list, async () => Promise.reject(new Error("socket hang up"))]) {
      const { healthy, result } = await withBudgets(list);
      expect(result.status).toBe("ready");
      if (result.status !== "ready") return;
      expect(result.picture.budgets).toEqual([]);
      expect(withoutBudgets(result.picture)).toEqual(withoutBudgets(healthy));
      expect(consoleError).toHaveBeenCalledWith("loadFinancialPicture budgets failed:", expect.anything());
    }
  });
});

describe("the demo", () => {
  it("lists budgets and says a change isn't saved", async () => {
    // 12
    const demo = createReadOnlyDemoStore(NOW, TZ);
    expect(await demo.budgets.list()).toEqual({ ok: true, value: [] });
    expect(await setBudget(demo, DEMO_USER_ID, "demo-cat-food", 100)).toEqual({ ok: false, error: DEMO_READ_ONLY });
    expect(await removeBudget(demo, DEMO_USER_ID, "demo-cat-food")).toEqual({ ok: false, error: DEMO_READ_ONLY });
    const result = await loadFinancialPicture(demo, DEMO_USER_ID, NOW, TZ);
    expect(result.status === "ready" && result.picture.budgets).toEqual([]);
  });
});
