import { describe, it, expect, vi, beforeEach } from "vitest";
import { createFixtureStore, resetFixtureStores } from "@/lib/dev/fixtures";
import { createMemoryStore } from "@/lib/store/memory-store";
import type { Store } from "@/lib/store/types";
import { loadFinancialPicture, type FinancialPicture } from "./financial-picture";
import { projectSavings } from "@/lib/utils/projection";
import { USER as USER_ID } from "@/lib/test-support";

async function load(scenario: string, now?: Date) {
  return loadFinancialPicture(createFixtureStore({ scenario }), USER_ID, now);
}

async function ready(scenario: string, now?: Date): Promise<FinancialPicture> {
  const result = await load(scenario, now);
  if (result.status !== "ready") throw new Error(`expected ready, got ${result.status}`);
  return result.picture;
}

describe("loadFinancialPicture", () => {
  beforeEach(() => {
    resetFixtureStores();
  });

  it("loads a healthy account", async () => {
    const picture = await ready("full");
    expect(picture.savings).toBe(18400);
    expect(picture.monthlyIncome).toBe(4200);
    expect(picture.hasSpendingData).toBe(true);
    expect(picture.recent).toHaveLength(5);
    expect(picture.recent[0].category).not.toBeNull();
    expect(picture.categorySlices.length).toBeGreaterThan(0);
    expect(picture.merchantSlices.length).toBeGreaterThan(0);
    expect(picture.incomeSchedule).toHaveLength(25);
    expect(picture.spending.this_month).toBeGreaterThan(0);
  });

  it("sends someone who hasn't onboarded to onboarding", async () => {
    expect((await load("new")).status).toBe("needs-onboarding");
  });

  it("reports an onboarded account with nothing logged as having no spending data", async () => {
    const picture = await ready("empty");
    expect(picture.hasSpendingData).toBe(false);
    expect(picture.burnRate).toBe(0);
    expect(picture.recent).toEqual([]);
    expect(picture.spending).toEqual({ today: 0, this_week: 0, this_month: 0 });
  });

  it("turns failed reads into an unavailable state instead of zeros", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // The profile read fails too. That must not look like a missing profile
    // and send an onboarded user back to onboarding.
    expect((await load("unreadable")).status).toBe("unavailable");
  });

  it("is unavailable when a read after the profile fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const healthy = createFixtureStore({ scenario: "full" });
    const broken = createFixtureStore({ scenario: "unreadable" });
    // Everything reads fine except the income sources, the way a partial
    // outage would look.
    const store: Store = { ...healthy, incomeSources: broken.incomeSources };
    const result = await loadFinancialPicture(store, USER_ID);
    expect(result.status).toBe("unavailable");
  });

  it("starts every read at once instead of waiting for the profile", async () => {
    const store = createFixtureStore({ scenario: "full" });
    const { get } = store.profiles;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    store.profiles.get = async (id) => (await held, get(id));
    const income = vi.spyOn(store.incomeSources, "list");
    const recent = vi.spyOn(store.transactions, "listRecent");

    const loading = loadFinancialPicture(store, USER_ID);
    expect(income).toHaveBeenCalledTimes(1);
    expect(recent).toHaveBeenCalledTimes(1);
    release();
    expect((await loading).status).toBe("ready");
  });

  it("still sends someone new to onboarding when the other reads fail", async () => {
    const broken = createFixtureStore({ scenario: "unreadable" });
    const store: Store = { ...broken, profiles: createFixtureStore({ scenario: "new" }).profiles };
    expect((await loadFinancialPicture(store, USER_ID)).status).toBe("needs-onboarding");
  });

  it("counts standing commitments however long ago they were logged", async () => {
    const picture = await ready("recurring");
    const labels = picture.commitments.commitments.map((c) => c.label);
    expect(labels).toEqual(expect.arrayContaining(["Greystar Rent", "Geico", "Netflix"]));
    // Rent logged six months running is still one commitment.
    expect(labels.filter((l) => l === "Greystar Rent")).toHaveLength(1);
    expect(picture.burnRate).toBeGreaterThanOrEqual(picture.commitments.total);
  });

  it("cuts every window from the `now` it is given", async () => {
    const later = new Date();
    later.setDate(later.getDate() + 400);
    const picture = await ready("recurring", later);
    // Everything one-off has aged out of the 60-day read...
    expect(picture.spending).toEqual({ today: 0, this_week: 0, this_month: 0 });
    expect(picture.categorySlices).toEqual([]);
    expect(picture.periodComparison.current).toBe(0);
    // ...while standing commitments, which have no window, still count.
    expect(picture.burnRate).toBe(picture.commitments.total);
    expect(picture.hasSpendingData).toBe(true);
  });

  it("reads the same 30 days for the tiles, the breakdowns and the burn rate", async () => {
    const picture = await ready("critical");
    const sliced = picture.categorySlices.reduce((sum, s) => sum + s.amount, 0);
    expect(sliced).toBeCloseTo(picture.spending.this_month, 2);
    const merchants = picture.merchantSlices.reduce((sum, s) => sum + s.amount, 0);
    expect(merchants).toBeCloseTo(picture.spending.this_month, 2);
    expect(picture.burnRate).toBeCloseTo(picture.spending.this_month, 2);
    expect(picture.runway.status).toBe("red");
  });

  it("shows income that stops partway through as a lower later schedule", async () => {
    const picture = await ready("contractending");
    expect(picture.incomeSchedule[0]).toBe(4400);
    expect(picture.incomeSchedule[12]).toBe(1800);
  });

  it("agrees with the chart that savings run out when income ends this month", async () => {
    const now = new Date("2026-03-10T12:00:00Z");
    const store = createMemoryStore({
      viewerId: USER_ID,
      data: {
        profile: { id: USER_ID, savings_balance: 5000, onboarded: true },
        categories: [],
        transactions: [
          {
            id: "t1",
            user_id: USER_ID,
            amount: 2500,
            description: "Rent",
            merchant: null,
            category_id: null,
            date: "2026-03-05",
            recurrence: "monthly",
            created_at: "2026-03-05T12:00:00.000Z",
          },
        ],
        incomeSources: [
          {
            id: "i1",
            user_id: USER_ID,
            name: "Contract",
            amount: 3000,
            recurrence: "monthly",
            starts_on: null,
            ends_on: "2026-03-31",
            created_at: "2026-01-01T00:00:00.000Z",
          },
        ],
      },
    });
    const result = await loadFinancialPicture(store, USER_ID, now);
    if (result.status !== "ready") throw new Error(`expected ready, got ${result.status}`);
    const { picture } = result;
    const { depletionMonth } = projectSavings(picture.savings, picture.incomeSchedule, picture.burnRate);
    expect(depletionMonth).not.toBeNull();
    expect(picture.runway.months_remaining).toBeCloseTo(depletionMonth!, 5);
  });
});

