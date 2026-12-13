/**
 * Export -> import, end to end, against the in-memory store (the same store
 * the dev fixtures and the demo run on; the repo has no browser E2E and the
 * tests don't reach Supabase).
 *
 * Ways it can fail, written down before the code:
 *  - the file carries a UTF-8 BOM (Excel), or CRLF line ends;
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
import { importTransactions, previewTransactionImport } from "./transaction-import";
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
  ];

  it("brings back every row field for field, and a second import adds nothing", async () => {
    const source = store(SOURCE_CATEGORIES, seeded());
    const original = await all(source);
    // Excel's BOM and CRLF, as a file saved back out of a spreadsheet looks.
    const exported = transactionsToCsv(original);
    // Every LF, the one inside the quoted note too, as Windows tools save it.
    const file = String.fromCharCode(0xfeff) + exported.replaceAll("\n", "\r\n");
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

  it("stops at a failed write, says how far it got, and a re-run finishes without duplicates", async () => {
    const original = await all(store(SOURCE_CATEGORIES, seeded()));
    const file = transactionsToCsv(original);
    const target = store(TARGET_CATEGORIES);

    let calls = 0;
    const flaky: Store = {
      ...target,
      transactions: {
        ...target.transactions,
        add: (userId, fields) =>
          ++calls === 4
            ? Promise.resolve({ ok: false, error: { kind: "failed", cause: "connection reset" } })
            : target.transactions.add(userId, fields),
      },
    };

    const partial = await importTransactions(flaky, USER, file);
    expect(partial).toMatchObject({ ok: false, added: 3, stoppedAt: 5 });
    expect(partial.error).toMatch(/^Added 3 of 10, then stopped at line 5: .+ Importing the same file again is safe/);
    expect(await all(target)).toHaveLength(3);

    const rerun = await importTransactions(target, USER, file);
    expect(rerun).toMatchObject({ ok: true, added: 7, duplicates: 3 });
    expect(shape(await all(target))).toEqual(shape(original));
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
