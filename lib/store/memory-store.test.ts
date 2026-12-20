import { describe, it, expect } from "vitest";
import {
  MAX_AMOUNT,
  MAX_CATEGORIES,
  MAX_DESCRIPTION_LENGTH,
  MAX_INCOME_SOURCES,
  MAX_TRANSACTIONS,
} from "@/lib/utils/limits";
import { createMemoryStore, type MemoryData, type MemoryOptions } from "./memory-store";

const ME = "user-me";
const OTHER = "user-other";

function emptyData(): MemoryData {
  return {
    profile: { id: ME, savings_balance: 100, onboarded: false },
    categories: [
      { id: "preset", user_id: null, name: "Food", color: "#111111", icon: "utensils", is_preset: true, created_at: "2026-01-01" },
      { id: "mine", user_id: ME, name: "Books", color: "#222222", icon: "tag", is_preset: false, created_at: "2026-01-02" },
      { id: "theirs", user_id: OTHER, name: "Secret", color: "#333333", icon: "tag", is_preset: false, created_at: "2026-01-03" },
    ],
    transactions: [],
    incomeSources: [],
  };
}

function setup(extra: Partial<MemoryOptions> = {}) {
  const data = emptyData();
  const store = createMemoryStore({ viewerId: ME, data, ...extra });
  return { data, store };
}

const expense = (over: Record<string, unknown> = {}) => ({
  amount: 10,
  category_id: "preset",
  description: null,
  merchant: null,
  date: "2026-05-15",
  recurrence: "once" as const,
  ...over,
});

describe("categories", () => {
  it("compares names ignoring case, like the unique index on lower(name)", async () => {
    const { store } = setup();
    expect((await store.categories.add(ME, { name: "Pets", color: "#112233" })).ok).toBe(true);
    for (const name of ["Pets", "pets"]) {
      expect(await store.categories.add(ME, { name, color: "#112233" })).toEqual({
        ok: false,
        error: { kind: "duplicate" },
      });
    }
  });

  it("lets two users share a name", async () => {
    const { store } = setup();
    // "Secret" belongs to someone else; the same name is free for me.
    expect((await store.categories.add(ME, { name: "Secret", color: "#112233" })).ok).toBe(true);
  });

  it("hides other users' categories and lists presets first", async () => {
    const { store } = setup();
    const visible = await store.categories.listVisible();
    expect(visible.ok && visible.value.map((c) => c.id)).toEqual(["preset", "mine"]);
    expect(await store.categories.find("theirs")).toEqual({ ok: true, value: null });
  });

  it("deletes only the user's own custom categories, and uncategorises their expenses", async () => {
    const { store, data } = setup();
    await store.transactions.add(ME, expense({ category_id: "mine" }));

    await store.categories.remove(ME, "preset");
    await store.categories.remove(ME, "theirs");
    expect(data.categories.map((c) => c.id)).toEqual(["preset", "mine", "theirs"]);

    await store.categories.remove(ME, "mine");
    expect(data.categories.map((c) => c.id)).toEqual(["preset", "theirs"]);
    expect(data.transactions[0].category_id).toBeNull();
  });

  it("stops at the per-user cap", async () => {
    const { store, data } = setup();
    for (let i = 0; i < MAX_CATEGORIES - 1; i++) {
      data.categories.push({ ...data.categories[1], id: `c${i}`, name: `Cat ${i}` });
    }
    expect(data.categories.filter((c) => c.user_id === ME)).toHaveLength(MAX_CATEGORIES);
    expect(await store.categories.add(ME, { name: "One too many", color: "#112233" })).toEqual({
      ok: false,
      error: { kind: "row-limit" },
    });
  });
});

