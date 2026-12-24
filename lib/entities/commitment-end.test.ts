import { describe, it, expect, vi } from "vitest";
import { createMemoryStore, type MemoryData } from "@/lib/store/memory-store";
import { recurringMonthlyTotal } from "@/lib/utils/recurrence";
import {
  createTransaction,
  deleteTransaction,
  resumeRecurring,
  SERIES_NOT_UPDATED_MESSAGE,
  stopRecurring,
  UNNAMED_SERIES_MESSAGE,
  updateTransaction,
} from "./transaction";
import { seriesWrites } from "./series";
import type { Store } from "./write";
import { presetCategory, USER } from "@/lib/test-support";
import { GENERIC_ERROR } from "@/lib/utils/errors";

function seed(): { store: Store; data: MemoryData } {
  const tx = (id: string, date: string, over: Record<string, unknown> = {}) => ({
    id,
    user_id: USER,
    amount: 15,
    description: null,
    merchant: "Netflix",
    category_id: "cat-fun",
    date,
    recurrence: "monthly",
    created_at: `${date}T00:00:00Z`,
    ...over,
  });
  const data: MemoryData = {
    profile: { id: USER, savings_balance: 1000, onboarded: true },
    categories: [presetCategory("cat-fun", "Fun"), presetCategory("cat-other", "Other")],
    transactions: [tx("t1", "2026-09-01"), tx("t2", "2026-10-01"), tx("t3", "2026-11-01")],
    incomeSources: [],
  };
  return { store: createMemoryStore({ viewerId: USER, data }), data };
}

async function monthly(store: Store, asOf: string) {
  const rows = await store.transactions.listRecurring();
  if (!rows.ok) throw new Error("read failed");
  return recurringMonthlyTotal(rows.value, asOf);
}

const fields = (merchant: string | null) => ({
  amount: 15,
  category_id: "cat-fun",
  description: null,
  merchant,
  date: "2026-11-01",
  recurrence: "monthly",
});

describe("stopping a recurring expense", () => {
  it("stops it counting from that day and keeps every row", async () => {
    const { store } = seed();
    expect(await monthly(store, "2026-11-27")).toBe(15);

    const result = await stopRecurring(store, USER, "t3", "2026-11-27");
    expect(result.ok).toBe(true);

    expect(await monthly(store, "2026-11-26")).toBe(15);
    expect(await monthly(store, "2026-11-27")).toBe(0);
    const all = await store.transactions.listAll();
    expect(all.ok && all.value).toHaveLength(3);
  });

  it("counts again when resumed", async () => {
    const { store } = seed();
    await stopRecurring(store, USER, "t3", "2026-11-27");
    await resumeRecurring(store, USER, "t3");
    expect(await monthly(store, "2026-11-27")).toBe(15);
  });

  it("refuses a one-off, which has nothing to end", async () => {
    const { store, data } = seed();
    data.transactions[2].recurrence = "once";
    const result = await stopRecurring(store, USER, "t3", "2026-11-27");
    expect(result).toEqual({ ok: false, error: "That isn't a repeating expense any more." });
  });

  // Two tabs: A is the newest row when the page loads, then B is logged, then Stop on A.
  describe("from a row a newer entry has replaced", () => {
    async function withNewerRow() {
      const s = seed();
      const logged = await createTransaction(s.store, USER, { ...fields("Netflix"), date: "2026-11-15" });
      expect(logged.ok).toBe(true);
      return s;
    }

    it("refuses to stop, and writes nothing", async () => {
      const { store, data } = await withNewerRow();
      const result = await stopRecurring(store, USER, "t3", "2026-11-27");
      expect(result).toEqual({ ok: false, error: "A newer entry stands for this now." });
      expect(data.transactions.every((t) => !t.ends_on)).toBe(true);
      expect(await monthly(store, "2026-11-27")).toBe(15);
    });

    it("refuses to resume, and writes nothing", async () => {
      const { store, data } = await withNewerRow();
      const head = data.transactions.find((t) => t.date === "2026-11-15")!;
      expect((await stopRecurring(store, USER, head.id, "2026-11-27")).ok).toBe(true);
      const result = await resumeRecurring(store, USER, "t3");
      expect(result).toEqual({ ok: false, error: "A newer entry stands for this now." });
      expect(await monthly(store, "2026-11-27")).toBe(0);
    });
  });

  it("won't end a series before its last row", async () => {
    const { store } = seed();
    const result = await stopRecurring(store, USER, "t3", "2026-10-01");
    expect(result.ok).toBe(false);
  });
});

describe("editing the newest row of a series", () => {
  it("carries a merchant change back so the series is not counted twice", async () => {
    const { store } = seed();
    const result = await updateTransaction(store, USER, "t3", {
      ...fields("Netflix Premium"),
    });
    expect(result.ok).toBe(true);
    expect(await monthly(store, "2026-11-27")).toBe(15);
  });

  it("carries a category change back too", async () => {
    const { store } = seed();
    await updateTransaction(store, USER, "t3", { ...fields("Netflix"), category_id: "cat-other" });
    expect(await monthly(store, "2026-11-27")).toBe(15);
  });

  it("moves only that row when an older row is edited", async () => {
    const { store } = seed();
    await updateTransaction(store, USER, "t1", { ...fields("Hulu"), date: "2026-09-01" });
    // Netflix (t2, t3) and Hulu (t1) are now different commitments.
    expect(await monthly(store, "2026-11-27")).toBe(30);
  });

  it("leaves history alone when only the amount changes", async () => {
    const { store, data } = seed();
    await updateTransaction(store, USER, "t3", { ...fields("Netflix"), amount: 20 });
    expect(data.transactions.map((t) => t.amount)).toEqual([15, 15, 20]);
  });

  it("clears an end date when a repeating expense becomes a one-off", async () => {
    const { store, data } = seed();
    await stopRecurring(store, USER, "t3", "2026-11-27");
    const result = await updateTransaction(store, USER, "t3", { ...fields("Netflix"), recurrence: "once" });
    expect(result.ok).toBe(true);
    // The one-off's own end goes; the stop stays with the series on t2.
    expect(data.transactions.map((t) => [t.id, t.ends_on ?? null])).toEqual([
      ["t1", null], ["t2", "2026-11-27"], ["t3", null],
    ]);
  });

  it("leaves earlier rows repeating when the newest becomes a one-off", async () => {
    const { store, data } = seed();
    await updateTransaction(store, USER, "t3", { ...fields("Netflix"), recurrence: "once" });
    expect(data.transactions.map((t) => t.recurrence)).toEqual(["monthly", "monthly", "once"]);
  });
});

