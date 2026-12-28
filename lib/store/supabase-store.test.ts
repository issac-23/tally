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
  const client = {
    from: (table: string) => (calls.push(`from(${table})`), chain),
    rpc: (name: string, args: unknown) => (calls.push(`rpc(${name}, ${JSON.stringify(args)})`), chain),
  };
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

/**
 * A client over `total` made-up transactions that answers each range the way
 * PostgREST does: no more than 1000 rows, and a count when one is asked for.
 * `depth` is how many waits in a row the caller had to make.
 */
function paging(total: number, { counts = true, fail = -1 } = {}) {
  const pages: number[] = [];
  let depth = 0;
  const client = {
    from: () => {
      let count = false;
      const query = {
        select: (_columns: string, options?: { count?: string }) => ((count = !!options?.count), query),
        order: () => query,
        async range(from: number, to: number) {
          pages.push(from / 1000);
          const wave = depth + 1;
          await new Promise((resolve) => setTimeout(resolve, 1));
          depth = wave;
          if (from / 1000 === fail) return { data: null, error: { message: "connection dropped" } };
          const size = Math.max(0, Math.min(to + 1, total) - from);
          return {
            data: Array.from({ length: size }, (_, i) => ({ id: String(from + i), amount: 1, date: "2026-05-15" })),
            error: null,
            count: count && counts ? total : null,
          };
        },
      };
      return query;
    },
  };
  return { client: client as unknown as SupabaseClient, pages, depth: () => depth };
}

/*
 * How reading the pages at once could go wrong: rows out of order or missing;
 * a failed page passed off as a complete list (the import would then add its
 * rows again as new); a request per possible page for a small account; a row
 * past the count left out; more rows than the cap reported as complete.
 */
