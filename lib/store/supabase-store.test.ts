import { afterEach, describe, it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createIncomeSource, PAY_DAY_NOT_READY } from "@/lib/entities/income-source";
import { upcomingRecurring } from "@/lib/utils/upcoming";
import { createSupabaseStore, toStoreError } from "./supabase-store";

type Answer = { data?: unknown; error?: unknown };

/**
 * A client whose every query, however it is chained, resolves to `result`
 * and records the table and filters it was given. Given a list, each query
 * takes the next answer and the last one repeats.
 */
function answering(result: Answer | Answer[]) {
  const queue = Array.isArray(result) ? [...result] : [result];
  const calls: string[] = [];
  const chain: unknown = new Proxy(
    {},
    {
      get(_target, property) {
        if (property === "then") {
          return (resolve: (value: unknown) => void) =>
            resolve({ data: null, error: null, ...(queue.length > 1 ? queue.shift() : queue[0]) });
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

  /**
   * Income sources before migration 011 (pay_on) is applied. Ways it can fail:
   *  - the list fails outright because pay_on isn't a column, and the
   *    dashboard goes "unavailable";
   *  - the retry asks for pay_on again, or drops created_at, so the upcoming
   *    list loses its fallback pay day;
   *  - any other error is retried as if the column were missing;
   *  - adding a source with no pay day sends pay_on and fails;
   *  - adding one with a pay day fails with the generic error instead of
   *    saying why.
   */
  describe("income sources and the pay_on column", () => {
    const columnMissing = [
      { code: "42703", message: "column income_sources.pay_on does not exist" },
      { code: "PGRST204", message: "Could not find the 'pay_on' column of 'income_sources' in the schema cache" },
    ];
    const fields = { name: "Rent in", amount: 900, recurrence: "monthly", starts_on: null, ends_on: null };
    const selects = (calls: string[]) => calls.filter((c) => c.startsWith("select("));

    afterEach(() => vi.restoreAllMocks());

    it("reads pay_on and created_at", async () => {
      const { client, calls } = answering({
        data: [{ id: "i1", name: "Rent in", amount: "900.00", recurrence: "monthly", pay_on: "2026-10-31", created_at: "2026-11-03T17:00:00Z" }],
      });
      const result = await createSupabaseStore(client).incomeSources.list();
      expect(result.ok && result.value[0]).toMatchObject({ pay_on: "2026-10-31", created_at: "2026-11-03T17:00:00Z" });
      expect(selects(calls)).toHaveLength(1);
      expect(selects(calls)[0]).toMatch(/pay_on/);
      expect(selects(calls)[0]).toMatch(/created_at/);
    });

    it.each(columnMissing)("reads without pay_on when the column isn't there ($code)", async (missing) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const row = { id: "i1", name: "Rent in", amount: "900.00", recurrence: "monthly", starts_on: null, ends_on: null, created_at: "2026-11-03T17:00:00Z" };
      const { client, calls } = answering([{ error: missing }, { data: [row] }]);

      const result = await createSupabaseStore(client).incomeSources.list();
      if (!result.ok) throw new Error("expected rows");
      expect(result.value[0].pay_on).toBeNull();
      const [first, retry] = selects(calls);
      expect(first).toMatch(/pay_on/);
      expect(retry).not.toMatch(/pay_on/);
      expect(retry).toMatch(/created_at/);
      expect(warn).toHaveBeenCalledTimes(1);

      // The upcoming list falls back to the day it was added: the 3rd.
      const u = upcomingRecurring([], result.value, "2027-01-30", "America/New_York");
      expect(u.items.map((i) => i.date)).toEqual(["2027-02-03"]);
    });

    it("doesn't retry any other error", async () => {
      const { client, calls } = answering({ error: { code: "PGRST301", message: "JWT expired" } });
      expect((await createSupabaseStore(client).incomeSources.list()).ok).toBe(false);
      expect(selects(calls)).toHaveLength(1);
    });

    it("adds a source with no pay day without naming the column", async () => {
      const { client, calls } = answering({});
      expect(await createSupabaseStore(client).incomeSources.add("u1", { ...fields, pay_on: null })).toEqual({
        ok: true,
        value: undefined,
      });
      expect(calls.find((c) => c.startsWith("insert("))).not.toMatch(/pay_on/);

      const dated = answering({});
      await createSupabaseStore(dated.client).incomeSources.add("u1", { ...fields, pay_on: "2026-10-31" });
      expect(dated.calls.find((c) => c.startsWith("insert("))).toMatch(/"pay_on":"2026-10-31"/);
    });

    it.each(columnMissing)("says why a pay day can't be saved yet ($code)", async (missing) => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const { client } = answering({ error: missing });
      const store = createSupabaseStore(client);
      expect(await store.incomeSources.add("u1", { ...fields, pay_on: "2026-10-31" })).toEqual({
        ok: false,
        error: { kind: "not-migrated" },
      });
      expect(
        await createIncomeSource(store, "u1", { name: "Rent in", amount: 900, recurrence: "monthly", pay_on: "2026-10-31" })
      ).toEqual({ ok: false, error: PAY_DAY_NOT_READY });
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
