/**
 * The store over Supabase: every PostgREST query the app makes, in one file.
 *
 * Two jobs the callers no longer do. It narrows rows, since the client isn't
 * typed against the schema, and it turns Postgres' errors into the store's
 * (`toStoreError`). A write that matches nothing is not an error here, the
 * way it isn't in Postgres; the methods that need to know say so in their
 * result.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { orderNewestFirst } from "@/lib/store/transaction-order";
import type { IncomeFields } from "@/lib/utils/income";
import { seriesKey } from "@/lib/utils/recurrence";
import type { TransactionFields } from "@/lib/utils/transaction-input";
import {
  stored,
  storeFailed,
  type BudgetRecord,
  type CategoryRecord,
  type CategoryRef,
  type IncomeSourceRecord,
  type ProfileRecord,
  type Store,
  type StoreError,
  type StoreResult,
  type TransactionRecord,
} from "./types";

interface DbError {
  code?: string;
  message?: string;
}

/**
 * Postgres reports three different rejections from migration 008 with the
 * same code (23514, check_violation): the row-cap trigger, the
 * category-ownership trigger and the length/range CHECK constraints. The code
 * alone can't tell them apart, so the two triggers are matched by their
 * message text, which lib/utils/migrations-drift.test.ts keeps honest.
 */
export function toStoreError(error: DbError): StoreError {
  if (error.code === "23505") return { kind: "duplicate" };
  if (error.code === "23514") {
    const text = error.message ?? "";
    if (text.startsWith("row limit reached")) return { kind: "row-limit" };
    if (text.startsWith("category is not available")) {
      return { kind: "category-unavailable" };
    }
  }
  return { kind: "failed", cause: error };
}

function failure(error: DbError): StoreResult<never> {
  return storeFailed(toStoreError(error));
}

const CATEGORY_JOIN = "category:categories(id, name, icon, color)";
const TRANSACTION_COLUMNS = `id, amount, description, merchant, date, recurrence, ends_on, category_id, ${CATEGORY_JOIN}`;
const CATEGORY_COLUMNS = "id, user_id, name, icon, color, is_preset";
// created_at is the upcoming list's fallback pay day.
const INCOME_COLUMNS_BEFORE_011 = "id, name, amount, recurrence, starts_on, ends_on, created_at";
const INCOME_COLUMNS = `${INCOME_COLUMNS_BEFORE_011}, pay_on`;
const BUDGET_COLUMNS = `id, category_id, amount, ${CATEGORY_JOIN}`;

/**
 * The table isn't there: Postgres says 42P01, PostgREST says PGRST205 when its
 * schema cache has no such table. Migrations are applied by hand, so the app
 * can be deployed ahead of one.
 */
function isMissingTable(error: DbError): boolean {
  return error.code === "42P01" || error.code === "PGRST205";
}

/** The function isn't there: Postgres says 42883, PostgREST says PGRST202 (its schema cache has no such function). */
function isMissingFunction(error: DbError): boolean {
  return error.code === "42883" || error.code === "PGRST202";
}

/**
 * A column isn't there: Postgres says 42703 (a select naming it), PostgREST
 * says PGRST204 when an insert names a column its schema cache doesn't have.
 * Only pay_on (migration 011) is read or written conditionally, so when the
 * error carries a message it has to name it; the fallback reads/writes below
 * (an extra query per list) go away once 011 is applied.
 */
function isMissingColumn(error: DbError): boolean {
  if (error.code !== "42703" && error.code !== "PGRST204") return false;
  return !error.message || error.message.includes("pay_on");
}

// Supabase's usual `max_rows` is 1000. Pages stop on a short page, so a
// project that caps lower than this would need PAGE_SIZE lowered to match.
const PAGE_SIZE = 1000;
// The row cap is 10,000 per user; the extra page is slack, not a feature.
const MAX_PAGES = 11;