// A stop lives on the newest row of its series only. Ways that could go wrong
// once that row changes:
// - deleting the stopped newest row hands "newest" to an older row with no
//   end date, so the commitment counts again
// - deleting a stopped row that is the only row: nothing to carry to, the
//   delete must still go through
// - deleting a row that was never stopped must not invent an end date
// - an end date left on an older row (a stop that was since resumed by a
//   later row) must not be carried onto the resumed series on delete
// - re-dating the stopped newest row before a sibling: the sibling becomes
//   newest with no end date (carry to t2, clear t3)
// - re-dating a sibling to between the stopped row's date and the end day:
//   same thing from the other side (carry to t2, clear t3)
// - re-dating a sibling past the end day means it kept happening, which
//   resumes the series by design: must NOT carry
// - editing only the amount of the stopped newest row must move nothing
// - turning the stopped newest row into a one-off clears its own end date, so
//   the series reopens unless the stop moves to the next row
// - turning an older row into a one-off must not carry an end date left on it
// - turning a never-stopped newest row into a one-off must not invent one
// - a carried end date must still be on or after its row's date
//   (transactions_ends_on_check), or the store refuses it
describe("keeping a stop when the newest row changes", () => {
  const STOP = "2026-11-27";
  const ends = (data: MemoryData) => data.transactions.map((t) => [t.id, t.ends_on ?? null]);
  const endsOnOrAfterDate = (data: MemoryData) =>
    data.transactions.every((t) => !t.ends_on || t.ends_on >= t.date);

  it("carries the stop to the next row when the stopped newest row is deleted", async () => {
    const { store, data } = seed();
    await stopRecurring(store, USER, "t3", STOP);
    const result = await deleteTransaction(store, USER, "t3");
    expect(result.ok).toBe(true);
    expect(ends(data)).toEqual([["t1", null], ["t2", STOP]]);
    expect(endsOnOrAfterDate(data)).toBe(true);
    expect(await monthly(store, "2026-11-26")).toBe(15);
    expect(await monthly(store, STOP)).toBe(0);
  });

  it("still deletes a stopped row that was the only one", async () => {
    const { store, data } = seed();
    data.transactions.splice(0, 2);
    await stopRecurring(store, USER, "t3", STOP);
    const result = await deleteTransaction(store, USER, "t3");
    expect(result.ok).toBe(true);
    expect(data.transactions).toHaveLength(0);
    expect(await monthly(store, STOP)).toBe(0);
  });

  it("adds no end date when a row that was never stopped is deleted", async () => {
    const { store, data } = seed();
    await deleteTransaction(store, USER, "t3");
    expect(ends(data)).toEqual([["t1", null], ["t2", null]]);
    expect(await monthly(store, STOP)).toBe(15);
  });

  it("doesn't carry an end date left on an older row onto the series", async () => {
    const { store, data } = seed();
    // t2 was stopped, then t3 was logged after it, so the series counts.
    data.transactions[1].ends_on = STOP;
    expect(await monthly(store, STOP)).toBe(15);
    await deleteTransaction(store, USER, "t2");
    expect(ends(data)).toEqual([["t1", null], ["t3", null]]);
    expect(await monthly(store, STOP)).toBe(15);
  });

  it("carries the stop when the stopped newest row is re-dated before a sibling", async () => {
    const { store, data } = seed();
    await stopRecurring(store, USER, "t3", STOP);
    const result = await updateTransaction(store, USER, "t3", { ...fields("Netflix"), date: "2026-09-15" });
    expect(result.ok).toBe(true);
    expect(ends(data)).toEqual([["t1", null], ["t2", STOP], ["t3", null]]);
    expect(endsOnOrAfterDate(data)).toBe(true);
    expect(await monthly(store, "2026-11-26")).toBe(15);
    expect(await monthly(store, STOP)).toBe(0);
  });

  it("carries the stop when a sibling is re-dated between the stopped row and the end day", async () => {
    const { store, data } = seed();
    await stopRecurring(store, USER, "t3", STOP);
    await updateTransaction(store, USER, "t2", { ...fields("Netflix"), date: "2026-11-15" });
    expect(ends(data)).toEqual([["t1", null], ["t2", STOP], ["t3", null]]);
    expect(endsOnOrAfterDate(data)).toBe(true);
    expect(await monthly(store, STOP)).toBe(0);
  });

  it("lets a sibling re-dated past the end day resume the series", async () => {
    const { store, data } = seed();
    await stopRecurring(store, USER, "t3", STOP);
    await updateTransaction(store, USER, "t2", { ...fields("Netflix"), date: "2026-12-01" });
    expect(ends(data)).toEqual([["t1", null], ["t2", null], ["t3", STOP]]);
    expect(await monthly(store, "2026-12-05")).toBe(15);
  });

  it("moves nothing when only the amount of the stopped row changes", async () => {
    const { store, data } = seed();
    await stopRecurring(store, USER, "t3", STOP);
    await updateTransaction(store, USER, "t3", { ...fields("Netflix"), amount: 20 });
    expect(ends(data)).toEqual([["t1", null], ["t2", null], ["t3", STOP]]);
    expect(await monthly(store, STOP)).toBe(0);
    expect(await monthly(store, "2026-11-26")).toBe(20);
  });

  it("keeps the series stopped when the stopped newest row becomes a one-off", async () => {
    const { store, data } = seed();
    await stopRecurring(store, USER, "t3", STOP);
    const result = await updateTransaction(store, USER, "t3", { ...fields("Netflix"), recurrence: "once" });
    expect(result.ok).toBe(true);
    expect(ends(data)).toEqual([["t1", null], ["t2", STOP], ["t3", null]]);
    expect(endsOnOrAfterDate(data)).toBe(true);
    expect(await monthly(store, "2026-11-26")).toBe(15);
    expect(await monthly(store, STOP)).toBe(0);
  });

  it("doesn't carry an end date left on an older row that becomes a one-off", async () => {
    const { store, data } = seed();
    data.transactions[1].ends_on = STOP;
    await updateTransaction(store, USER, "t2", { ...fields("Netflix"), date: "2026-10-01", recurrence: "once" });
    expect(ends(data)).toEqual([["t1", null], ["t2", null], ["t3", null]]);
    expect(await monthly(store, STOP)).toBe(15);
  });

  it("adds no end date when a never-stopped newest row becomes a one-off", async () => {
    const { store, data } = seed();
    await updateTransaction(store, USER, "t3", { ...fields("Netflix"), recurrence: "once" });
    expect(ends(data)).toEqual([["t1", null], ["t2", null], ["t3", null]]);
    expect(await monthly(store, STOP)).toBe(15);
  });
});