describe("reading every transaction", () => {
  it.each([
    [0, 1, 1],
    [999, 1, 1],
    [2500, 3, 2],
    [10_000, 11, 3],
    [10_001, 11, 2],
  ])("reads %i rows in %i requests, %i deep, in order", async (total, requests, depth) => {
    const fake = paging(total);
    const result = await createSupabaseStore(fake.client).transactions.listAll();
    if (!result.ok) throw new Error("expected rows");
    expect(result.value.map((t) => t.id)).toEqual(Array.from({ length: total }, (_, i) => String(i)));
    expect(fake.pages).toHaveLength(requests);
    expect(fake.depth()).toBe(depth);
  });

  it("reads page by page when no count comes back", async () => {
    const fake = paging(2500, { counts: false });
    const result = await createSupabaseStore(fake.client).transactions.listAll();
    expect(result.ok && result.value.length).toBe(2500);
    expect(fake.pages).toEqual([0, 1, 2]);
  });

  it("fails the whole read when one page fails", async () => {
    for (const fail of [0, 1, 5, 9]) {
      const fake = paging(9500, { fail });
      expect((await createSupabaseStore(fake.client).transactions.listAll()).ok, `page ${fail}`).toBe(false);
    }
  });

  it("fails rather than return part of a list longer than it will read", async () => {
    const fake = paging(11_500);
    expect((await createSupabaseStore(fake.client).transactions.listAll()).ok).toBe(false);
    expect(fake.pages).toHaveLength(11);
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

  it("imports a chunk through one locked database call and reads its counts back (#301)", async () => {
    const fields = {
      amount: 3.5,
      category_id: "c1",
      description: null,
      merchant: "Blue Bottle",
      date: "2026-05-15",
      recurrence: "once" as const,
    };
    const rows = [{ fields, target: 2 }];
    const ok = answering({ data: [{ added: 1, skipped: 4 }] });
    expect(await createSupabaseStore(ok.client).transactions.addMissing("u1", rows)).toEqual({
      ok: true,
      value: { added: 1, skipped: 4 },
    });
    // One call, not a read and then an insert: the function does both under the lock.
    expect(ok.calls).toEqual([
      `rpc(import_transactions_chunk, ${JSON.stringify({ p_user_id: "u1", p_rows: [{ ...fields, target: 2 }] })})`,
    ]);

    const capped = answering({ error: rowCap });
    expect(await createSupabaseStore(capped.client).transactions.addMissing("u1", rows)).toEqual({
      ok: false,
      error: { kind: "row-limit" },
    });
    const notYoursRow = answering({ error: notYours });
    expect(await createSupabaseStore(notYoursRow.client).transactions.addMissing("u1", rows)).toEqual({
      ok: false,
      error: { kind: "category-unavailable" },
    });
    // A function that answers without counts is a failure, not zero rows added.
    const odd = answering({ data: null });
    expect((await createSupabaseStore(odd.client).transactions.addMissing("u1", rows)).ok).toBe(false);
  });

  it("says to apply migration 016 when the import function is missing (#301)", async () => {
    const rows = [
      {
        fields: { amount: 1, category_id: "c1", description: null, merchant: "A", date: "2026-05-15", recurrence: "once" as const },
        target: 1,
      },
    ];
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const code of ["42883", "PGRST202"]) {
      const missing = answering({ error: { code, message: "Could not find the function public.import_transactions_chunk" } });
      expect((await createSupabaseStore(missing.client).transactions.addMissing("u1", rows)).ok).toBe(false);
    }
    expect(spy.mock.calls.filter(([m]) => String(m).includes("apply migration 016"))).toHaveLength(2);
    // Any other failure is not blamed on the migration.
    const other = answering({ error: { code: "XX000", message: "boom" } });
    await createSupabaseStore(other.client).transactions.addMissing("u1", rows);
    expect(spy.mock.calls.filter(([m]) => String(m).includes("apply migration 016"))).toHaveLength(2);
    spy.mockRestore();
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

  // Retag across more ids than one PATCH URL carries (#299). Ways it could go wrong:
  // - a later chunk fails and the earlier chunks stay retagged, splitting the
  //   series in two
  // - the rows are put back with the new values, or with one row's merchant
  //   spelling for all of them
  // - putting them back fails too and nothing says so
  // - a retag that fits one request pays for a read it doesn't need
  describe("retag", () => {
    const to = { category_id: "c2", merchant: "New", recurrence: "monthly" as const };
    const ids = Array.from({ length: 150 }, (_, i) => `t${i}`);
    const before = (chunk: string[]) =>
      chunk.map((id, i) => ({ id, category_id: "c1", merchant: i % 2 ? "Old" : "old ", recurrence: "monthly", ends_on: null }));
    const jwt = { code: "PGRST301", message: "JWT expired" };

    it("sends a retag that fits one request as one PATCH, with no read", async () => {
      const { client, calls } = answering({});
      const result = await createSupabaseStore(client).transactions.retag("u1", ids.slice(0, 100), to);
      expect(result.ok).toBe(true);
      expect(calls.filter((c) => c.startsWith("update("))).toHaveLength(1);
      expect(calls.some((c) => c.startsWith("select("))).toBe(false);
    });

    it("puts the earlier chunks back when a later one fails", async () => {
      const { client, calls } = answering([
        { data: before(ids.slice(0, 100)) },
        {},
        { data: before(ids.slice(100)) },
        { error: jwt },
        {},
      ]);
      const result = await createSupabaseStore(client).transactions.retag("u1", ids, to);
      expect(result).toEqual({ ok: false, error: { kind: "failed", cause: jwt } });
      const updates = calls.filter((c) => c.startsWith("update("));
      expect(updates).toHaveLength(4);
      // Put back as each row was, one PATCH per spelling.
      expect(updates.slice(2)).toEqual([
        'update({"category_id":"c1","merchant":"old ","recurrence":"monthly","ends_on":null})',
        'update({"category_id":"c1","merchant":"Old","recurrence":"monthly","ends_on":null})',
      ]);
      const restored = calls.filter((c) => c.startsWith('in("id"')).slice(-2);
      expect(restored.map((c) => JSON.parse(c.slice('in("id", '.length, -1)).length)).toEqual([50, 50]);
    });

    it("says so when the chunks couldn't be put back", async () => {
      const { client } = answering([
        { data: before(ids.slice(0, 100)) },
        {},
        { error: jwt },
        { error: { code: "08006", message: "connection lost" } },
      ]);
      const result = await createSupabaseStore(client).transactions.retag("u1", ids, to);
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).toContain("connection lost");
      expect(JSON.stringify(result)).toContain("JWT expired");
    });
  });

  // Reading one series (#304). Ways it could go wrong, on top of the memory
  // store's (memory-store.test.ts):
  // - the merchant is matched in the query, which can't trim or ignore case
  //   the way seriesKey does, so a row of the series is missed
  // - a row with no category is filtered out by an `in` on category_id
  // - a one-off-only request reads every row, or reads at all
  describe("listSeries", () => {
    const row = (merchant: string | null, category_id: string | null, recurrence = "monthly") => ({
      id: `${merchant}-${category_id}-${recurrence}`,
      amount: 1,
      merchant,
      date: "2026-05-15",
      recurrence,
      category_id,
    });

    it("filters on recurrence and category, and matches the merchant as seriesKey does", async () => {
      const { client, calls } = answering({
        data: [row(" NETFLIX ", "c1"), row("Hulu", "c1"), row("Netflix", "c2"), row("Netflix", "c1", "weekly")],
      });
      const result = await createSupabaseStore(client).transactions.listSeries([
        { merchant: "netflix", category_id: "c1", recurrence: "monthly" },
      ]);
      expect(result.ok && result.value.map((t) => t.id)).toEqual([" NETFLIX -c1-monthly"]);
      expect(calls).toContain('in("recurrence", ["monthly"])');
      expect(calls).toContain('in("category_id", ["c1"])');
      expect(calls.some((c) => !c.startsWith("select(") && c.includes("merchant"))).toBe(false);
    });

    it("doesn't filter on category when a series has none", async () => {
      const { client, calls } = answering({ data: [row(null, null), row(null, "c1")] });
      const result = await createSupabaseStore(client).transactions.listSeries([
        { merchant: "", category_id: null, recurrence: "monthly" },
        { merchant: "x", category_id: "c1", recurrence: "monthly" },
      ]);
      expect(result.ok && result.value.map((t) => t.id)).toEqual(["null-null-monthly"]);
      expect(calls.some((c) => !c.startsWith("select(") && c.includes("category_id"))).toBe(false);
    });

    it("reads nothing for a one-off", async () => {
      const { client, calls } = answering({ data: [row("a", "c1", "once")] });
      const result = await createSupabaseStore(client).transactions.listSeries([
        { merchant: "a", category_id: "c1", recurrence: "once" },
      ]);
      expect(result).toEqual({ ok: true, value: [] });
      expect(calls).toEqual([]);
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

    // Hitting the page limit (#302). Ways it could go wrong:
    // - the last allowed page comes back full and the rows read so far are
    //   returned as if they were all of them
    // - a list that ends on a short page (any real user, under the 10,000 cap)
    //   is refused
    it("refuses a list that still had a full page when it hit the page limit", async () => {
      const { client, requests } = capped(11_000, 1000);
      const result = await createSupabaseStore(client).transactions.listAll();
      expect(result.ok).toBe(false);
      expect(requests).toHaveLength(11);
    });

    it("returns every row of the largest list a user can have", async () => {
      const { client } = capped(10_999, 1000);
      const result = await createSupabaseStore(client).transactions.listAll();
      expect(result.ok && result.value).toHaveLength(10_999);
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