describe("transactions", () => {
  it("counts text in code points, like char_length", async () => {
    const { store } = setup();
    const atLimit = "😀".repeat(MAX_DESCRIPTION_LENGTH);
    expect((await store.transactions.add(ME, expense({ description: atLimit }))).ok).toBe(true);
    const over = await store.transactions.add(ME, expense({ description: atLimit + "😀" }));
    expect(over.ok).toBe(false);
    expect(JSON.stringify(over)).toContain("transactions_description_length");
  });

  it("refuses a category the writer may not use, on insert and when it changes", async () => {
    const { store, data } = setup();
    expect(await store.transactions.add(ME, expense({ category_id: "theirs" }))).toEqual({
      ok: false,
      error: { kind: "category-unavailable" },
    });
    expect(await store.transactions.add(ME, expense({ category_id: "nope" }))).toEqual({
      ok: false,
      error: { kind: "category-unavailable" },
    });
    // No category at all is fine.
    expect((await store.transactions.add(ME, expense({ category_id: null }))).ok).toBe(true);

    const id = data.transactions[0].id;
    expect(await store.transactions.update(ME, id, expense({ category_id: "theirs" }))).toEqual({
      ok: false,
      error: { kind: "category-unavailable" },
    });
    expect(await store.transactions.update(ME, id, expense({ category_id: "mine" }))).toEqual({
      ok: true,
      value: true,
    });
  });

  // Reading one series instead of every repeating row (#304). Ways it could go wrong:
  // - a row of the series is missed because its merchant differs only in case
  //   or spacing, or because it has no merchant or no category
  // - a row of another series, a one-off, or someone else's row comes back
  // - two series read together lose listRecurring's order, which breaks date
  //   ties by list position
  it("lists only the rows of the named series, in listRecurring's order", async () => {
    const { store, data } = setup();
    const add = (merchant: string | null, date: string, over: Record<string, unknown> = {}) =>
      store.transactions.add(ME, expense({ merchant, date, recurrence: "monthly", ...over }));
    await add("Netflix", "2026-01-01");
    await add(" NETFLIX ", "2026-03-01");
    await add("Netflix", "2026-02-01", { recurrence: "once" });
    await add("Netflix", "2026-02-01", { recurrence: "weekly" });
    await add("Netflix", "2026-02-01", { category_id: "mine" });
    await add("Hulu", "2026-03-01");
    await add(null, "2026-03-01", { category_id: null });
    await add("", "2026-02-01", { category_id: null });
    data.transactions.push({ ...data.transactions[0], id: "theirs", user_id: OTHER });

    const of = (merchant: string | null, category_id: string | null = "preset") =>
      ({ merchant, category_id, recurrence: "monthly" });
    const ids = async (...series: ReturnType<typeof of>[]) => {
      const rows = await store.transactions.listSeries(series);
      if (!rows.ok) throw new Error("read failed");
      return rows.value.map((t) => `${t.merchant}@${t.date}`);
    };
    expect(await ids(of("netflix"))).toEqual([" NETFLIX @2026-03-01", "Netflix@2026-01-01"]);
    expect(await ids(of(null, null))).toEqual(["null@2026-03-01", "@2026-02-01"]);
    expect(await ids(of("hulu"), of("Netflix"))).toEqual([
      "Hulu@2026-03-01",
      " NETFLIX @2026-03-01",
      "Netflix@2026-01-01",
    ]);
    expect(await ids(of("Netflix", null), { ...of("Netflix"), recurrence: "once" })).toEqual([]);
  });

  it("retag changes only category, merchant and recurrence, not date or amount", async () => {
    const { store, data } = setup();
    await store.transactions.add(ME, expense({ amount: 10, date: "2026-03-01", recurrence: "monthly", merchant: "Old" }));
    const id = data.transactions[0].id;
    // The full edit fields, as the entity layer passes them.
    const fields = expense({ amount: 99, date: "2026-05-01", recurrence: "weekly", merchant: "New", category_id: "mine" });
    expect((await store.transactions.retag(ME, [id], fields)).ok).toBe(true);
    expect(data.transactions[0]).toMatchObject({
      amount: 10,
      date: "2026-03-01",
      merchant: "New",
      recurrence: "weekly",
      category_id: "mine",
    });
    // A one-off has nothing to end.
    data.transactions[0].ends_on = "2026-12-01";
    await store.transactions.retag(ME, [id], expense({ recurrence: "once" }));
    expect(data.transactions[0].ends_on).toBeNull();
  });

  it("retags nothing when the write fails, like the one statement it stands for", async () => {
    const { store, data } = setup();
    await store.transactions.add(ME, expense({ recurrence: "monthly", merchant: "Old" }));
    await store.transactions.add(ME, expense({ recurrence: "monthly", merchant: "Old" }));
    const failing = createMemoryStore({ viewerId: ME, data, failWrites: true });
    const ids = data.transactions.map((t) => t.id);
    expect((await failing.transactions.retag(ME, ids, expense({ recurrence: "monthly", merchant: "New" }))).ok).toBe(false);
    expect(data.transactions.map((t) => t.merchant)).toEqual(["Old", "Old"]);
  });

  // transactions_ends_on_check: ends_on is null, or the row recurs and ends_on >= date.
  it("refuses an edit that moves the date past ends_on, as the CHECK would", async () => {
    const { store, data } = setup();
    await store.transactions.add(ME, expense({ date: "2026-03-01", recurrence: "monthly" }));
    const id = data.transactions[0].id;
    expect((await store.transactions.setEndsOn(ME, id, "2026-04-01")).ok).toBe(true);
    const moved = await store.transactions.update(ME, id, expense({ date: "2026-05-01", recurrence: "monthly" }));
    expect(!moved.ok && moved.error.kind).toBe("failed");
    expect(JSON.stringify(moved)).toContain("transactions_ends_on_check");
    expect(data.transactions[0]).toMatchObject({ date: "2026-03-01", ends_on: "2026-04-01" });
    // Becoming a one-off clears the end, so that edit is fine.
    expect(await store.transactions.update(ME, id, expense({ date: "2026-05-01" }))).toEqual({ ok: true, value: true });
    expect(data.transactions[0].ends_on).toBeNull();
  });

  it("refuses an end date on a one-off, as the CHECK would", async () => {
    const { store, data } = setup();
    await store.transactions.add(ME, expense({ date: "2026-03-01" }));
    const ended = await store.transactions.setEndsOn(ME, data.transactions[0].id, "2026-04-01");
    expect(!ended.ok && ended.error.kind).toBe("failed");
    expect(JSON.stringify(ended)).toContain("transactions_ends_on_check");
    expect(data.transactions[0].ends_on ?? null).toBeNull();
  });

  it("enforces the CHECK constraints as a failure, not a user message", async () => {
    const { store } = setup();
    for (const bad of [
      expense({ amount: 0 }),
      expense({ amount: MAX_AMOUNT + 1 }),
      expense({ description: "x".repeat(201) }),
      expense({ merchant: "x".repeat(101) }),
    ]) {
      const result = await store.transactions.add(ME, bad);
      expect(!result.ok && result.error.kind).toBe("failed");
    }
  });

  it("stops at the per-user cap", async () => {
    const { store, data } = setup();
    const template = { ...expense(), id: "", user_id: ME, category_id: null, created_at: "2026-01-01" };
    for (let i = 0; i < MAX_TRANSACTIONS; i++) data.transactions.push({ ...template, id: `t${i}` });
    expect(await store.transactions.add(ME, expense())).toEqual({
      ok: false,
      error: { kind: "row-limit" },
    });
  });

  // addMany is one insert statement. Ways it can go wrong: a bad row in the
  // middle leaves the rows before it saved; the cap is checked once for the
  // batch instead of per row, letting a batch run past it; a fault or another
  // user's id saves anything.
  describe("addMany", () => {
    it("adds every row in order", async () => {
      const { store } = setup();
      expect(
        await store.transactions.addMany(ME, [expense({ merchant: "a" }), expense({ merchant: "b" })])
      ).toEqual({ ok: true, value: undefined });
      const all = await store.transactions.listAll();
      expect(all.ok && all.value.map((t) => t.merchant)).toEqual(["b", "a"]);
    });

    it("saves none of the rows when one is turned down", async () => {
      const { store, data } = setup();
      const ok = expense();
      for (const [bad, kind] of [
        [expense({ category_id: "theirs" }), "category-unavailable"],
        [expense({ amount: 0 }), "failed"],
      ] as const) {
        const result = await store.transactions.addMany(ME, [ok, bad, ok]);
        expect(!result.ok && result.error.kind).toBe(kind);
      }
      expect(data.transactions).toHaveLength(0);
    });

    it("counts each row against the cap", async () => {
      const { store, data } = setup();
      const template = { ...expense(), id: "", user_id: ME, category_id: null, created_at: "2026-01-01" };
      for (let i = 0; i < MAX_TRANSACTIONS - 1; i++) data.transactions.push({ ...template, id: `t${i}` });
      expect(await store.transactions.addMany(ME, [expense(), expense()])).toEqual({
        ok: false,
        error: { kind: "row-limit" },
      });
      expect(data.transactions).toHaveLength(MAX_TRANSACTIONS - 1);
      expect((await store.transactions.addMany(ME, [expense()])).ok).toBe(true);
    });

    it("gives one batch one created_at, like now() in one statement, and breaks the tie by id", async () => {
      const { store, data } = setup();
      // Enough rows that the id sequence crosses a digit boundary (9 -> 10).
      const rows = Array.from({ length: 12 }, (_, i) => expense({ merchant: `m${i}` }));
      expect((await store.transactions.addMany(ME, rows)).ok).toBe(true);
      expect(new Set(data.transactions.map((t) => t.created_at)).size).toBe(1);
      const all = await store.transactions.listAll();
      const ids = all.ok ? all.value.map((t) => t.id) : [];
      expect(ids).toEqual([...ids].sort().reverse());
      expect(all.ok && all.value.map((t) => t.merchant)).toEqual(rows.map((r) => r.merchant).reverse());
    });

    it("saves nothing on a fault or for another user", async () => {
      const broken = setup({ failWrites: true });
      expect((await broken.store.transactions.addMany(ME, [expense()])).ok).toBe(false);
      expect(broken.data.transactions).toHaveLength(0);
      const { store, data } = setup();
      expect((await store.transactions.addMany(OTHER, [expense()])).ok).toBe(false);
      expect(data.transactions).toHaveLength(0);
    });
  });

  // addMissing is the import's locked check-and-insert (#301). Ways it can go
  // wrong: it counts another user's rows or ignores the user's own; it keys
  // looser or stricter than the plan (merchant case and spaces, null against
  // ""); a skipped row is still checked, or an inserted one is not; the counts
  // don't add up to the rows given; a refused chunk leaves part of it saved.
  describe("addMissing", () => {
    const row = (fields = {}, target = 1) => ({ fields: expense(fields), target });
    const count = async (store: ReturnType<typeof setup>["store"]) => {
      const all = await store.transactions.listAll();
      return all.ok ? all.value.length : -1;
    };

    it("inserts while the user holds fewer than the target, and counts what it skipped", async () => {
      const { store } = setup();
      // The file has two identical rows: targets 1 and 2 on an empty table.
      expect(await store.transactions.addMissing(ME, [row({}, 1), row({}, 2)])).toEqual({
        ok: true,
        value: { added: 2, skipped: 0 },
      });
      // The same chunk again: both are held already.
      expect(await store.transactions.addMissing(ME, [row({}, 1), row({}, 2)])).toEqual({
        ok: true,
        value: { added: 0, skipped: 2 },
      });
      // A third copy beyond what was held goes in.
      expect(await store.transactions.addMissing(ME, [row({}, 3)])).toEqual({
        ok: true,
        value: { added: 1, skipped: 0 },
      });
      expect(await count(store)).toBe(3);
    });

    it("does not count another user's identical row", async () => {
      const { store, data } = setup();
      data.transactions.push({ ...expense(), id: "theirs", user_id: OTHER, created_at: "2026-01-01" });
      expect(await store.transactions.addMissing(ME, [row()])).toEqual({ ok: true, value: { added: 1, skipped: 0 } });
    });

    it("keys the merchant by trim and case, and a null one as empty, as the plan does", async () => {
      const { store } = setup();
      await store.transactions.addMissing(ME, [row({ merchant: " Blue Bottle " })]);
      expect(await store.transactions.addMissing(ME, [row({ merchant: "blue bottle" })])).toEqual({
        ok: true,
        value: { added: 0, skipped: 1 },
      });
      await store.transactions.addMissing(ME, [row({ merchant: null, description: null }, 1)]);
      expect(await store.transactions.addMissing(ME, [row({ merchant: "", description: null }, 1)])).toEqual({
        ok: true,
        value: { added: 0, skipped: 1 },
      });
    });

    it("does not check a row it skips, and saves none of the chunk when one it inserts is turned down", async () => {
      const { store, data } = setup();
      await store.transactions.addMissing(ME, [row()]);
      // The held row is skipped, so its category is never looked at.
      expect(await store.transactions.addMissing(ME, [row({}, 1)])).toMatchObject({ ok: true });
      const before = data.transactions.length;
      const bad = await store.transactions.addMissing(ME, [row({ merchant: "new" }), row({ category_id: "theirs" })]);
      expect(!bad.ok && bad.error.kind).toBe("category-unavailable");
      expect(data.transactions).toHaveLength(before);
    });

    it("counts each inserted row against the cap, and the skipped ones not at all", async () => {
      const { store, data } = setup();
      const template = { ...expense(), id: "", user_id: ME, category_id: null, created_at: "2026-01-01" };
      for (let i = 0; i < MAX_TRANSACTIONS - 1; i++) data.transactions.push({ ...template, id: `t${i}`, merchant: `m${i}` });
      const held = row({ merchant: "m0", category_id: null }, 1);
      expect(await store.transactions.addMissing(ME, [held, row({ merchant: "x" }), row({ merchant: "y" })])).toEqual({
        ok: false,
        error: { kind: "row-limit" },
      });
      expect(await store.transactions.addMissing(ME, [held, row({ merchant: "x" })])).toEqual({
        ok: true,
        value: { added: 1, skipped: 1 },
      });
    });

    it("saves nothing on a fault or for another user", async () => {
      const broken = setup({ failWrites: true });
      expect((await broken.store.transactions.addMissing(ME, [row()])).ok).toBe(false);
      expect(broken.data.transactions).toHaveLength(0);
      const { store, data } = setup();
      expect((await store.transactions.addMissing(OTHER, [row()])).ok).toBe(false);
      expect(data.transactions).toHaveLength(0);
    });
  });

  it("reports an update to a missing row as not found, and a delete of one as fine", async () => {
    const { store } = setup();
    expect(await store.transactions.update(ME, "nope", expense())).toEqual({ ok: true, value: false });
    expect(await store.transactions.remove(ME, "nope")).toEqual({ ok: true, value: undefined });
    expect(await store.incomeSources.remove(ME, "nope")).toEqual({ ok: true, value: undefined });
  });

  it("lists newest first and joins the category", async () => {
    const { store } = setup();
    await store.transactions.add(ME, expense({ date: "2026-05-01", merchant: "old" }));
    await store.transactions.add(ME, expense({ date: "2026-05-10", merchant: "new" }));
    await store.transactions.add(ME, expense({ date: "2026-05-10", merchant: "newer", category_id: "mine" }));

    const all = await store.transactions.listAll();
    expect(all.ok && all.value.map((t) => t.merchant)).toEqual(["newer", "new", "old"]);
    expect(all.ok && all.value[0].category?.name).toBe("Books");

    const since = await store.transactions.listSince("2026-05-10");
    expect(since.ok && since.value).toHaveLength(2);
    const recent = await store.transactions.listRecent(1);
    expect(recent.ok && recent.value.map((t) => t.merchant)).toEqual(["newer"]);
  });
});

