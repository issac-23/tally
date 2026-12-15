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
import type { IncomeFields } from "@/lib/utils/income";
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
   * Run a list query a page at a time until a short page comes back.
   *
   * PostgREST truncates a response at the project's `max_rows` with no
   * warning, and the per-user cap is 10,000 rows. `build` makes a fresh query
   * per page (a builder is spent once `range` is applied) and must order by
   * something unique so pages neither skip nor repeat a row.
   */
  async function pagedRows<T>(
    build: () => {
      range(from: number, to: number): PromiseLike<{ data: unknown; error: DbError | null }>;
    },
    narrow: (row: Row) => T
  ): Promise<StoreResult<T[]>> {
    const all: T[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const from = page * PAGE_SIZE;
      const result = await rows(build().range(from, from + PAGE_SIZE - 1), narrow);
      if (!result.ok) return result;
      all.push(...result.value);
      if (result.value.length < PAGE_SIZE) break;
    }
    return stored(all);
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
          () =>
            client
              .from("transactions")
              .select(TRANSACTION_COLUMNS)
              .order("date", { ascending: false })
              .order("created_at", { ascending: false })
              .order("id", { ascending: false }),
          toTransaction
        );
      },
      listSince(day) {
        return pagedRows(
          () =>
            client
              .from("transactions")
              .select(TRANSACTION_COLUMNS)
              .gte("date", day)
              .order("date", { ascending: false })
              .order("created_at", { ascending: false })
              .order("id", { ascending: false }),
          toTransaction
        );
      },
      listRecurring() {
        return pagedRows(
          () =>
            client
              .from("transactions")
              .select(TRANSACTION_COLUMNS)
              .neq("recurrence", "once")
              .order("date", { ascending: false })
              .order("created_at", { ascending: false })
              .order("id", { ascending: false }),
          toTransaction
        );
      },
      listRecent(count) {
        return rows(
          client
            .from("transactions")
            .select(TRANSACTION_COLUMNS)
            .order("date", { ascending: false })
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .limit(count),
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
      addMany(userId, rows: TransactionFields[]) {
        // One statement, so Postgres saves all of the rows or none of them.
        return done(
          client.from("transactions").insert(rows.map((fields) => ({ user_id: userId, ...fields })))
        );
      },
      async update(userId, id, fields: TransactionFields) {
        // Without .select() a wrong id would report success against zero rows.
        const { data, error } = await client
          .from("transactions")
          // A one-off has nothing to end (transactions_ends_on_check).
          .update(fields.recurrence === "once" ? { ...fields, ends_on: null } : fields)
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
        // One PATCH URL carries every id, so send them in chunks.
        for (let i = 0; i < ids.length; i += 100) {
          const result = await done(
            client
              .from("transactions")
              .update({
                category_id: fields.category_id,
                merchant: fields.merchant,
                recurrence: fields.recurrence,
                ...(fields.recurrence === "once" ? { ends_on: null } : {}),
              })
              .in("id", ids.slice(i, i + 100))
              .eq("user_id", userId)
          );
          if (!result.ok) return result;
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
