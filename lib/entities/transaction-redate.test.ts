import { describe, it, expect } from "vitest";
import { createMemoryStore, type MemoryData } from "@/lib/store/memory-store";
import { updateTransaction } from "./transaction";
import { presetCategory, USER } from "@/lib/test-support";

function seedStopped() {
  const data: MemoryData = {
    profile: { id: USER, savings_balance: 1000, onboarded: true },
    categories: [presetCategory("cat-fun", "Fun")],
    transactions: [
      {
        id: "t1",
        user_id: USER,
        amount: 15,
        description: null,
        merchant: "Netflix",
        category_id: "cat-fun",
        date: "2026-03-01",
        recurrence: "monthly",
        ends_on: "2026-03-10",
        created_at: "2026-03-01T00:00:00Z",
      },
    ],
    incomeSources: [],
  };
  return createMemoryStore({ viewerId: USER, data });
}

const redate = (date: string) => ({
  amount: 15,
  category_id: "cat-fun",
  description: null,
  merchant: "Netflix",
  date,
  recurrence: "monthly",
});

async function endsOn(store: ReturnType<typeof seedStopped>) {
  const row = await store.transactions.get(USER, "t1");
  return row.ok ? row.value?.ends_on : "read failed";
}

describe("re-dating a stopped row", () => {
  it("resumes the series when the new date is after the end day", async () => {
    const store = seedStopped();
    const result = await updateTransaction(store, USER, "t1", redate("2026-03-20"));
    expect(result.ok).toBe(true);
    expect(await endsOn(store)).toBeNull();
  });

  it("keeps the stop when the new date is the end day or earlier", async () => {
    for (const date of ["2026-03-10", "2026-03-05"]) {
      const store = seedStopped();
      expect((await updateTransaction(store, USER, "t1", redate(date))).ok).toBe(true);
      expect(await endsOn(store)).toBe("2026-03-10");
    }
  });
});
