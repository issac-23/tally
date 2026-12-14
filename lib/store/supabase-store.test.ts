import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseStore, toStoreError } from "./supabase-store";

/**
 * A client whose every query, however it is chained, resolves to `result`
 * and records the table and filters it was given.
 */
function answering(result: { data?: unknown; error?: unknown }) {
  const calls: string[] = [];
  const chain: unknown = new Proxy(
    {},
    {
      get(_target, property) {
        if (property === "then") {
          return (resolve: (value: unknown) => void) =>
            resolve({ data: null, error: null, ...result });
        }
        return (...args: unknown[]) => {
          calls.push(`${String(property)}(${args.map((a) => JSON.stringify(a)).join(", ")})`);
          return chain;
        };
      },
    }
  );
  const client = { from: (table: string) => (calls.push(`from(${table})`), chain) };
  return { client: client as unknown as SupabaseClient, calls };
}

const rowCap = { code: "23514", message: "row limit reached: categories allows 100 rows per user" };
const notYours = { code: "23514", message: "category is not available to this user" };
const lengthCheck = {
  code: "23514",
  message: 'new row violates check constraint "transactions_merchant_length"',
};

describe("toStoreError", () => {
  it("names the rejections the app can explain", () => {
    expect(toStoreError({ code: "23505" })).toEqual({ kind: "duplicate" });
    expect(toStoreError(rowCap)).toEqual({ kind: "row-limit" });
    expect(toStoreError(notYours)).toEqual({ kind: "category-unavailable" });
  });

  it("keeps everything else as a failure with its cause", () => {
    expect(toStoreError(lengthCheck)).toEqual({ kind: "failed", cause: lengthCheck });
    expect(toStoreError({ code: "42501", message: "rls" }).kind).toBe("failed");
  });
});