// Logging a row into a stopped series. Ways that could go wrong:
// - a row backfilled between the stopped newest row and the end day becomes
//   newest with no end date, so the commitment counts again (carry to it,
//   clear the old row)
// - a row logged after the end day means it kept happening, which resumes
//   the series by design: must NOT carry
// - a row backfilled before the newest row changes nothing: the stop stays
// - an end date left on an older row (a resumed stop) must not be carried
//   onto a new row
// - a one-off with the same merchant is not part of the series
// - a carried end date must still be on or after its row's date
describe("keeping a stop when a row is logged into a stopped series", () => {
  const STOP = "2026-11-27";
  const ends = (data: MemoryData) => data.transactions.map((t) => [t.id, t.ends_on ?? null]);
  const endsOnOrAfterDate = (data: MemoryData) =>
    data.transactions.every((t) => !t.ends_on || t.ends_on >= t.date);
  const log = (store: Store, date: string, recurrence = "monthly") =>
    createTransaction(store, USER, { ...fields("Netflix"), date, recurrence });

  it("carries the stop to a row backfilled between the newest row and the end day", async () => {
    const { store, data } = seed();
    await stopRecurring(store, USER, "t3", STOP);
    const result = await log(store, "2026-11-15");
    expect(result.ok).toBe(true);
    expect(ends(data).slice(0, 3)).toEqual([["t1", null], ["t2", null], ["t3", null]]);
    expect(data.transactions[3].ends_on).toBe(STOP);
    expect(endsOnOrAfterDate(data)).toBe(true);
    expect(await monthly(store, "2026-11-26")).toBe(15);
    expect(await monthly(store, STOP)).toBe(0);
  });

  it("lets a row logged after the end day resume the series", async () => {
    const { store, data } = seed();
    await stopRecurring(store, USER, "t3", STOP);
    await log(store, "2026-12-01");
    expect(ends(data)).toEqual([["t1", null], ["t2", null], ["t3", STOP], [data.transactions[3].id, null]]);
    expect(await monthly(store, "2026-12-05")).toBe(15);
  });

  it("moves nothing when a row is backfilled before the newest row", async () => {
    const { store, data } = seed();
    await stopRecurring(store, USER, "t3", STOP);
    await log(store, "2026-10-15");
    expect(ends(data)).toEqual([["t1", null], ["t2", null], ["t3", STOP], [data.transactions[3].id, null]]);
    expect(await monthly(store, STOP)).toBe(0);
  });

  it("doesn't carry an end date left on an older row onto a new row", async () => {
    const { store, data } = seed();
    data.transactions[1].ends_on = STOP;
    await log(store, "2026-11-15");
    expect(ends(data)).toEqual([["t1", null], ["t2", STOP], ["t3", null], [data.transactions[3].id, null]]);
    expect(await monthly(store, STOP)).toBe(15);
  });

  it("leaves the stop alone when a one-off is logged", async () => {
    const { store, data } = seed();
    await stopRecurring(store, USER, "t3", STOP);
    await log(store, "2026-11-15", "once");
    expect(ends(data)).toEqual([["t1", null], ["t2", null], ["t3", STOP], [data.transactions[3].id, null]]);
    expect(await monthly(store, STOP)).toBe(0);
  });
});