describe("loadFinancialPicture in the viewer's zone", () => {
  // The whole chain, not just spendingSummary: a zone dropped anywhere
  // between here and the window maths leaves Today empty again.
  const lateEvening = new Date("2026-03-10T02:00:00Z");

  function storeWithEveningExpense(): Store {
    return createMemoryStore({
      viewerId: USER_ID,
      data: {
        profile: { id: USER_ID, savings_balance: 1000, onboarded: true },
        categories: [],
        // Logged at 9pm on the 9th in New York, which is already the 10th
        // in UTC.
        transactions: [
          {
            id: "t1",
            user_id: USER_ID,
            amount: 42,
            description: "Dinner",
            merchant: null,
            category_id: null,
            date: "2026-03-09",
            recurrence: "once",
            created_at: "2026-03-10T02:00:00.000Z",
          },
        ],
        incomeSources: [],
      },
    });
  }

  it("counts their evening's expense as today", async () => {
    const result = await loadFinancialPicture(
      storeWithEveningExpense(),
      USER_ID,
      lateEvening,
      "America/New_York"
    );
    if (result.status !== "ready") throw new Error(result.status);
    expect(result.picture.spending.today).toBe(42);
  });

  it("does not, read in UTC — which is the bug", async () => {
    const result = await loadFinancialPicture(
      storeWithEveningExpense(),
      USER_ID,
      lateEvening,
      "UTC"
    );
    if (result.status !== "ready") throw new Error(result.status);
    expect(result.picture.spending.today).toBe(0);
    expect(result.picture.spending.this_week).toBe(42);
  });
});

describe("loadFinancialPicture with a row dated after the viewer's today", () => {
  // Validation accepts dates up to +14h ahead of UTC, so a US viewer can log
  // "tomorrow". Every window must leave it out, not just the tiles.
  it("leaves it out of the breakdowns and burn rate like the This month tile", async () => {
    const store = createMemoryStore({
      viewerId: USER_ID,
      data: {
        profile: { id: USER_ID, savings_balance: 1000, onboarded: true },
        categories: [],
        transactions: [
          { id: "t1", user_id: USER_ID, amount: 42, description: "Dinner", merchant: "Diner", category_id: null, date: "2026-03-09", recurrence: "once", created_at: "2026-03-10T02:00:00.000Z" },
          { id: "t2", user_id: USER_ID, amount: 500, description: "Tomorrow", merchant: "Later", category_id: null, date: "2026-03-10", recurrence: "once", created_at: "2026-03-10T02:00:00.000Z" },
        ],
        incomeSources: [],
      },
    });
    const result = await loadFinancialPicture(store, USER_ID, new Date("2026-03-10T02:00:00Z"), "America/New_York");
    if (result.status !== "ready") throw new Error(result.status);
    const { picture } = result;
    expect(picture.spending.this_month).toBe(42);
    expect(picture.categorySlices.reduce((n, s) => n + s.amount, 0)).toBe(42);
    expect(picture.merchantSlices.map((s) => s.amount)).toEqual([42]);
    expect(picture.burnRate).toBe(42);
  });
});