describe("income sources", () => {
  const source = { name: "Pay", amount: 10, recurrence: "monthly", starts_on: null, ends_on: null, pay_on: null };

  it("enforces the cap before the CHECKs, like the trigger does", async () => {
    const { store, data } = setup();
    for (let i = 0; i < MAX_INCOME_SOURCES; i++) {
      data.incomeSources.push({ id: `i${i}`, user_id: ME, ...source, created_at: "2026-01-01" });
    }
    // Invalid *and* over the cap: the cap is what is reported.
    expect(await store.incomeSources.add(ME, { ...source, amount: -1 })).toEqual({
      ok: false,
      error: { kind: "row-limit" },
    });
  });

  it("rejects an end before a start and a recurrence income can't have", async () => {
    const { store } = setup();
    const ordered = await store.incomeSources.add(ME, { ...source, starts_on: "2026-06-01", ends_on: "2026-05-01" });
    expect(!ordered.ok && ordered.error.kind).toBe("failed");
    const daily = await store.incomeSources.add(ME, { ...source, recurrence: "daily" });
    expect(!daily.ok && daily.error.kind).toBe("failed");
  });

  // Ways it can fail: pay_on is dropped on the way in or out; a row stored
  // without it comes back as undefined instead of null; a pay day after the
  // end or before the start is kept although migration 011 refuses it.
  it("keeps a pay day, reads a row without one as null, and refuses one outside the dates", async () => {
    const { store, data } = setup();
    expect(await store.incomeSources.add(ME, { ...source, pay_on: "2026-07-25" })).toEqual({ ok: true, value: undefined });
    // Stored before migration 011: no pay_on at all.
    data.incomeSources.push({ id: "old", user_id: ME, name: "Old", amount: 10, recurrence: "monthly", starts_on: null, ends_on: null, created_at: "2099-01-01" });
    const listed = await store.incomeSources.list();
    expect(listed.ok && listed.value.map((s) => s.pay_on)).toEqual(["2026-07-25", null]);

    const late = await store.incomeSources.add(ME, { ...source, ends_on: "2026-07-01", pay_on: "2026-07-02" });
    expect(!late.ok && late.error.kind).toBe("failed");
    const early = await store.incomeSources.add(ME, { ...source, starts_on: "2026-07-01", pay_on: "2026-06-30" });
    expect(!early.ok && early.error.kind).toBe("failed");
  });
});