// Editing a row so it joins a stopped series (#146). Ways that could go wrong:
// - a one-off made repeating, dated between the newest row and the end day,
//   becomes newest with no end date, so the commitment counts again
// - same through a merchant change that leaves the date alone
// - same through a category change that leaves the date alone
// - a row joining after the end day means it kept happening, which resumes
//   the series by design: must NOT carry
// - a row joining before the newest row changes nothing: the stop stays
// - the stopped newest row renamed out of its series must take the stop along
//   (its earlier rows follow it), not leave the old rows counting
// - an older row renamed out of a stopped series must leave the stop where it is
// Failed before the fix (`npx vitest run lib/entities/commitment-end.test.ts`):
// - carries the stop to a one-off made repeating between the newest row and the end day
// - carries the stop to a row renamed into the series without a date change
// - carries the stop to a row moved into the series by category without a date change
describe("keeping a stop when an edit makes a row join a stopped series", () => {
  const STOP = "2026-11-27";
  const ends = (data: MemoryData) => data.transactions.map((t) => [t.id, t.ends_on ?? null]);
  const endsOnOrAfterDate = (data: MemoryData) =>
    data.transactions.every((t) => !t.ends_on || t.ends_on >= t.date);
  const row = (id: string, date: string, over: Record<string, unknown>) => ({
    id, user_id: USER, amount: 15, description: null, merchant: "Netflix", category_id: "cat-fun",
    date, recurrence: "monthly", created_at: `${date}T00:00:00Z`, ...over,
  });

  async function joinsStopped(over: Record<string, unknown>) {
    const { store, data } = seed();
    data.transactions.push(row("x", "2026-11-15", over));
    await stopRecurring(store, USER, "t3", STOP);
    const result = await updateTransaction(store, USER, "x", { ...fields("Netflix"), date: "2026-11-15" });
    expect(result.ok).toBe(true);
    expect(ends(data)).toEqual([["t1", null], ["t2", null], ["t3", null], ["x", STOP]]);
    expect(endsOnOrAfterDate(data)).toBe(true);
    expect(await monthly(store, "2026-11-26")).toBe(15);
    expect(await monthly(store, STOP)).toBe(0);
  }

  it("carries the stop to a one-off made repeating between the newest row and the end day", () =>
    joinsStopped({ recurrence: "once" }));

  it("carries the stop to a row renamed into the series without a date change", () =>
    joinsStopped({ merchant: "Hulu" }));

  it("carries the stop to a row moved into the series by category without a date change", () =>
    joinsStopped({ category_id: "cat-other" }));

  // Guards: these passed before the fix too.
  it("lets a row renamed into the series after the end day resume it", async () => {
    const { store, data } = seed();
    data.transactions.push(row("x", "2026-12-01", { merchant: "Hulu" }));
    await stopRecurring(store, USER, "t3", STOP);
    await updateTransaction(store, USER, "x", { ...fields("Netflix"), date: "2026-12-01" });
    expect(ends(data)).toEqual([["t1", null], ["t2", null], ["t3", STOP], ["x", null]]);
    expect(await monthly(store, "2026-12-05")).toBe(15);
  });

  it("moves nothing when a row renamed into the series is older than the newest row", async () => {
    const { store, data } = seed();
    data.transactions.push(row("x", "2026-10-15", { merchant: "Hulu" }));
    await stopRecurring(store, USER, "t3", STOP);
    await updateTransaction(store, USER, "x", { ...fields("Netflix"), date: "2026-10-15" });
    expect(ends(data)).toEqual([["t1", null], ["t2", null], ["t3", STOP], ["x", null]]);
    expect(await monthly(store, STOP)).toBe(0);
  });

  it("takes the stop along when the stopped newest row is renamed", async () => {
    const { store, data } = seed();
    await stopRecurring(store, USER, "t3", STOP);
    await updateTransaction(store, USER, "t3", { ...fields("Netflix Premium") });
    expect(ends(data)).toEqual([["t1", null], ["t2", null], ["t3", STOP]]);
    expect(await monthly(store, "2026-11-26")).toBe(15);
    expect(await monthly(store, STOP)).toBe(0);
  });

  it("leaves the stop in place when an older row is renamed out of a stopped series", async () => {
    const { store, data } = seed();
    await stopRecurring(store, USER, "t3", STOP);
    await updateTransaction(store, USER, "t2", { ...fields("Hulu"), date: "2026-10-01" });
    expect(ends(data)).toEqual([["t1", null], ["t2", null], ["t3", STOP]]);
    // Netflix stays stopped; Hulu (t2) is its own commitment.
    expect(await monthly(store, STOP)).toBe(15);
    expect(await monthly(store, "2026-11-26")).toBe(30);
  });
});

// An edit that brings an end date into a series as its newest row (#155).
// Ways that could go wrong:
// - an end date left on an older row (a stop since resumed by a later row)
//   comes along when that row is renamed alone into another series and
//   becomes its newest, so it stops a series nobody stopped
// - same through a category change, with no series there yet
// - same when the older row is re-dated past the newest row of its own series
// - a stopped newest row renamed into another stopped series as its newest
//   takes that series' later end date, so it counts on past its own stop:
//   when two stops meet the earlier end wins
// - the other way round the later own end must give way to the earlier stop
// - a stopped row renamed into a series that isn't stopped keeps its own end
// The in-memory retag may also move dates and amounts of the earlier rows it
// retags, so these only rename rows that have no earlier rows to retag.
// Failed before the fix (`npx vitest run lib/entities/commitment-end.test.ts`):
// - drops an end date left on an older row renamed alone into another series
// - drops an end date left on an older row moved alone by category
// - drops an end date left on an older row re-dated to be the newest
// - keeps the earlier end when a stopped row is renamed into a series stopped later
// Guards: the last two tests passed before the fix too.
describe("keeping a stop when an edit brings an end date into a series", () => {
  const STOP = "2026-11-27";
  const ends = (data: MemoryData) => data.transactions.map((t) => [t.id, t.ends_on ?? null]);
  const row = (id: string, date: string, over: Record<string, unknown>) => ({
    id, user_id: USER, amount: 15, description: null, merchant: "Netflix", category_id: "cat-fun",
    date, recurrence: "monthly", created_at: `${date}T00:00:00Z`, ...over,
  });

  it("drops an end date left on an older row renamed alone into another series", async () => {
    const { store, data } = seed();
    data.transactions[1].ends_on = STOP;
    data.transactions.push(row("h", "2026-09-15", { merchant: "Hulu" }));
    await updateTransaction(store, USER, "t2", { ...fields("Hulu"), date: "2026-10-01" });
    expect(ends(data)).toEqual([["t1", null], ["t2", null], ["t3", null], ["h", null]]);
    // Netflix (t3) and Hulu (t2) both still count.
    expect(await monthly(store, STOP)).toBe(30);
  });

  it("drops an end date left on an older row moved alone by category", async () => {
    const { store, data } = seed();
    data.transactions[1].ends_on = STOP;
    await updateTransaction(store, USER, "t2", { ...fields("Netflix"), category_id: "cat-other", date: "2026-10-01" });
    expect(ends(data)).toEqual([["t1", null], ["t2", null], ["t3", null]]);
    expect(await monthly(store, STOP)).toBe(30);
  });

  it("drops an end date left on an older row re-dated to be the newest", async () => {
    const { store, data } = seed();
    data.transactions[1].ends_on = STOP;
    await updateTransaction(store, USER, "t2", { ...fields("Netflix"), date: "2026-11-15" });
    expect(ends(data)).toEqual([["t1", null], ["t2", null], ["t3", null]]);
    expect(await monthly(store, STOP)).toBe(15);
  });

  it("keeps the earlier end when a stopped row is renamed into a series stopped later", async () => {
    const { store, data } = seed();
    data.transactions.push(row("h", "2026-11-15", { merchant: "Hulu", ends_on: "2026-11-20" }));
    await stopRecurring(store, USER, "t3", STOP);
    await updateTransaction(store, USER, "h", { ...fields("Netflix"), date: "2026-11-15" });
    expect(ends(data)).toEqual([["t1", null], ["t2", null], ["t3", null], ["h", "2026-11-20"]]);
    expect(await monthly(store, "2026-11-19")).toBe(15);
    expect(await monthly(store, "2026-11-20")).toBe(0);
  });

  // Guards: these passed before the fix too.
  it("takes the series' earlier stop when a row stopped later is renamed into it", async () => {
    const { store, data } = seed();
    data.transactions.push(row("h", "2026-11-15", { merchant: "Hulu", ends_on: "2026-12-05" }));
    await stopRecurring(store, USER, "t3", STOP);
    await updateTransaction(store, USER, "h", { ...fields("Netflix"), date: "2026-11-15" });
    expect(ends(data)).toEqual([["t1", null], ["t2", null], ["t3", null], ["h", STOP]]);
    expect(await monthly(store, STOP)).toBe(0);
  });

  it("keeps its own end when a stopped row is renamed into a series that isn't stopped", async () => {
    const { store, data } = seed();
    data.transactions.push(row("h", "2026-11-15", { merchant: "Hulu", ends_on: "2026-11-20" }));
    await updateTransaction(store, USER, "h", { ...fields("Netflix"), date: "2026-11-15" });
    expect(ends(data)).toEqual([["t1", null], ["t2", null], ["t3", null], ["h", "2026-11-20"]]);
    expect(await monthly(store, "2026-11-19")).toBe(15);
    expect(await monthly(store, "2026-11-20")).toBe(0);
  });
});