describe("the Supabase store", () => {
  it("narrows a joined category whether PostgREST wraps it or not", async () => {
    const category = { id: "c1", name: "Food", icon: "utensils", color: "#fff" };
    const row = (joined: unknown) => ({
      id: "t1",
      amount: "12.50",
      description: null,
      merchant: "Cafe",
      date: "2026-05-15",
      recurrence: "once",
      category_id: "c1",
      category: joined,
    });
    const { client } = answering({ data: [row(category), row([category]), row(null)] });

    const result = await createSupabaseStore(client).transactions.listAll();
    if (!result.ok) throw new Error("expected rows");
    expect(result.value.map((t) => t.category)).toEqual([category, category, null]);
    expect(result.value[0].amount).toBe(12.5);
  });

  it("returns a failed read as an error instead of no rows", async () => {
    const { client } = answering({ error: { code: "PGRST301", message: "JWT expired" } });
    const result = await createSupabaseStore(client).incomeSources.list();
    expect(result).toEqual({
      ok: false,
      error: { kind: "failed", cause: { code: "PGRST301", message: "JWT expired" } },
    });
  });

  it("maps a write's rejection to the store's error", async () => {
    const { client } = answering({ error: rowCap });
    const result = await createSupabaseStore(client).categories.add("u1", {
      name: "Pets",
      color: "#112233",
    });
    expect(result).toEqual({ ok: false, error: { kind: "row-limit" } });
  });

  it("tells an update that matched nothing from one that did", async () => {
    const fields = {
      amount: 1,
      category_id: "c1",
      description: null,
      merchant: null,
      date: "2026-05-15",
      recurrence: "once" as const,
    };
    const none = answering({ data: [] });
    expect(await createSupabaseStore(none.client).transactions.update("u1", "t1", fields)).toEqual({
      ok: true,
      value: false,
    });
    const one = answering({ data: [{ id: "t1" }] });
    expect(await createSupabaseStore(one.client).transactions.update("u1", "t1", fields)).toEqual({
      ok: true,
      value: true,
    });
  });

  it("adds many expenses in one insert, each under the user, and maps its rejection", async () => {
    const fields = (amount: number) => ({
      amount,
      category_id: "c1",
      description: null,
      merchant: null,
      date: "2026-05-15",
      recurrence: "once" as const,
    });
    const { client, calls } = answering({});
    expect(await createSupabaseStore(client).transactions.addMany("u1", [fields(1), fields(2)])).toEqual({
      ok: true,
      value: undefined,
    });
    expect(calls).toEqual([
      "from(transactions)",
      `insert(${JSON.stringify([{ user_id: "u1", ...fields(1) }, { user_id: "u1", ...fields(2) }])})`,
    ]);

    const capped = answering({ error: rowCap });
    expect(await createSupabaseStore(capped.client).transactions.addMany("u1", [fields(1)])).toEqual({
      ok: false,
      error: { kind: "row-limit" },
    });
  });

  it("scopes a delete to the user and, for categories, to custom ones", async () => {
    const { client, calls } = answering({});
    await createSupabaseStore(client).categories.remove("u1", "c1");
    expect(calls).toEqual([
      "from(categories)",
      "delete()",
      'eq("id", "c1")',
      'eq("user_id", "u1")',
      'eq("is_preset", false)',
    ]);
  });

  describe("budgets", () => {
    it("reads a missing budgets table as no budgets feature, not a failure", async () => {
      for (const missing of [
        { code: "42P01", message: 'relation "public.budgets" does not exist' },
        { code: "PGRST205", message: "Could not find the table 'public.budgets' in the schema cache" },
      ]) {
        const { client } = answering({ error: missing });
        expect(await createSupabaseStore(client).budgets.list()).toEqual({ ok: true, value: null });
      }
    });

    it("keeps any other read error a failure", async () => {
      const { client } = answering({ error: { code: "PGRST301", message: "JWT expired" } });
      const result = await createSupabaseStore(client).budgets.list();
      expect(result).toEqual({
        ok: false,
        error: { kind: "failed", cause: { code: "PGRST301", message: "JWT expired" } },
      });
    });

    it("narrows rows with their category, and an empty table is an empty list", async () => {
      const category = { id: "c1", name: "Food", icon: "utensils", color: "#fff" };
      const { client } = answering({
        data: [{ id: "b1", category_id: "c1", amount: "250.00", category: [category] }],
      });
      expect(await createSupabaseStore(client).budgets.list()).toEqual({
        ok: true,
        value: [{ id: "b1", category_id: "c1", amount: 250, category }],
      });
      const empty = answering({ data: [] });
      expect(await createSupabaseStore(empty.client).budgets.list()).toEqual({ ok: true, value: [] });
    });

    it("sets with one upsert on the user and category, and removes scoped to the user", async () => {
      const set = answering({});
      await createSupabaseStore(set.client).budgets.set("u1", "c1", 250);
      expect(set.calls).toEqual([
        "from(budgets)",
        'upsert({"user_id":"u1","category_id":"c1","amount":250}, {"onConflict":"user_id,category_id"})',
      ]);

      const removed = answering({});
      await createSupabaseStore(removed.client).budgets.remove("u1", "c1");
      expect(removed.calls).toEqual([
        "from(budgets)",
        "delete()",
        'eq("category_id", "c1")',
        'eq("user_id", "u1")',
      ]);
    });
  });

  describe("paging", () => {
    /** A server holding `total` rows that never returns more than `cap` per request. */
    function capped(total: number, cap: number) {
      const requests: Array<[number, number]> = [];
      const chain: Record<string, unknown> = {};
      for (const name of ["select", "order", "gte", "neq"]) chain[name] = () => chain;
      chain.range = (from: number, to: number) => {
        requests.push([from, to]);
        const n = Math.max(0, Math.min(to - from + 1, cap, total - from));
        const data = Array.from({ length: n }, (_, i) => ({
          id: `t${from + i}`,
          amount: 1,
          date: "2026-05-15",
          recurrence: "once",
        }));
        return Promise.resolve({ data, error: null });
      };
      const client = { from: () => chain } as unknown as SupabaseClient;
      return { client, requests };
    }

    it("reads past a 1000-row server cap", async () => {
      const { client, requests } = capped(2500, 1000);
      const result = await createSupabaseStore(client).transactions.listAll();
      if (!result.ok) throw new Error("expected rows");
      expect(result.value).toHaveLength(2500);
      expect(new Set(result.value.map((t) => t.id)).size).toBe(2500);
      expect(requests).toEqual([
        [0, 999],
        [1000, 1999],
        [2000, 2999],
      ]);
    });

    it("makes one request when everything fits in a page", async () => {
      const { client, requests } = capped(3, 1000);
      const result = await createSupabaseStore(client).transactions.listRecurring();
      expect(result.ok && result.value).toHaveLength(3);
      expect(requests).toHaveLength(1);
    });

    it("returns the error if a later page fails", async () => {
      let call = 0;
      const chain: Record<string, unknown> = {};
      for (const name of ["select", "order", "gte", "neq"]) chain[name] = () => chain;
      chain.range = () => {
        call++;
        return Promise.resolve(
          call === 1
            ? { data: Array.from({ length: 1000 }, (_, i) => ({ id: `t${i}` })), error: null }
            : { data: null, error: { code: "PGRST301", message: "JWT expired" } }
        );
      };
      const client = { from: () => chain } as unknown as SupabaseClient;
      const result = await createSupabaseStore(client).transactions.listSince("2026-01-01");
      expect(result.ok).toBe(false);
    });
  });
});
