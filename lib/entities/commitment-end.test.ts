import { describe, it, expect } from "vitest";
import { createMemoryStore, type MemoryData } from "@/lib/store/memory-store";
import { recurringMonthlyTotal } from "@/lib/utils/recurrence";
import { createTransaction, deleteTransaction, resumeRecurring, stopRecurring, updateTransaction } from "./transaction";
import type { Store } from "./write";
import { presetCategory, USER } from "@/lib/test-support";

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

// With no merchant, the description names the series (#230). Ways that could
// go wrong:
// - two different unnamed expenses in one category count as one
// - editing the newest unnamed row's description leaves its older rows behind
//   as a second series that counts again, or drops the stop
// - editing an older unnamed row's description drags the series with it
// - clearing a merchant leaves the older rows apart from the newest
// - a row renamed into a stopped unnamed series by description loses the stop
// - a named row's note change rewrites its older rows' notes
// - rows saved before this, one stopped merged series of several notes, lose
//   or duplicate the stop
describe("an unnamed series keyed on its description", () => {
  const STOP = "2026-11-27";
  const unnamed = (description: string) => ({ ...fields(null), description });
  function seedUnnamed(): { store: Store; data: MemoryData } {
    const seeded = seed();
    for (const t of seeded.data.transactions) Object.assign(t, { merchant: null, description: "Streaming" });
    return seeded;
  }
  const notes = (data: MemoryData) => data.transactions.map((t) => [t.id, t.merchant, t.description]);

  it("counts two different unnamed expenses in one category as two", async () => {
    const { store, data } = seedUnnamed();
    data.transactions.push({ ...data.transactions[0], id: "m1", amount: 10, description: "Music", date: "2026-11-02" });
    expect(await monthly(store, STOP)).toBe(25);
  });

  it("carries a description change on the newest row back, with its stop", async () => {
    const { store, data } = seedUnnamed();
    await stopRecurring(store, USER, "t3", STOP);
    const result = await updateTransaction(store, USER, "t3", unnamed("Video"));
    expect(result.ok).toBe(true);
    expect(data.transactions.map((t) => t.description)).toEqual(["Video", "Video", "Video"]);
    expect(data.transactions.map((t) => [t.id, t.ends_on ?? null])).toEqual([
      ["t1", null], ["t2", null], ["t3", STOP],
    ]);
    expect(await monthly(store, "2026-11-26")).toBe(15);
    expect(await monthly(store, STOP)).toBe(0);
  });

  it("moves only that row when an older row's description is edited", async () => {
    const { store } = seedUnnamed();
    await updateTransaction(store, USER, "t1", { ...unnamed("Music"), date: "2026-09-01" });
    expect(await monthly(store, STOP)).toBe(30);
  });

  it("brings the older rows along when the newest row's merchant is cleared", async () => {
    const { store, data } = seed();
    await updateTransaction(store, USER, "t3", unnamed("Streaming"));
    expect(notes(data)).toEqual([
      ["t1", null, "Streaming"], ["t2", null, "Streaming"], ["t3", null, "Streaming"],
    ]);
    expect(await monthly(store, STOP)).toBe(15);
  });

  it("carries the stop to a row renamed into the series by its description", async () => {
    const { store, data } = seedUnnamed();
    data.transactions.push({ ...data.transactions[0], id: "x", description: "Music", date: "2026-11-15" });
    await stopRecurring(store, USER, "t3", STOP);
    const result = await updateTransaction(store, USER, "x", { ...unnamed("Streaming"), date: "2026-11-15" });
    expect(result.ok).toBe(true);
    expect(data.transactions.map((t) => [t.id, t.ends_on ?? null])).toEqual([
      ["t1", null], ["t2", null], ["t3", null], ["x", STOP],
    ]);
    expect(await monthly(store, STOP)).toBe(0);
  });

  // Guard: a named series' notes were never part of it.
  it("leaves older rows' notes alone when a named row's note changes", async () => {
    const { store, data } = seed();
    data.transactions[0].description = "Sept";
    await updateTransaction(store, USER, "t3", { ...fields("Netflix"), description: "Nov" });
    expect(data.transactions.map((t) => t.description)).toEqual(["Sept", null, "Nov"]);
  });

  // Rows saved before this: a stopped series logged with two notes splits, the
  // stop stays on its row, and the other note counts again.
  it("splits a stopped series saved with two notes and keeps the one stop", async () => {
    const { store, data } = seedUnnamed();
    data.transactions[1].description = "Music";
    await stopRecurring(store, USER, "t3", STOP);
    expect(data.transactions.map((t) => [t.id, t.ends_on ?? null])).toEqual([
      ["t1", null], ["t2", null], ["t3", STOP],
    ]);
    expect(await monthly(store, STOP)).toBe(15);
  });
});