// Failure modes of editing a stopped row's own date (transactions_ends_on_check):
// - moved past its stop day: the row is dated after the end, so it resumes the series
// - moved but still on or before the stop day: keeps the stop
describe("editing the date of a stopped row", () => {
  const STOP = "2026-11-10";
  const edit = (date: string) => ({ ...fields("Netflix"), date });

  it("resumes the series when the date moves past the stop day", async () => {
    const { store, data } = seed();
    await stopRecurring(store, USER, "t3", STOP);
    const result = await updateTransaction(store, USER, "t3", edit("2026-11-20"));
    expect(result.ok).toBe(true);
    expect(data.transactions.find((t) => t.id === "t3")).toMatchObject({ date: "2026-11-20", ends_on: null });
    expect(await monthly(store, "2026-11-27")).toBe(15);
  });

  it("carries the other series' stop when the resumed row joins it", async () => {
    const { store, data } = seed();
    data.transactions.push({
      ...data.transactions[0],
      id: "h1",
      merchant: "Hulu",
      date: "2026-10-05",
      ends_on: "2026-12-01",
    });
    await stopRecurring(store, USER, "t3", STOP);
    const result = await updateTransaction(store, USER, "t3", { ...fields("Hulu"), date: "2026-11-20" });
    expect(result.ok).toBe(true);
    expect(data.transactions.find((t) => t.id === "t3")).toMatchObject({ ends_on: "2026-12-01" });
    expect(data.transactions.find((t) => t.id === "h1")).toMatchObject({ ends_on: null });
  });

  it("keeps the stop when the date stays on or before it", async () => {
    const { store, data } = seed();
    await stopRecurring(store, USER, "t3", STOP);
    const result = await updateTransaction(store, USER, "t3", edit("2026-11-10"));
    expect(result.ok).toBe(true);
    expect(data.transactions.find((t) => t.id === "t3")).toMatchObject({ date: "2026-11-10", ends_on: STOP });
  });
});