// Ids per retag PATCH: they all go in its URL.
const RETAG_CHUNK = 100;
// What retag changes, so a failed one can be put back.
const RETAG_COLUMNS = "id, category_id, merchant, recurrence, ends_on";

/**
 * Write each row's retag columns back as `rows` read them: one PATCH per set
 * of values, which in a series is one per spelling of the merchant.
 */
async function putBack(
  rows: Record<string, unknown>[],
  write: (ids: string[], values: Record<string, unknown>) => Promise<StoreResult<void>>
): Promise<StoreResult<void>> {
  const groups = new Map<string, { values: Record<string, unknown>; ids: string[] }>();
  for (const { id, ...values } of rows) {
    const key = JSON.stringify(values);
    const group = groups.get(key) ?? groups.set(key, { values, ids: [] }).get(key)!;
    group.ids.push(String(id));
  }
  for (const { values, ids } of groups.values()) {
    for (let i = 0; i < ids.length; i += RETAG_CHUNK) {
      const result = await write(ids.slice(i, i + RETAG_CHUNK), values);
      if (!result.ok) return result;
    }
  }
  return stored(undefined);
}

export function createSupabaseStore(client: SupabaseClient): Store {
  /** Run a query that returns a list of rows and narrow each. */
  async function rows<T>(
    query: PromiseLike<{ data: unknown; error: DbError | null }>,
    narrow: (row: Row) => T
  ): Promise<StoreResult<T[]>> {
    const { data, error } = await query;
    if (error) return failure(error);
    return stored(Array.isArray(data) ? (data as Row[]).map(narrow) : []);
  }

  /**
   * Run a list query in pages until a short page comes back. When the first
   * page brings a count (listAll asks for one), the pages it promises are read
   * at once; without one, a page at a time.
   *
   * PostgREST truncates a response at the project's `max_rows` with no
   * warning, and the per-user cap is 10,000 rows. `build` makes a fresh query
   * per page (a builder is spent once `range` is applied) and must order by
   * something unique so pages neither skip nor repeat a row.
   */
  async function pagedRows<T>(
    build: (count?: "exact") => {
      range(
        from: number,
        to: number
      ): PromiseLike<{ data: unknown; error: DbError | null; count?: number | null }>;
    },
    narrow: (row: Row) => T
  ): Promise<StoreResult<T[]>> {
    const all: T[] = [];
    let promised = 1;
    for (let page = 0; page < MAX_PAGES; ) {
      const until = Math.max(page + 1, Math.min(promised, MAX_PAGES));
      const batch = [];
      for (; page < until; page++) {
        const from = page * PAGE_SIZE;
        batch.push(build(page === 0 ? "exact" : undefined).range(from, from + PAGE_SIZE - 1));
      }
      let last = 0;
      for (const answer of await Promise.all(batch)) {
        if (answer.error) return failure(answer.error);
        const read = Array.isArray(answer.data) ? (answer.data as Row[]).map(narrow) : [];
        all.push(...read);
        last = read.length;
        if (answer.count) promised = Math.ceil(answer.count / PAGE_SIZE);
      }
      if (last < PAGE_SIZE) return stored(all);
    }
    // Still a full page at the limit: what was read may not be all of it, so
    // don't pass it off as complete. Exactly MAX_PAGES full pages lands here
    // too, which is past the row cap anyway.
    return storeFailed({
      kind: "failed",
      cause: new Error(`list still had rows after ${MAX_PAGES * PAGE_SIZE}`),
    });
  }

  /** Run a write and report only whether it worked. */
  async function done(
    query: PromiseLike<{ error: DbError | null }>
  ): Promise<StoreResult<void>> {
    const { error } = await query;
    return error ? failure(error) : stored(undefined);
  }

  return {
    profiles: {
      async get(userId) {
        const { data, error } = await client
          .from("profiles")
          .select("savings_balance, onboarded")
          .eq("id", userId)
          .maybeSingle();
        if (error) return failure(error);
        return stored(data ? toProfile(data as Row) : null);
      },
      setSavings(userId, savings) {
        return done(
          client.from("profiles").update({ savings_balance: savings }).eq("id", userId)
        );
      },
      async markOnboarded(userId, savings) {
        // Postgres re-checks the WHERE after waiting on the row lock, so of
        // two parallel calls only one sees onboarded = false and gets a row.
        const { data, error } = await client
          .from("profiles")
          .update({ savings_balance: savings, onboarded: true })
          .eq("id", userId)
          .eq("onboarded", false)
          .select("id");
        if (error) return failure(error);
        return stored(Array.isArray(data) && data.length > 0);
      },
      unmarkOnboarded(userId) {
        return done(client.from("profiles").update({ onboarded: false }).eq("id", userId));
      },
      createOnboarded(userId, savings) {
        return done(
          client
            .from("profiles")
            .insert({ id: userId, savings_balance: savings, onboarded: true })
        );
      },
    },

    incomeSources: {
      async list() {
        const list = (columns: string) =>
          rows(
            client.from("income_sources").select(columns).order("created_at", { ascending: true }),
            toIncomeSource
          );
        const result = await list(INCOME_COLUMNS);
        // Migration 011 not applied yet: read without pay_on, every pay day null.
        if (!result.ok && result.error.kind === "failed" && isMissingColumn(result.error.cause as DbError)) {
          console.warn("incomeSources.list: no pay_on column yet (migration 011).");
          return list(INCOME_COLUMNS_BEFORE_011);
        }
        return result;
      },
      async add(userId, fields: IncomeFields) {
        // Left out when empty, so adding a source works before migration 011.
        const { pay_on, ...rest } = fields;
        const result = await done(
          client.from("income_sources").insert({ user_id: userId, ...rest, ...(pay_on ? { pay_on } : {}) })
        );
        if (pay_on && !result.ok && result.error.kind === "failed" && isMissingColumn(result.error.cause as DbError)) {
          return storeFailed({ kind: "not-migrated" });
        }
        return result;
      },
      remove(userId, id) {
        // RLS is the real boundary; the explicit user_id filter states the intent.
        return done(
          client.from("income_sources").delete().eq("id", id).eq("user_id", userId)
        );
      },
    },

    budgets: {
      async list() {
        const { data, error } = await client
          .from("budgets")
          .select(BUDGET_COLUMNS)
          .order("created_at", { ascending: true });
        if (error) return isMissingTable(error) ? stored(null) : failure(error);
        return stored(Array.isArray(data) ? (data as Row[]).map(toBudget) : []);
      },
      set(userId, categoryId, amount) {
        return done(
          client
            .from("budgets")
            .upsert(
              { user_id: userId, category_id: categoryId, amount },
              { onConflict: "user_id,category_id" }
            )
        );
      },
      remove(userId, categoryId) {
        return done(
          client.from("budgets").delete().eq("category_id", categoryId).eq("user_id", userId)
        );
      },
    },

    categories: {
      listVisible() {
        return rows(
          client
            .from("categories")
            .select(CATEGORY_COLUMNS)
            .order("is_preset", { ascending: false })
            .order("name", { ascending: true }),
          toCategoryRecord
        );
      },
      listCustom(userId) {
        return rows(
          client
            .from("categories")
            .select(CATEGORY_COLUMNS)
            .eq("user_id", userId)
            .eq("is_preset", false)
            .order("name", { ascending: true }),
          toCategoryRecord
        );
      },
      async find(id) {
        const { data, error } = await client
          .from("categories")
          .select(CATEGORY_COLUMNS)
          .eq("id", id)
          .maybeSingle();
        if (error) return failure(error);
        return stored(data ? toCategoryRecord(data as Row) : null);
      },
      add(userId, fields) {
        return done(
          client.from("categories").insert({
            user_id: userId,
            ...fields,
            icon: "tag",
            is_preset: false,
          })
        );
      },
      remove(userId, id) {
        // Presets are protected by RLS as well; is_preset = false states it.
        return done(
          client
            .from("categories")
            .delete()
            .eq("id", id)
            .eq("user_id", userId)
            .eq("is_preset", false)
        );
      },
    },

    transactions: {
      listAll() {
        return pagedRows(
          (count) =>
            orderNewestFirst(
              client.from("transactions").select(TRANSACTION_COLUMNS, { count })
            ),
          toTransaction
        );
      },
      listSince(day) {
        return pagedRows(
          () =>
            orderNewestFirst(
              client.from("transactions").select(TRANSACTION_COLUMNS).gte("date", day)
            ),
          toTransaction
        );
      },
      listRecurring() {
        return pagedRows(
          () =>
            orderNewestFirst(
              client.from("transactions").select(TRANSACTION_COLUMNS).neq("recurrence", "once")
            ),
          toTransaction
        );
      },
      async listSeries(of) {
        const repeating = of.filter((t) => t.recurrence !== "once");
        if (repeating.length === 0) return stored([]);
        const recurrences = [...new Set(repeating.map((t) => t.recurrence))];
        const categories = [...new Set(repeating.map((t) => t.category_id))];
        // Only exact columns are filtered here: seriesKey trims and lowercases
        // the merchant, so that is matched below. An `or` for a null category
        // would take a hand-built filter string, so with one, read every category.
        const narrowed = categories.every((c): c is string => !!c) ? categories : null;
        const result = await pagedRows(() => {
          const query = client.from("transactions").select(TRANSACTION_COLUMNS).in("recurrence", recurrences);
          return orderNewestFirst(narrowed ? query.in("category_id", narrowed) : query);
        }, toTransaction);
        if (!result.ok) return result;
        const keys = new Set(repeating.map(seriesKey));
        return stored(result.value.filter((t) => keys.has(seriesKey(t))));
      },
      listRecent(count) {
        return rows(
          orderNewestFirst(
            client.from("transactions").select(TRANSACTION_COLUMNS)
          ).limit(count),
          toTransaction
        );
      },
      async get(userId, id) {
        const { data, error } = await client
          .from("transactions")
          .select(TRANSACTION_COLUMNS)
          .eq("id", id)
          .eq("user_id", userId)
          .maybeSingle();
        if (error) return failure(error);
        return stored(data ? toTransaction(data as Row) : null);
      },
      add(userId, fields: TransactionFields) {
        return done(client.from("transactions").insert({ user_id: userId, ...fields }));
      },
      async addMissing(userId, rows) {
        // One call to a function that locks the user, counts, and inserts (migration 016).
        const { data, error } = await client.rpc("import_transactions_chunk", {
          p_user_id: userId,
          p_rows: rows.map(({ fields, target }) => ({ ...fields, target })),
        });
        if (error) {
          // Imports have no other write path, so a database without 016 fails every one of them.
          if (isMissingFunction(error)) console.error("addMissing: apply migration 016 (import_transactions_chunk) before importing", error);
          return failure(error);
        }
        const counts = (Array.isArray(data) ? data[0] : data) as { added?: unknown; skipped?: unknown } | null;
        if (typeof counts?.added !== "number" || typeof counts.skipped !== "number") {
          return failure(new Error("import_transactions_chunk returned no counts"));
        }
        return stored({ added: counts.added, skipped: counts.skipped });
      },
      async update(userId, id, fields: TransactionFields, clearEnd) {
        // Without .select() a wrong id would report success against zero rows.
        const { data, error } = await client
          .from("transactions")
          // A one-off has nothing to end (transactions_ends_on_check).
          .update(fields.recurrence === "once" || clearEnd ? { ...fields, ends_on: null } : fields)
          .eq("id", id)
          .eq("user_id", userId)
          .select("id");
        if (error) return failure(error);
        return stored(Array.isArray(data) && data.length > 0);
      },
      async setEndsOn(userId, id, day) {
        const { data, error } = await client
          .from("transactions")
          .update({ ends_on: day })
          .eq("id", id)
          .eq("user_id", userId)
          .select("id");
        if (error) return failure(error);
        return stored(Array.isArray(data) && data.length > 0);
      },
      async retag(userId, ids, fields) {
        const write = (chunk: string[], values: Row) =>
          done(client.from("transactions").update(values).in("id", chunk).eq("user_id", userId));
        const values = {
          category_id: fields.category_id,
          merchant: fields.merchant,
          recurrence: fields.recurrence,
          ...(fields.recurrence === "once" ? { ends_on: null } : {}),
        };
        // One PATCH is one statement, so all or nothing.
        if (ids.length <= RETAG_CHUNK) return write(ids, values);

        // One PATCH URL carries every id, so more go in chunks. A chunk that
        // fails puts the ones before it back as they were, so the series isn't
        // left split. Each chunk is read just before it's written.
        const retagged: Row[] = [];
        for (let i = 0; i < ids.length; i += RETAG_CHUNK) {
          const chunk = ids.slice(i, i + RETAG_CHUNK);
          const was = await rows(
            client.from("transactions").select(RETAG_COLUMNS).in("id", chunk).eq("user_id", userId),
            (row) => row
          );
          const written = was.ok ? await write(chunk, values) : was;
          if (!written.ok) {
            const undone = await putBack(retagged, write);
            return undone.ok
              ? written
              : storeFailed({ kind: "failed", cause: { retag: written.error, putBack: undone.error } });
          }
          if (was.ok) retagged.push(...was.value);
        }
        return stored(undefined);
      },
      remove(userId, id) {
        return done(
          client.from("transactions").delete().eq("id", id).eq("user_id", userId)
        );
      },
    },
  };
}