describe("profile", () => {
  it("flips onboarded once and reports who won", async () => {
    const { store } = setup();
    expect(await store.profiles.markOnboarded(ME, 500)).toEqual({ ok: true, value: true });
    expect(await store.profiles.markOnboarded(ME, 500)).toEqual({ ok: true, value: false });
    expect(await store.profiles.createOnboarded(ME, 500)).toEqual({
      ok: false,
      error: { kind: "duplicate" },
    });
  });

  it("creates a missing profile, and treats updating one that is missing as zero rows", async () => {
    const { store, data } = setup();
    data.profile = null;
    expect(await store.profiles.setSavings(ME, 5)).toEqual({ ok: true, value: undefined });
    expect(await store.profiles.markOnboarded(ME, 5)).toEqual({ ok: true, value: false });
    expect(await store.profiles.createOnboarded(ME, 5)).toEqual({ ok: true, value: undefined });
    expect(data.profile).toEqual({ id: ME, savings_balance: 5, onboarded: true });
  });

  it("holds the savings range", async () => {
    const { store } = setup();
    const negative = await store.profiles.setSavings(ME, -1);
    expect(!negative.ok && negative.error.kind).toBe("failed");
    const huge = await store.profiles.setSavings(ME, MAX_AMOUNT + 1);
    expect(!huge.ok && huge.error.kind).toBe("failed");
  });
});

describe("faults and scoping", () => {
  it("returns a failed read as an error, and a dropped connection as a throw", async () => {
    const failing = setup({ failReads: "error" }).store;
    const result = await failing.incomeSources.list();
    expect(!result.ok && result.error.kind).toBe("failed");

    const dropped = setup({ failReads: "throw" }).store;
    await expect(dropped.incomeSources.list()).rejects.toThrow(/simulated/);
  });

  it("fails every write when told to", async () => {
    const { store } = setup({ failWrites: true });
    const result = await store.transactions.add(ME, expense());
    expect(!result.ok && result.error.kind).toBe("failed");
  });

  it("refuses a write for someone other than the signed-in user", async () => {
    const { store, data } = setup();
    const result = await store.transactions.add(OTHER, expense());
    expect(!result.ok && result.error.kind).toBe("failed");
    expect(data.transactions).toEqual([]);
  });
});