// A series is keyed on recurrence, category and merchant, so with no merchant
// two different repeating expenses in one category merge and one stops
// counting (#230). A new or edited unnamed row at a different amount than its
// series is refused instead. Ways that could go wrong:
// - a second unnamed expense at another amount still joins silently
// - a null, empty or whitespace-only merchant slips past as named
// - the same bill logged again (same amount, any note) is refused
// - the same bill logged at its current price after a past price rise is
//   refused because an older row has the old price
// - a named, other-category, other-recurrence or one-off row is refused
// - a stopped series lets a different expense join and take its stop
// - an edit that makes a row join (one-off made repeating, merchant cleared,
//   category changed) slips past, or saves before refusing
// - editing the price of a row already in the series, or an unrelated field
//   of an already-merged series, starts failing
// - an import is blocked (it writes through addMissing, not createTransaction)
describe("a repeating expense with no merchant", () => {
  const STOP = "2026-11-27";
  function seedUnnamed(): { store: Store; data: MemoryData } {
    const seeded = seed();
    for (const t of seeded.data.transactions) t.merchant = null;
    return seeded;
  }
  const unnamed = (over: Record<string, unknown> = {}) => ({ ...fields(null), date: "2026-11-10", ...over });
  const refused = { ok: false, error: UNNAMED_SERIES_MESSAGE };

  it("refuses one at another amount than the unnamed series it would join", async () => {
    const { store, data } = seedUnnamed();
    expect(await createTransaction(store, USER, unnamed({ amount: 10 }))).toEqual(refused);
    expect(data.transactions).toHaveLength(3);
  });

  it("treats an empty or blank merchant as no merchant", async () => {
    const { store, data } = seedUnnamed();
    data.transactions[2].merchant = "  ";
    expect(await createTransaction(store, USER, unnamed({ amount: 10, merchant: "" }))).toEqual(refused);
    expect(await createTransaction(store, USER, unnamed({ amount: 10, merchant: "   " }))).toEqual(refused);
  });

  it("refuses joining a stopped series too", async () => {
    const { store } = seedUnnamed();
    await stopRecurring(store, USER, "t3", STOP);
    expect(await createTransaction(store, USER, unnamed({ amount: 10 }))).toEqual(refused);
  });

  it("lets the same bill be logged again, whatever the note", async () => {
    const { store } = seedUnnamed();
    const result = await createTransaction(store, USER, unnamed({ description: "December", date: "2026-12-01" }));
    expect(result.ok).toBe(true);
    expect(await monthly(store, "2026-12-02")).toBe(15);
  });

  it("lets the current price be logged after a past price rise", async () => {
    const { store, data } = seedUnnamed();
    data.transactions[2].amount = 20;
    expect((await createTransaction(store, USER, unnamed({ amount: 20, date: "2026-12-01" }))).ok).toBe(true);
  });

  it("lets a named, other-category, other-recurrence or one-off row through", async () => {
    const { store } = seedUnnamed();
    for (const over of [
      { merchant: "Spotify" },
      { category_id: "cat-other" },
      { recurrence: "weekly" },
      { recurrence: "once" },
    ]) {
      expect((await createTransaction(store, USER, unnamed({ amount: 10, ...over }))).ok).toBe(true);
    }
  });

  it("refuses an edit that makes a row join at another amount, and saves nothing", async () => {
    for (const over of [{ recurrence: "once" }, { merchant: "Spotify" }, { category_id: "cat-other" }]) {
      const { store, data } = seedUnnamed();
      data.transactions.push({ ...data.transactions[0], id: "x", amount: 10, date: "2026-11-10", ...over });
      const before = structuredClone(data.transactions);
      expect(await updateTransaction(store, USER, "x", unnamed({ amount: 10 }))).toEqual(refused);
      expect(data.transactions).toEqual(before);
    }
  });

  // Backdating logs history: only a row that would become the newest is a price.
  it("lets an older row join at another amount, logged or edited in", async () => {
    const { store, data } = seedUnnamed();
    data.transactions[2].amount = 20;
    expect((await createTransaction(store, USER, unnamed({ date: "2026-08-01" }))).ok).toBe(true);
    data.transactions.push({ ...data.transactions[0], id: "x", amount: 10, date: "2026-07-01", recurrence: "once" });
    expect((await updateTransaction(store, USER, "x", unnamed({ amount: 10, date: "2026-07-01" }))).ok).toBe(true);
  });

  it("lets today's price in under a future-dated row at a new one", async () => {
    const { store, data } = seedUnnamed();
    data.transactions.push({ ...data.transactions[0], id: "t4", amount: 20, date: "2027-01-01" });
    expect((await createTransaction(store, USER, unnamed({ date: "2026-11-20" }))).ok).toBe(true);
  });

  it("refuses a row on the newest row's day at another amount", async () => {
    const { store } = seedUnnamed();
    expect(await createTransaction(store, USER, unnamed({ amount: 10, date: "2026-11-01" }))).toEqual(refused);
  });

  it("lets a row already in the series change its price", async () => {
    const { store, data } = seedUnnamed();
    expect((await updateTransaction(store, USER, "t3", unnamed({ amount: 20, date: "2026-11-01" }))).ok).toBe(true);
    expect(data.transactions.map((t) => t.amount)).toEqual([15, 15, 20]);
    const only = seedUnnamed();
    only.data.transactions.splice(0, 2);
    expect((await updateTransaction(only.store, USER, "t3", unnamed({ amount: 20, date: "2026-11-01" }))).ok).toBe(true);
  });

  it("lets an unrelated field of an already-merged series be edited", async () => {
    const { store, data } = seedUnnamed();
    data.transactions[1].amount = 10;
    const result = await updateTransaction(store, USER, "t3", unnamed({ description: "note", date: "2026-11-01" }));
    expect(result.ok).toBe(true);
  });
});

// Two gaps in the carry paths (#290). Ways each could go wrong:
// - an unnamed repeating expense is added unchecked when the series read fails
// - a named repeat or one-off is blocked by that same read failure
// - a carry that matched no row (ok but false) is dropped without a trace on
//   create, edit or delete
// - logging it changes what the user is told
function withTransactions(store: Store, over: Partial<Store["transactions"]>): Store {
  return { ...store, transactions: { ...store.transactions, ...over } };
}

describe("a series read that fails when adding a repeating expense", () => {
  const readFails = { ok: false, error: { kind: "failed", cause: new Error("read") } } as const;
  const add = (merchant: string | null, recurrence = "monthly") =>
    ({ ...fields(merchant), date: "2026-12-01", recurrence });

  it("refuses an unnamed one, since it can't be checked against the series", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { store, data } = seed();
    const broken = withTransactions(store, { listSeries: async () => readFails });
    expect(await createTransaction(broken, USER, add(null))).toEqual({ ok: false, error: GENERIC_ERROR });
    expect(data.transactions).toHaveLength(3);
    spy.mockRestore();
  });

  it("still adds a named one or a one-off", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { store, data } = seed();
    const broken = withTransactions(store, { listSeries: async () => readFails });
    // Added; a failed read can't say whether a stop needs carrying, and an error
    // here would invite a second click that adds the row twice (#299).
    expect((await createTransaction(broken, USER, add("Netflix"))).ok).toBe(true);
    expect((await createTransaction(broken, USER, add(null, "once"))).ok).toBe(true);
    expect(data.transactions).toHaveLength(5);
    spy.mockRestore();
  });
});