// ------------------------------------------------------------- row narrowing

type Row = Record<string, unknown>;

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * A joined `category` is one row through a single foreign key, but PostgREST's
 * typings describe it as an array and some responses really do wrap it. Take
 * the first either way.
 */
function toCategoryRef(value: unknown): CategoryRef | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "object" || raw === null) return null;
  const c = raw as Row;
  if (typeof c.id !== "string") return null;
  return {
    id: c.id,
    name: text(c.name) ?? "",
    icon: text(c.icon) ?? "tag",
    color: text(c.color) ?? "#6F7780",
  };
}

function toCategoryRecord(row: Row): CategoryRecord {
  return {
    id: String(row.id),
    user_id: text(row.user_id),
    name: String(row.name),
    icon: text(row.icon) ?? "tag",
    color: text(row.color) ?? "#6F7780",
    is_preset: row.is_preset === true,
  };
}

function toTransaction(row: Row): TransactionRecord {
  return {
    id: String(row.id),
    amount: Number(row.amount),
    description: text(row.description),
    merchant: text(row.merchant),
    date: String(row.date),
    recurrence: text(row.recurrence) ?? "once",
    ends_on: text(row.ends_on),
    category_id: text(row.category_id),
    category: toCategoryRef(row.category),
  };
}

function toBudget(row: Row): BudgetRecord {
  return {
    id: String(row.id),
    category_id: String(row.category_id),
    amount: Number(row.amount),
    category: toCategoryRef(row.category),
  };
}

function toIncomeSource(row: Row): IncomeSourceRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    amount: Number(row.amount),
    recurrence: String(row.recurrence),
    starts_on: text(row.starts_on),
    ends_on: text(row.ends_on),
    pay_on: text(row.pay_on),
    created_at: String(row.created_at),
  };
}

function toProfile(row: Row): ProfileRecord {
  return {
    savings_balance: Number(row.savings_balance),
    onboarded: row.onboarded === true,
  };
}
