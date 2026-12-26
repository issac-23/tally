/**
 * Export -> import, end to end, against the in-memory store (the same store
 * the dev fixtures and the demo run on; the repo has no browser E2E and the
 * tests don't reach Supabase).
 *
 * Ways it can fail, written down before the code:
 *  - the file carries a UTF-8 BOM (Excel), or CRLF line ends;
 *  - the export has no BOM, so Excel on Windows garbles non-ASCII merchants
 *    (#306), or has one the import then keeps as part of the first header, or
 *    the BOM changes how a leading =, ' or - note round-trips;
 *  - a description holds commas, quotes or line breaks, so cells are quoted;
 *  - the export's formula guard (a leading ') is left on, so "=SUM(A1)" or
 *    "-note" comes back as "'=SUM(A1)", or a note that really starts with '
 *    loses it;
 *  - two genuinely identical rows in one export collapse into one;
 *  - importing the same file twice adds the rows twice;
 *  - an oversized file, too many rows, a header that isn't the export's, or
 *    a quote that never closes gets half-imported instead of refused whole;
 *  - a row naming a category the user doesn't have creates one, or is
 *    imported uncategorised;
 *  - a bad date, a bad or too-large amount, a future date or the wrong number
 *    of cells slips through, or takes the good rows down with it;
 *  - the database fails part way and the user can't tell how far it got, or
 *    running the file again duplicates what already went in;
 *  - the import pushes the user past the row cap;
 *  - the demo's read-only store reports success, or fails the preview.
 *
 * Imports racing each other (#301), written down before the change:
 *  - a second import of the same file, run after the first, adds rows again;
 *  - another request's copy of the file lands between this import's plan and
 *    its insert and every row goes in twice;
 *  - the check mistakes this import's own earlier chunks for another
 *    request's, so identical rows that the file really repeats (two coffees)
 *    are dropped when they straddle a chunk boundary;
 *  - rows are skipped at the write but the summary still says they were added,
 *    or leaves them out of both added and duplicates.
 *
 * The round trip also leaves its file and a report in e2e-artifacts/, so the
 * exact CSV this test proves round-trips can be opened and looked at.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createMemoryStore, type CategoryRow, type MemoryData } from "@/lib/store/memory-store";
import type { Store, TransactionRecord } from "@/lib/store/types";
import { transactionsToCsv } from "@/lib/utils/csv";
import { MAX_IMPORT_BYTES, MAX_IMPORT_ROWS } from "@/lib/utils/csv-import";
import { MAX_AMOUNT_MESSAGE, MAX_TRANSACTIONS } from "@/lib/utils/limits";
import { createReadOnlyDemoStore } from "@/lib/demo/read-only-store";
import { GENERIC_ERROR } from "@/lib/utils/errors";
import { CATEGORY_UNAVAILABLE_MESSAGE } from "./category-access";
import { createTransaction } from "./transaction";
import { IMPORT_CHUNK_SIZE, importTransactions, previewTransactionImport } from "./transaction-import";
import { DEMO_READ_ONLY } from "./write";

const mocks = vi.hoisted(() => ({ revalidatePath: vi.fn(), getSignedIn: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
// Only the action tests at the bottom read these: a demo visitor, unless
// getSignedIn is given a user.
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "tally_demo" ? { name, value: "1" } : undefined),
    getAll: () => [
      { name: "tally_demo", value: "1" },
      { name: "sb-x-auth-token", value: "x" },
    ],
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  fixturesEnabled: () => false,
  getSignedIn: mocks.getSignedIn,
}));

import { importAction, previewImportAction } from "@/app/(dashboard)/transactions/import/actions";

const USER = "00000000-0000-4000-8000-000000000001";
const HEADER = "date,amount,category,merchant,description,recurrence";
const ARTIFACTS = path.join(process.cwd(), "e2e-artifacts");

function category(id: string, name: string, user_id: string | null = null): CategoryRow {
  return {
    id,
    name,
    user_id,
    is_preset: user_id === null,
    color: "#111111",
    icon: "tag",
    created_at: "2024-01-01T00:00:00.000Z",
  };
}

// The target gives the custom category a different id, so a match has to be
// by name and not by an id the file never carried.
const SOURCE_CATEGORIES = [category("food", "Food"), category("home", "Housing"), category("pets-a", "Pets", USER)];
const TARGET_CATEGORIES = [category("food", "Food"), category("home", "Housing"), category("pets-b", "Pets", USER)];

let seq = 0;
function row(fields: {
  date: string;
  amount: number;
  category_id: string | null;
  merchant?: string | null;
  description?: string | null;
  recurrence?: string;
  ends_on?: string | null;
}) {
  seq++;
  return {
    id: `t-${seq}`,
    user_id: USER,
    merchant: null,
    description: null,
    recurrence: "once",
    created_at: `2024-01-01T00:00:${String(seq % 60).padStart(2, "0")}.000Z`,
    ...fields,
  };
}

function store(categories: CategoryRow[], transactions: MemoryData["transactions"] = []): Store {
  return createMemoryStore({
    viewerId: USER,
    data: { profile: null, categories: structuredClone(categories), transactions, incomeSources: [] },
  });
}

async function all(s: Store): Promise<TransactionRecord[]> {
  const rows = await s.transactions.listAll();
  if (!rows.ok) throw new Error("read failed");
  return rows.value;
}

/** What a user sees of a row, without ids, in a fixed order. */
function shape(rows: TransactionRecord[]) {
  return rows
    .map((t) => ({
      date: t.date,
      amount: t.amount,
      category: t.category?.name ?? null,
      merchant: t.merchant,
      description: t.description,
      recurrence: t.recurrence,
    }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

function csv(...lines: string[]) {
  return [HEADER, ...lines].join("\n");
}

/** Two copies of one row and a second row: the file the race tests import. */
const RACE_FILE = csv(
  "2024-03-07,3.50,Food,Blue Bottle,Coffee,once",
  "2024-03-07,3.50,Food,Blue Bottle,Coffee,once",
  "2024-03-08,9.00,Food,Gym,,once"
);
/** What "another request" imports mid-race: the file minus its repeated row. */
const OTHER_REQUEST_FILE = () =>
  csv("2024-03-07,3.50,Food,Blue Bottle,Coffee,once", "2024-03-08,9.00,Food,Gym,,once");
/** Identical rows spanning more than one chunk. */
const BIG_FILE = () =>
  csv(...Array.from({ length: IMPORT_CHUNK_SIZE + 100 }, () => "2024-03-07,3.50,Food,Blue Bottle,Coffee,once"));

beforeEach(() => {
  mocks.revalidatePath.mockClear();
  mocks.getSignedIn.mockReset().mockResolvedValue(null);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("export then import", () => {
  const seeded = () => [
    row({ date: "2024-03-01", amount: 12.5, category_id: "food", merchant: "Sweetgreen", description: "Lunch" }),
    row({ date: "2024-03-02", amount: 1800, category_id: "home", merchant: "Landlord", description: "Rent", recurrence: "monthly" }),
    row({ date: "2024-03-03", amount: 4.2, category_id: "food", merchant: "Cafe, Corner", description: 'Said "hi", then\nleft' }),
    row({ date: "2024-03-04", amount: 9.99, category_id: "food", merchant: "+44 Shop", description: "=SUM(A1)" }),
    row({ date: "2024-03-05", amount: 30, category_id: "pets-a", merchant: "@vet", description: "-note" }),
    row({ date: "2024-03-06", amount: 2, category_id: "food", description: "'quoted on purpose" }),
    row({ date: "2024-03-06", amount: 3, category_id: "food", description: "'-5 off, really" }),
    // Two coffees on the same day: both real.
    row({ date: "2024-03-07", amount: 3.5, category_id: "food", merchant: "Blue Bottle", description: "Coffee" }),
    row({ date: "2024-03-07", amount: 3.5, category_id: "food", merchant: "Blue Bottle", description: "Coffee" }),
    row({ date: "2024-03-08", amount: 15, category_id: "pets-a", recurrence: "weekly" }),
    // Non-ASCII, the text Excel garbled without a BOM (#306).
    row({ date: "2024-03-09", amount: 6.5, category_id: "food", merchant: "Café Müller 東京", description: "=crème brûlée" }),
  ];

  it("brings back every row field for field, and a second import adds nothing", async () => {
    const source = store(SOURCE_CATEGORIES, seeded());
    const original = await all(source);
    const exported = transactionsToCsv(original);
    // The export carries the BOM Excel needs (#306).
    expect(exported.charCodeAt(0)).toBe(0xfeff);
    expect(exported.charCodeAt(1)).not.toBe(0xfeff);
    // Every LF, the one inside the quoted note too, as Windows tools save it.
    const file = exported.replaceAll("\n", "\r\n");
    expect(file).toContain("\r\n");

    const target = store(TARGET_CATEGORIES);
    const preview = await previewTransactionImport(target, USER, file);
    expect(preview).toMatchObject({ ok: true, toAdd: original.length, duplicates: 0, rejected: [] });
    expect(await all(target)).toHaveLength(0);

    const first = await importTransactions(target, USER, file);
    expect(first).toEqual({ ok: true, added: original.length, duplicates: 0, rejected: [] });
    expect(shape(await all(target))).toEqual(shape(original));

    const again = await importTransactions(target, USER, file);
    expect(again).toEqual({ ok: true, added: 0, duplicates: original.length, rejected: [] });
    expect(await all(target)).toHaveLength(original.length);

    mkdirSync(ARTIFACTS, { recursive: true });
    writeFileSync(path.join(ARTIFACTS, "import-roundtrip.csv"), exported);
    writeFileSync(
      path.join(ARTIFACTS, "import-roundtrip.json"),
      JSON.stringify({ exportedRows: original.length, firstImport: first, secondImport: again }, null, 2) + "\n"
    );
  });

  // Issue #327: a cancelled commitment must not come back live.
  describe("a stopped series", () => {
    const netflix = (extra: Partial<Parameters<typeof row>[0]> = {}) =>
      row({ date: "2024-03-10", amount: 15.49, category_id: "food", merchant: "Netflix", recurrence: "monthly", ...extra });
    const older = () =>
      row({ date: "2024-02-10", amount: 15.49, category_id: "food", merchant: "Netflix", recurrence: "monthly" });
    const stopped = () => [older(), netflix({ ends_on: "2024-04-01" })];
    const endsOfSeries = async (s: Store) => {
      const rows = await all(s);
      return Object.fromEntries(rows.map((t) => [t.date, t.ends_on]));
    };

    it("stays stopped after export then import into a fresh account", async () => {
      const original = await all(store(SOURCE_CATEGORIES, stopped()));
      const file = transactionsToCsv(original).replaceAll("\n", "\r\n");
      const target = store(TARGET_CATEGORIES);

      expect(await importTransactions(target, USER, file)).toEqual({ ok: true, added: 2, duplicates: 0, rejected: [] });
      expect(await endsOfSeries(target)).toEqual({ "2024-02-10": null, "2024-03-10": "2024-04-01" });
    });

    // Issue #336: rows skipped as duplicates still carry the file's stop.
    it("stops a live series the file's duplicate rows end, and retries a failed stop", async () => {
      const file = transactionsToCsv(await all(store(SOURCE_CATEGORIES, stopped())));
      const target = store(TARGET_CATEGORIES, [older(), netflix()]);
      const failed = { ok: false as const, error: { kind: "failed" as const, cause: "connection reset" } };
      const flaky: Store = {
        ...target,
        transactions: { ...target.transactions, setEndsOn: () => Promise.resolve(failed) },
      };

      expect(await importTransactions(flaky, USER, file)).toMatchObject({ ok: true, added: 0, duplicates: 2, carryFailed: true });
      expect(await endsOfSeries(target)).toEqual({ "2024-02-10": null, "2024-03-10": null });

      expect(await importTransactions(target, USER, file)).toEqual({ ok: true, added: 0, duplicates: 2, rejected: [] });
      expect(await endsOfSeries(target)).toEqual({ "2024-02-10": null, "2024-03-10": "2024-04-01" });
    });

    it("still takes a six-column file from before ends_on, with the series live", async () => {
      const file = csv("2024-02-10,15.49,Food,Netflix,,monthly", "2024-03-10,15.49,Food,Netflix,,monthly");
      const target = store(TARGET_CATEGORIES);
      expect(await importTransactions(target, USER, file)).toMatchObject({ ok: true, added: 2, rejected: [] });
      expect(await endsOfSeries(target)).toEqual({ "2024-02-10": null, "2024-03-10": null });
    });

    it("treats a blank end date as live and turns down a bad or backwards one", async () => {
      const header = HEADER + ",ends_on";
      const file = [
        header,
        "2024-03-10,15.49,Food,Netflix,,monthly,",
        "2024-03-11,9,Food,Hulu,,monthly,not-a-date",
        "2024-03-12,9,Food,Max,,monthly,2024-03-01",
      ].join("\n");
      const target = store(TARGET_CATEGORIES);
      const result = await importTransactions(target, USER, file);
      expect(result).toMatchObject({ ok: true, added: 1 });
      expect(result.rejected.map((r) => r.line)).toEqual([3, 4]);
      expect(result.rejected[1].reason).toMatch(/before/);
      expect(await endsOfSeries(target)).toEqual({ "2024-03-10": null });
    });

    it("never stops a series the user kept logging past the file's last row", async () => {
      const file = transactionsToCsv(await all(store(SOURCE_CATEGORIES, stopped())));
      const target = store(TARGET_CATEGORIES, [netflix({ date: "2024-05-10" })]);
      expect(await importTransactions(target, USER, file)).toMatchObject({ ok: true, added: 2 });
      expect((await endsOfSeries(target))["2024-05-10"]).toBeNull();
    });
  });

  it("stops at a failed write, says how far it got, and a re-run finishes without duplicates", async () => {
    const original = await all(store(SOURCE_CATEGORIES, seeded()));
    const file = transactionsToCsv(original);
    const target = store(TARGET_CATEGORIES);

    // The ten rows are one insert, so a failed insert saves none of them.
    const flaky: Store = {
      ...target,
      transactions: {
        ...target.transactions,
        addMissing: () => Promise.resolve({ ok: false, error: { kind: "failed", cause: "connection reset" } }),
      },
    };

    const partial = await importTransactions(flaky, USER, file);
    expect(partial).toMatchObject({ ok: false, added: 0, stoppedAt: 2, error: GENERIC_ERROR });
    expect(await all(target)).toHaveLength(0);

    const rerun = await importTransactions(target, USER, file);
    expect(rerun).toMatchObject({ ok: true, added: 11, duplicates: 0 });
    expect(shape(await all(target))).toEqual(shape(original));
  });

  // Issue #205: two rows alike but for merchant or recurrence aren't the same expense.
  it("tells rows apart by merchant and recurrence, matching merchants loosely", async () => {
    const target = store(TARGET_CATEGORIES, [
      row({ date: "2024-03-01", amount: 5, category_id: "food", merchant: "B" }),
      row({ date: "2024-03-01", amount: 9, category_id: "food", merchant: "Gym" }),
    ]);
    const file = csv(
      "2024-03-01,5.00,Food,A,,once",
      "2024-03-01,5.00,Food,B,,once",
      // The stored Gym row is a one-off; a monthly one is a different expense.
      "2024-03-01,9.00,Food,Gym,,monthly",
      "2024-03-01,9.00,Food, gym ,,once"
    );

    expect(await importTransactions(target, USER, file)).toEqual({ ok: true, added: 2, duplicates: 2, rejected: [] });
    const merchants = (await all(target)).map((t) => `${t.merchant}/${t.recurrence}`).sort();
    expect(merchants).toEqual(["A/once", "B/once", "Gym/monthly", "Gym/once"]);
    expect(await importTransactions(target, USER, file)).toMatchObject({ ok: true, added: 0, duplicates: 4 });
  });
});

/** A store whose `listRecurring` first runs `beforeInsert`: another request landing mid-import. */
function racing(inner: Store, beforeInsert: () => Promise<unknown>): Store {
  let fired = false;
  return {
    ...inner,
    transactions: {
      ...inner.transactions,
      listRecurring: async () => {
        if (!fired) {
          fired = true;
          await beforeInsert();
        }
        return inner.transactions.listRecurring();
      },
    },
  };
}

describe("imports racing each other (#301)", () => {
  it("skips every row of the same file the second time it runs, repeated rows included", async () => {
    const target = store(TARGET_CATEGORIES);
    expect(await importTransactions(target, USER, RACE_FILE)).toEqual({ ok: true, added: 3, duplicates: 0, rejected: [] });
    expect(await importTransactions(target, USER, RACE_FILE)).toEqual({ ok: true, added: 0, duplicates: 3, rejected: [] });
    expect(await all(target)).toHaveLength(3);
  });

  it("skips rows another request stored after this import's plan", async () => {
    const target = store(TARGET_CATEGORIES);
    const raced = racing(target, () => importTransactions(target, USER, RACE_FILE));

    const result = await importTransactions(raced, USER, RACE_FILE);
    expect(result).toEqual({ ok: true, added: 0, duplicates: 3, rejected: [] });
    expect(await all(target)).toHaveLength(3);
  });

  it("adds only what the other request did not, and the counts add up", async () => {
    const target = store(TARGET_CATEGORIES);
    const raced = racing(target, () =>
      importTransactions(target, USER, OTHER_REQUEST_FILE())
    );

    const result = await importTransactions(raced, USER, RACE_FILE);
    expect(result).toEqual({ ok: true, added: 1, duplicates: 2, rejected: [] });
    expect(shape(await all(target)).map((t) => t.merchant)).toEqual(["Blue Bottle", "Blue Bottle", "Gym"]);
  });

  it("keeps identical rows that fall in different chunks", async () => {
    const same = BIG_FILE();
    const target = store(TARGET_CATEGORIES);
    const result = await importTransactions(target, USER, same);
    expect(result).toEqual({ ok: true, added: IMPORT_CHUNK_SIZE + 100, duplicates: 0, rejected: [] });
    expect(await all(target)).toHaveLength(IMPORT_CHUNK_SIZE + 100);
  });
});

/** A store whose insert first runs `beforeInsert`: another request landing right at the write. */
function racingAtInsert(inner: Store, beforeInsert: () => Promise<unknown>): Store {
  let fired = false;
  const tx = inner.transactions as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const wrap = (name: string) => async (...args: unknown[]) => {
    if (!fired) {
      fired = true;
      await beforeInsert();
    }
    return tx[name](...args);
  };
  const hooked = { addMissing: wrap("addMissing") as Store["transactions"]["addMissing"] };
  return { ...inner, transactions: { ...inner.transactions, ...hooked } };
}

/**
 * The window #301 left open, written down before the change. The re-read
 * before each insert only narrows it; the check and the write have to be one
 * step on the store's side (a locked Postgres function; one synchronous step
 * in memory). Ways it can still fail:
 *  - another request's copy lands after the re-read and before the insert and
 *    every row goes in twice;
 *  - two imports truly run at once (Promise.all) and the table holds both;
 *  - the same, across a chunk boundary, where the second import's later chunks
 *    must not mistake the first one's rows for its own;
 *  - the store skips by a key that ignores the user, so another user's identical
 *    row makes this user's import drop a row;
 *  - the store skips by a key that is looser than the plan's (case, spaces,
 *    a null merchant against ""), so a row is dropped that the plan would add;
 *  - added + duplicates stops adding up to the planned total once rows are
 *    skipped at the write;
 *  - the skipped rows are still checked (a bad category on a row that is not
 *    inserted fails the chunk), or the inserted rows are not (the cap, the
 *    category) so the chunk half-writes;
 *  - a failed write reports skipped rows as added.
 */
describe("imports racing at the write (#301)", () => {
  it("skips rows another request stored between the re-read and the insert", async () => {
    const target = store(TARGET_CATEGORIES);
    const raced = racingAtInsert(target, () => importTransactions(target, USER, RACE_FILE));
    expect(await importTransactions(raced, USER, RACE_FILE)).toEqual({ ok: true, added: 0, duplicates: 3, rejected: [] });
    expect(await all(target)).toHaveLength(3);
  });

  it("holds each row once when two imports run at the same time", async () => {
    const target = store(TARGET_CATEGORIES);
    const [a, b] = await Promise.all([importTransactions(target, USER, RACE_FILE), importTransactions(target, USER, RACE_FILE)]);
    expect(await all(target)).toHaveLength(3);
    expect(a.ok && b.ok).toBe(true);
    expect(a.added + b.added).toBe(3);
    expect(a.added + a.duplicates).toBe(3);
    expect(b.added + b.duplicates).toBe(3);
  });

  it("holds identical rows once per copy in the RACE_FILE when two big imports run at the same time", async () => {
    const same = BIG_FILE();
    const target = store(TARGET_CATEGORIES);
    const [a, b] = await Promise.all([importTransactions(target, USER, same), importTransactions(target, USER, same)]);
    expect(await all(target)).toHaveLength(IMPORT_CHUNK_SIZE + 100);
    expect(a.added + b.added).toBe(IMPORT_CHUNK_SIZE + 100);
    expect(a.added + a.duplicates).toBe(IMPORT_CHUNK_SIZE + 100);
    expect(b.added + b.duplicates).toBe(IMPORT_CHUNK_SIZE + 100);
  });

  it("adds only the rows the other request left, counting the rest as duplicates", async () => {
    const target = store(TARGET_CATEGORIES);
    const other = () =>
      importTransactions(target, USER, OTHER_REQUEST_FILE());
    const result = await importTransactions(racingAtInsert(target, other), USER, RACE_FILE);
    expect(result).toEqual({ ok: true, added: 1, duplicates: 2, rejected: [] });
    expect(await all(target)).toHaveLength(3);
  });

  it("does not let another user's identical row count against this user", async () => {
    const theirs = { ...row({ date: "2024-03-07", amount: 3.5, category_id: "food", merchant: "Blue Bottle", description: "Coffee" }), user_id: "someone-else" };
    const target = store(TARGET_CATEGORIES, [theirs]);
    const raced = racingAtInsert(target, async () => {});
    expect(await importTransactions(raced, USER, RACE_FILE)).toEqual({ ok: true, added: 3, duplicates: 0, rejected: [] });
    expect(await all(target)).toHaveLength(3);
  });

  it("counts a merchant that differs only in case or spaces as the same row, as the plan does", async () => {
    const target = store(TARGET_CATEGORIES);
    const first = csv("2024-03-07,3.50,Food, Blue Bottle ,Coffee,once");
    const again = csv("2024-03-07,3.50,Food,blue bottle,Coffee,once");
    await importTransactions(target, USER, first);
    const raced = racingAtInsert(target, () => importTransactions(target, USER, again));
    expect(await importTransactions(raced, USER, again)).toMatchObject({ ok: true, added: 0, duplicates: 1 });
    expect(await all(target)).toHaveLength(1);
  });
});

/** The store, with every call to it counted by name, and faults on demand. */
function counted(inner: Store, fault: { addMissing?: (call: number) => boolean } = {}) {
  const calls: Record<string, number> = {};
  const wrapped = Object.fromEntries(
    Object.entries(inner).map(([group, methods]) => [
      group,
      Object.fromEntries(
        Object.entries(methods as Record<string, (...args: unknown[]) => unknown>).map(([name, run]) => [
          name,
          (...args: unknown[]) => {
            const key = `${group}.${name}`;
            calls[key] = (calls[key] ?? 0) + 1;
            if (key === "transactions.addMissing" && fault.addMissing?.(calls[key])) {
              return Promise.resolve({ ok: false, error: { kind: "failed", cause: "connection reset" } });
            }
            return run(...args);
          },
        ])
      ),
    ])
  ) as unknown as Store;
  const total = () => Object.values(calls).reduce((sum, n) => sum + n, 0);
  return { store: wrapped, calls, total };
}

/**
 * A full file goes in a chunk at a time (issue #150). Ways it can fail:
 *  - each row is still its own round trip (or several), so a full file times out;
 *  - a chunk fails and the count of what was saved is wrong, or a re-run
 *    adds a chunk twice or skips one;
 *  - a category the user can't use slips through because it is checked once
 *    per file instead of per row;
 *  - a row logged into a stopped series no longer takes the stop, or goes in
 *    out of file order with the batched rows around it.
 */
describe("a large import", () => {
  const big = () =>
    csv(...Array.from({ length: MAX_IMPORT_ROWS }, (_, i) => `2024-03-01,${(i + 1).toFixed(2)},Food,,row ${i},once`));

  it("takes a handful of round trips for a full file", async () => {
    expect(MAX_IMPORT_ROWS / IMPORT_CHUNK_SIZE).toBe(4);
    const target = store(TARGET_CATEGORIES);
    const { store: spied, calls, total } = counted(target);

    const result = await importTransactions(spied, USER, big());
    expect(result).toEqual({ ok: true, added: MAX_IMPORT_ROWS, duplicates: 0, rejected: [] });
    expect(calls["transactions.addMissing"]).toBe(4);
    expect(calls["transactions.add"]).toBeUndefined();
    expect(total()).toBeLessThanOrEqual(20);
    expect(await all(target)).toHaveLength(MAX_IMPORT_ROWS);
  });

  it("stops at a failed chunk with what was saved, and re-runs add only the rest", async () => {
    const target = store(TARGET_CATEGORIES);
    const file = big();
    const { store: flaky } = counted(target, { addMissing: (call) => call === 3 });

    const partial = await importTransactions(flaky, USER, file);
    // The third chunk starts at the 1001st row: line 1002, after the header.
    expect(partial).toMatchObject({ ok: false, added: 1000, stoppedAt: 1002 });
    expect(partial.error).toBe(
      `Added 1000 of 2000, then stopped at line 1002: ${GENERIC_ERROR} ` +
        "Importing the same file again is safe: the rows already added are skipped as duplicates."
    );
    expect(await all(target)).toHaveLength(1000);

    const rerun = await importTransactions(target, USER, file);
    expect(rerun).toMatchObject({ ok: true, added: 1000, duplicates: 1000 });
    const third = await importTransactions(target, USER, file);
    expect(third).toMatchObject({ ok: true, added: 0, duplicates: 2000 });
    expect(await all(target)).toHaveLength(MAX_IMPORT_ROWS);
  });

  it("adds nothing when a category in the file can't be used", async () => {
    const target = store(TARGET_CATEGORIES);
    // Listed when the file is read, turned down when the write checks it, as
    // when the category goes between the two.
    const raced: Store = {
      ...target,
      categories: {
        ...target.categories,
        find: async (id) => (id === "home" ? { ok: true, value: null } : target.categories.find(id)),
      },
    };
    const file = csv(
      "2024-03-01,1.00,Food,,a,once",
      "2024-03-01,2.00,Housing,,b,once",
      "2024-03-01,3.00,Housing,,c,once"
    );

    expect(await importTransactions(raced, USER, file)).toEqual({
      ok: false,
      added: 0,
      duplicates: 0,
      rejected: [],
      stoppedAt: 3,
      error: CATEGORY_UNAVAILABLE_MESSAGE,
    });
    expect(await all(target)).toHaveLength(0);
  });

  it("carries a stop onto a row logged into a stopped series, in file order", async () => {
    const stoppedRent = () => [
      { ...row({ date: "2024-03-01", amount: 1800, category_id: "home", merchant: "Landlord", recurrence: "monthly" }), ends_on: "2024-06-01" },
    ];
    const lines = [
      "2024-05-01,1.00,Food,,before,once",
      "2024-05-01,1900.00,Housing,Landlord,rent,monthly",
      "2024-05-01,2.00,Food,,after,once",
    ];

    const target = store(TARGET_CATEGORIES, stoppedRent());
    const { store: spied, calls } = counted(target);
    expect(await importTransactions(spied, USER, csv(...lines))).toEqual({
      ok: true,
      added: 3,
      duplicates: 0,
      rejected: [],
    });
    // The series row is batched with the rows either side of it (issue #204).
    expect(calls["transactions.addMissing"]).toBe(1);
    expect(calls["transactions.add"]).toBeUndefined();

    // The same rows through createTransaction one by one, as the import used to.
    const expected = store(TARGET_CATEGORIES, stoppedRent());
    for (const input of [
      { date: "2024-05-01", amount: 1, category_id: "food", merchant: null, description: "before", recurrence: "once" },
      { date: "2024-05-01", amount: 1900, category_id: "home", merchant: "Landlord", description: "rent", recurrence: "monthly" },
      { date: "2024-05-01", amount: 2, category_id: "food", merchant: null, description: "after", recurrence: "once" },
    ] as const) {
      expect((await createTransaction(expected, USER, input)).ok).toBe(true);
    }

    const withStop = (rows: TransactionRecord[]) =>
      rows.map((t) => ({ description: t.description, amount: t.amount, ends_on: t.ends_on }));
    const got = withStop(await all(target));
    expect(got).toEqual(withStop(await all(expected)));
    // Newest first: file order held, and the stop moved onto the new rent row.
    expect(got).toEqual([
      { description: "after", amount: 2, ends_on: null },
      { description: "rent", amount: 1900, ends_on: "2024-06-01" },
      { description: "before", amount: 1, ends_on: null },
      { description: null, amount: 1800, ends_on: null },
    ]);
  });

  // Issue #204: a stopped subscription's whole history used to go in a row at a time.
  it("batches a full file of rows joining a stopped series, leaving one stop on its newest row", async () => {
    const day = (i: number) => new Date(Date.UTC(2019, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
    const target = store(TARGET_CATEGORIES, [
      { ...row({ date: "2018-12-01", amount: 9, category_id: "home", merchant: "Gym", recurrence: "monthly" }), ends_on: "2025-01-01" },
    ]);
    const file = csv(
      ...Array.from({ length: MAX_IMPORT_ROWS }, (_, i) => `${day(i)},${(i + 1).toFixed(2)},Housing,Gym,,monthly`)
    );
    const { store: spied, calls, total } = counted(target);

    expect(await importTransactions(spied, USER, file)).toEqual({
      ok: true,
      added: MAX_IMPORT_ROWS,
      duplicates: 0,
      rejected: [],
    });
    expect(calls["transactions.addMissing"]).toBe(4);
    expect(calls["transactions.add"]).toBeUndefined();
    expect(total()).toBeLessThanOrEqual(30);

    const stops = (await all(target)).filter((t) => t.ends_on);
    expect(stops.map((t) => [t.date, t.ends_on])).toEqual([[day(MAX_IMPORT_ROWS - 1), "2025-01-01"]]);
  });

  // Issue #237: a lost stop can't be repaired by a re-run, which skips the rows as duplicates.
  const gymStopped = () => [
    { ...row({ date: "2018-12-01", amount: 9, category_id: "home", merchant: "Gym", recurrence: "monthly" }), ends_on: "2025-01-01" },
  ];
  const gymFile = csv("2024-03-01,1.00,Housing,Gym,,monthly", "2024-03-01,2.00,Food,,x,once");
  const failed = { ok: false as const, error: { kind: "failed" as const, cause: "connection reset" } };

  it("adds nothing when the series can't be read, so no stop is lost", async () => {
    const target = store(TARGET_CATEGORIES, gymStopped());
    const flaky: Store = {
      ...target,
      transactions: { ...target.transactions, listRecurring: () => Promise.resolve(failed) },
    };

    expect(await importTransactions(flaky, USER, gymFile)).toEqual({
      ok: false,
      added: 0,
      duplicates: 0,
      rejected: [],
      error: GENERIC_ERROR,
    });
    expect(await all(target)).toHaveLength(1);

    // With the read back, the same file imports and carries the stop.
    expect(await importTransactions(target, USER, gymFile)).toMatchObject({ ok: true, added: 2 });
    expect((await all(target)).filter((t) => t.ends_on).map((t) => t.date)).toEqual(["2024-03-01"]);
  });

  it("saves the rows but says so when the stop couldn't be carried", async () => {
    const target = store(TARGET_CATEGORIES, gymStopped());
    const flaky: Store = {
      ...target,
      transactions: { ...target.transactions, setEndsOn: () => Promise.resolve(failed) },
    };

    expect(await importTransactions(flaky, USER, gymFile)).toEqual({
      ok: true,
      added: 2,
      duplicates: 0,
      rejected: [],
      carryFailed: true,
    });
    expect(await all(target)).toHaveLength(3);
  });

  it("still flags a failed carry when a later chunk fails", async () => {
    const target = store(TARGET_CATEGORIES, gymStopped());
    const file = csv(
      ...Array.from({ length: MAX_IMPORT_ROWS }, (_, i) => `2024-03-01,${(i + 1).toFixed(2)},Housing,Gym,,monthly`)
    );
    const { store: counting } = counted(target, { addMissing: (call) => call === 2 });
    let writes = 0;
    const flaky: Store = {
      ...counting,
      transactions: {
        ...counting.transactions,
        setEndsOn: (...args) => (writes++ === 0 ? Promise.resolve(failed) : counting.transactions.setEndsOn(...args)),
      },
    };

    expect(await importTransactions(flaky, USER, file)).toMatchObject({
      ok: false,
      added: IMPORT_CHUNK_SIZE,
      carryFailed: true,
    });
  });

  it("carries the stop for the chunks that went in when a later chunk fails", async () => {
    const target = store(TARGET_CATEGORIES, [
      { ...row({ date: "2018-12-01", amount: 9, category_id: "home", merchant: "Gym", recurrence: "monthly" }), ends_on: "2025-01-01" },
    ]);
    const file = csv(
      ...Array.from({ length: MAX_IMPORT_ROWS }, (_, i) => `2024-03-01,${(i + 1).toFixed(2)},Housing,Gym,,monthly`)
    );
    const { store: flaky } = counted(target, { addMissing: (call) => call === 2 });

    const partial = await importTransactions(flaky, USER, file);
    expect(partial).toMatchObject({ ok: false, added: IMPORT_CHUNK_SIZE, stoppedAt: IMPORT_CHUNK_SIZE + 2 });
    expect(partial.error).toContain("Importing the same file again is safe");
    const stops = (await all(target)).filter((t) => t.ends_on);
    expect(stops).toHaveLength(1);
    expect(stops[0].date).toBe("2024-03-01");

    expect(await importTransactions(target, USER, file)).toMatchObject({
      ok: true,
      added: MAX_IMPORT_ROWS - IMPORT_CHUNK_SIZE,
      duplicates: IMPORT_CHUNK_SIZE,
    });
    expect((await all(target)).filter((t) => t.ends_on)).toHaveLength(1);
  });
});

describe("rows that can't be imported", () => {
  it("turns down each bad row with its line and a reason, and imports the rest", async () => {
    const target = store(TARGET_CATEGORIES);
    const file = csv(
      "2024-03-01,12.50,Food,,good,once",
      "2024-13-40,5.00,Food,,bad date,once",
      "2024-03-01,abc,Food,,bad amount,once",
      "2024-03-01,1e3,Food,,exponent,once",
      "2024-03-01,\"1,000.00\",Food,,thousands,once",
      "2024-03-01,99999999999.00,Food,,too big,once",
      "2999-01-01,5.00,Food,,future,once",
      "2024-03-01,5.00,Groceries,,no such category,once",
      "2024-03-01,5.00,,,uncategorised,once",
      "2024-03-01,5.00,Food,,too few",
      "2024-03-01,5.00,Food,,bad recurrence,fortnightly",
      "2024-03-01,5.00,food,,case-insensitive category,once",
      ""
    );

    const result = await importTransactions(target, USER, file);
    expect(result.added).toBe(2);
    expect(result.rejected).toEqual([
      { line: 3, reason: "Pick a date." },
      { line: 4, reason: '"abc" isn\'t an amount.' },
      { line: 5, reason: '"1e3" isn\'t an amount.' },
      { line: 6, reason: '"1,000.00" isn\'t an amount.' },
      { line: 7, reason: MAX_AMOUNT_MESSAGE },
      { line: 8, reason: "That date is in the future." },
      { line: 9, reason: 'There\'s no category called "Groceries".' },
      { line: 10, reason: "It has no category." },
      { line: 11, reason: "Expected 6 columns, found 5." },
      { line: 12, reason: "Pick how often this repeats." },
    ]);
    const categories = await target.categories.listVisible();
    expect(categories.ok && categories.value.map((c) => c.name)).toEqual(["Food", "Housing", "Pets"]);
  });

  it("counts lines across quoted line breaks", async () => {
    const result = await previewTransactionImport(
      store(TARGET_CATEGORIES),
      USER,
      csv('2024-03-01,1.00,Food,,"two\nlines",once', "2024-03-01,1.00,Nope,,x,once")
    );
    expect(result).toMatchObject({ ok: true, rejected: [{ line: 4 }] });
  });
});

describe("files refused whole", () => {
  const refused = async (text: string, error: string | RegExp) => {
    const target = store(TARGET_CATEGORIES);
    const preview = await previewTransactionImport(target, USER, text);
    expect(preview.ok).toBe(false);
    expect(!preview.ok && preview.error).toMatch(error);
    const result = await importTransactions(target, USER, text);
    expect(result).toMatchObject({ ok: false, added: 0 });
    expect(await all(target)).toHaveLength(0);
  };

  it("an empty file", () => refused("", /empty/));
  it("a header that isn't the export's", () => refused("date,amount,category\n2024-03-01,1,Food", /isn't a Tally export/));
  it("a quote that never closes", () =>
    refused(csv('2024-03-01,1.00,Food,,"open,once', "2024-03-02,1.00,Food,,x,once"), /line 2 is never closed/));
  it("a stray quote", () => refused(csv('2024-03-01,1.00,Food,,ab"c,once'), /Line 2 has a quote/));
  it("a file over the size cap", () =>
    refused(csv(`2024-03-01,1.00,Food,,${"x".repeat(MAX_IMPORT_BYTES)},once`), /over 512 KB/));
  it("too many rows", () =>
    refused(csv(...Array.from({ length: MAX_IMPORT_ROWS + 1 }, () => "2024-03-01,1.00,Food,,x,once")), /at most 2000/));

  it("a file that would pass the row cap", async () => {
    const full = Array.from({ length: MAX_TRANSACTIONS - 1 }, (_, i) =>
      row({ date: "2023-01-01", amount: i + 1, category_id: "food" })
    );
    const target = store(TARGET_CATEGORIES, full);
    const result = await importTransactions(target, USER, csv("2024-03-01,1.00,Food,,a,once", "2024-03-01,1.00,Food,,b,once"));
    expect(result).toMatchObject({ ok: false, added: 0 });
    expect(result.error).toMatch(/limit of 10,000 expenses\. This file would add 2 to the 9,?999/);
    expect(await all(target)).toHaveLength(MAX_TRANSACTIONS - 1);
  });
});

describe("the actions", () => {
  it("imports for a signed-in user and refreshes the pages that show expenses", async () => {
    const target = store(TARGET_CATEGORIES);
    mocks.getSignedIn.mockResolvedValue({ user: { id: USER, user_metadata: {} }, store: target });
    const file = csv("2024-03-01,1.00,Food,,imported,once");

    expect(await previewImportAction(file)).toMatchObject({ ok: true, toAdd: 1 });
    expect(await importAction(file)).toEqual({ ok: true, added: 1, duplicates: 0, rejected: [] });
    expect(mocks.revalidatePath.mock.calls.map(([p]) => p)).toEqual(["/dashboard", "/transactions"]);
    expect(await all(target)).toHaveLength(1);
  });
});

describe("the demo", () => {
  it("previews, and turns the import down with the demo message", async () => {
    const demo = createReadOnlyDemoStore();
    const categories = await demo.categories.listVisible();
    if (!categories.ok) throw new Error("read failed");
    const file = csv(`2024-03-01,1.00,${categories.value[0].name},,imported,once`);

    expect(await previewImportAction(file)).toMatchObject({ ok: true, toAdd: 1 });
    expect(await importAction(file)).toEqual({
      ok: false,
      added: 0,
      duplicates: 0,
      rejected: [],
      stoppedAt: 2,
      error: DEMO_READ_ONLY,
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe("unnamed repeating rows", () => {
  // Adding them one by one refuses the second (#230); an import keeps joining.
  it("imports two at different amounts in one series", async () => {
    const target = store(TARGET_CATEGORIES);
    const file = csv("2026-10-01,15.99,Food,,Streaming,monthly", "2026-10-02,9.99,Food,,Music,monthly");
    expect(await importTransactions(target, USER, file)).toMatchObject({ ok: true, added: 2 });
    expect(await all(target)).toHaveLength(2);
  });
});