describe("a carry that matches no row", () => {
  async function stopped() {
    const { store } = seed();
    await stopRecurring(store, USER, "t3", "2026-11-27");
    return withTransactions(store, { setEndsOn: async () => ({ ok: true, value: false }) });
  }
  const logged = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.some(([m]) => String(m).includes("landed on no row"));

  it("is logged when a new row joins a stopped series", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await createTransaction(await stopped(), USER, { ...fields("Netflix"), date: "2026-11-15" });
    expect(result.ok).toBe(true);
    expect(logged(spy)).toBe(true);
    spy.mockRestore();
  });

  it("is logged when an edit makes a stopped row a one-off", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await updateTransaction(await stopped(), USER, "t3", { ...fields("Netflix"), recurrence: "once" });
    expect(result.ok).toBe(true);
    expect(logged(spy)).toBe(true);
    spy.mockRestore();
  });

  it("is logged when a stopped row is deleted", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await deleteTransaction(await stopped(), USER, "t3");
    expect(result.ok).toBe(true);
    expect(logged(spy)).toBe(true);
    spy.mockRestore();
  });
});

// A series step that fails after the row saved (#299). Ways each could go wrong:
// - the row saves, the retag or the stop's carry fails, and the user is told
//   it all worked
// - a failed step stops the steps after it, so the stop is left on a row that
//   no longer stands for the series
// - the message invites a resubmit, which adds a second row on create
// - on delete, the stop moves to the older row, the remove fails, and the stop
//   stays moved; or the remove goes ahead after the carry failed and the stop
//   is lost with the row
// - a failed read of the row still lets the delete go ahead unchecked
describe("a series step that fails", () => {
  const fails = { ok: false, error: { kind: "failed", cause: new Error("write") } } as const;
  const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});
  async function stoppedSeed() {
    const seeded = seed();
    await stopRecurring(seeded.store, USER, "t3", "2026-11-27");
    return seeded;
  }
  const endsOn = (data: MemoryData) => data.transactions.map((t) => t.ends_on ?? null);

  it("says a new row saved when its stop couldn't be carried onto it", async () => {
    const spy = quiet();
    const { store, data } = await stoppedSeed();
    const broken = withTransactions(store, { setEndsOn: async () => fails });
    const result = await createTransaction(broken, USER, { ...fields("Netflix"), date: "2026-11-15" });
    expect(result).toMatchObject({ ok: false, error: SERIES_NOT_UPDATED_MESSAGE, refresh: expect.arrayContaining([{ path: "/dashboard" }, { path: "/transactions" }]) });
    expect(data.transactions).toHaveLength(4);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("says an edit saved when the older rows couldn't follow it", async () => {
    const spy = quiet();
    const { store, data } = seed();
    const broken = withTransactions(store, { retag: async () => fails });
    const result = await updateTransaction(broken, USER, "t3", fields("Disney"));
    expect(result).toMatchObject({ ok: false, error: SERIES_NOT_UPDATED_MESSAGE, refresh: expect.arrayContaining([{ path: "/dashboard" }, { path: "/transactions" }]) });
    expect(data.transactions.map((t) => t.merchant)).toEqual(["Netflix", "Netflix", "Disney"]);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("still places the stop when the older rows couldn't follow", async () => {
    const spy = quiet();
    const { store, data } = seed();
    data.transactions.push({ ...data.transactions[0], id: "d1", merchant: "Disney", date: "2026-10-15", ends_on: "2026-11-27" });
    const broken = withTransactions(store, { retag: async () => fails });
    const result = await updateTransaction(broken, USER, "t3", fields("Disney"));
    expect(result).toMatchObject({ ok: false, error: SERIES_NOT_UPDATED_MESSAGE, refresh: expect.arrayContaining([{ path: "/dashboard" }, { path: "/transactions" }]) });
    // t3 joins the stopped Disney series as its newest row, so the stop moves onto it.
    expect(endsOn(data)).toEqual([null, null, "2026-11-27", null]);
    spy.mockRestore();
  });

  it("says an edit saved when its stop couldn't be carried", async () => {
    const spy = quiet();
    const { store, data } = await stoppedSeed();
    const broken = withTransactions(store, { setEndsOn: async () => fails });
    const result = await updateTransaction(broken, USER, "t3", { ...fields("Netflix"), recurrence: "once" });
    expect(result).toMatchObject({ ok: false, error: SERIES_NOT_UPDATED_MESSAGE, refresh: expect.arrayContaining([{ path: "/dashboard" }, { path: "/transactions" }]) });
    expect(data.transactions[2].recurrence).toBe("once");
    spy.mockRestore();
  });

  it("says an edit saved when the series couldn't be read after it", async () => {
    const spy = quiet();
    const { store } = seed();
    const broken = withTransactions(store, { listSeries: async () => fails });
    const result = await updateTransaction(broken, USER, "t3", fields("Disney"));
    expect(result).toMatchObject({ ok: false, error: SERIES_NOT_UPDATED_MESSAGE, refresh: expect.arrayContaining([{ path: "/dashboard" }, { path: "/transactions" }]) });
    spy.mockRestore();
  });

  it("puts the stop back when the delete fails after carrying it", async () => {
    const spy = quiet();
    const { store, data } = await stoppedSeed();
    const broken = withTransactions(store, { remove: async () => fails });
    const result = await deleteTransaction(broken, USER, "t3");
    expect(result).toEqual({ ok: false, error: GENERIC_ERROR });
    expect(data.transactions).toHaveLength(3);
    expect(endsOn(data)).toEqual([null, null, "2026-11-27"]);
    spy.mockRestore();
  });

  it("doesn't delete when the stop couldn't be carried, or the row couldn't be read", async () => {
    const spy = quiet();
    for (const over of [{ setEndsOn: async () => fails }, { get: async () => fails }]) {
      const { store, data } = await stoppedSeed();
      const result = await deleteTransaction(withTransactions(store, over), USER, "t3");
      expect(result).toEqual({ ok: false, error: GENERIC_ERROR });
      expect(data.transactions).toHaveLength(3);
      expect(endsOn(data)).toEqual([null, null, "2026-11-27"]);
    }
    spy.mockRestore();
  });

  it("deletes a stopped row and carries its stop when every step works", async () => {
    const { store, data } = await stoppedSeed();
    expect((await deleteTransaction(store, USER, "t3")).ok).toBe(true);
    expect(endsOn(data)).toEqual([null, "2026-11-27"]);
  });
});

describe("a series read that fails when editing into a repeating series", () => {
  const readFails = { ok: false, error: { kind: "failed", cause: new Error("read") } } as const;
  const edit = (merchant: string | null, over: Record<string, unknown> = {}) =>
    ({ ...fields(merchant), date: "2026-12-01", recurrence: "monthly", ...over });

  it("refuses an edit into an unnamed series and saves nothing", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { store, data } = seed();
    data.transactions.push({ ...data.transactions[0], id: "x", recurrence: "once", merchant: "Spotify" });
    const before = structuredClone(data.transactions);
    const broken = withTransactions(store, { listSeries: async () => readFails });
    expect(await updateTransaction(broken, USER, "x", edit(null))).toEqual({ ok: false, error: GENERIC_ERROR });
    expect(data.transactions).toEqual(before);
    spy.mockRestore();
  });

  it("still saves a named edit or a one-off", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { store, data } = seed();
    data.transactions.push({ ...data.transactions[0], id: "x", recurrence: "once", merchant: "Spotify" });
    const broken = withTransactions(store, { listSeries: async () => readFails });
    // The carry after the save reads the series too, so a named edit into one reports that; the row still saves.
    await updateTransaction(broken, USER, "x", edit("Netflix"));
    expect(data.transactions.find((t) => t.id === "x")?.merchant).toBe("Netflix");
    data.transactions.push({ ...data.transactions[0], id: "y", recurrence: "once", merchant: "Spotify" });
    expect((await updateTransaction(broken, USER, "y", edit(null, { recurrence: "once" }))).ok).toBe(true);
    spy.mockRestore();
  });
});

// A stopped series head edited to a new key while the retag fails (#317). The
// older rows stay under the old key, so the stop must still cover them. Ways
// it could go wrong:
// - the stop moves with the edited row and the older rows, now a series of
//   their own, have none, so they count in the runway again
// - the stop lands on the oldest or first-listed older row, not the newest
// - the stop is copied when the retag landed, or when the series had no stop
// - a head edited past its stop day (which resumes it) leaves the older rows
//   unstopped, so they count beside it: two Netflix-sized charges, not one
// - the edited row loses its own stop, so it counts on its own
// - the copy fails and the user is told it all worked
// - the older head dated after the stop day takes a stop that would be a no-op
describe("a stopped series head whose retag fails", () => {
  const fails = { ok: false, error: { kind: "failed", cause: new Error("write") } } as const;
  const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});
  const endsOn = (data: MemoryData) => data.transactions.map((t) => t.ends_on ?? null);
  async function stoppedSeed() {
    const seeded = seed();
    await stopRecurring(seeded.store, USER, "t3", "2026-11-27");
    return seeded;
  }

  it("keeps the older rows out of the runway by stopping their newest row too", async () => {
    const spy = quiet();
    const { store, data } = await stoppedSeed();
    const broken = withTransactions(store, { retag: async () => fails });
    const result = await updateTransaction(broken, USER, "t3", fields("Disney"));
    expect(result).toMatchObject({ ok: false, error: SERIES_NOT_UPDATED_MESSAGE });
    expect(data.transactions.map((t) => t.merchant)).toEqual(["Netflix", "Netflix", "Disney"]);
    expect(endsOn(data)).toEqual([null, "2026-11-27", "2026-11-27"]);
    expect(await monthly(store, "2026-11-27")).toBe(0);
    spy.mockRestore();
  });

  it("changes nothing extra when the retag lands", async () => {
    const { store, data } = await stoppedSeed();
    expect((await updateTransaction(store, USER, "t3", fields("Disney"))).ok).toBe(true);
    expect(endsOn(data)).toEqual([null, null, "2026-11-27"]);
  });

  it("writes no stop for a series that wasn't stopped", async () => {
    const spy = quiet();
    const { store, data } = seed();
    const broken = withTransactions(store, { retag: async () => fails });
    await updateTransaction(broken, USER, "t3", fields("Disney"));
    expect(endsOn(data)).toEqual([null, null, null]);
    spy.mockRestore();
  });

  it("stops the older rows when the edit resumes the series, so only one charge counts", async () => {
    const spy = quiet();
    const { store, data } = await stoppedSeed();
    const broken = withTransactions(store, { retag: async () => fails });
    await updateTransaction(broken, USER, "t3", { ...fields("Disney"), date: "2026-12-01" });
    expect(endsOn(data)).toEqual([null, "2026-11-27", null]);
    expect(await monthly(store, "2026-12-01")).toBe(15);
    spy.mockRestore();
  });

  it("writes no stop on an older head dated after the stop day", () => {
    const rows = seed().data.transactions.map((t) => ({ ...t, ends_on: t.ends_on ?? null, category: null }));
    const before = { ...rows[2], ends_on: "2026-09-20" };
    const writes = seriesWrites(rows, {
      kind: "edit",
      before,
      after: { ...fields("Disney"), date: "2026-09-10", recurrence: "monthly" },
      retagged: [],
      stop: before.ends_on,
    });
    expect(writes.filter((w) => w.id === "t2")).toEqual([]);
  });

  it("says so when the stop can't be placed on the older rows", async () => {
    const spy = quiet();
    const { store } = await stoppedSeed();
    const broken = withTransactions(store, { retag: async () => fails, setEndsOn: async () => fails });
    const result = await updateTransaction(broken, USER, "t3", fields("Disney"));
    expect(result).toMatchObject({ ok: false, error: SERIES_NOT_UPDATED_MESSAGE });
    spy.mockRestore();
  });
});
