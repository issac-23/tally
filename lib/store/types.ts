/**
 * The store: every read and write the app makes, as one interface.
 *
 * The domain modules (the financial picture, the entity writes) and the
 * pages used to talk to Supabase's query builder directly, so the dev
 * fixtures had to impersonate PostgREST: parse `category:categories(...)`
 * out of a select string, mimic its error codes, answer `.eq().gte().order()`.
 * That emulation was the seam, and it was the wrong shape: the fixture could
 * only be as faithful as the part of PostgREST it re-implemented, and it
 * drifted.
 *
 * The seam now sits here. There are two adapters. The Supabase adapter
 * (supabase-store.ts) speaks PostgREST and turns Postgres' answers into the
 * results below. The in-memory adapter (lib/store/memory-store.ts) is a plain
 * store that enforces the same rules the migrations do, and backs the dev
 * fixtures, the public demo and the tests. Neither leaks into the callers: a duplicate name is
 * `{ kind: "duplicate" }`, not a code to look up.
 *
 * Row-level security scopes every read to the signed-in user, so reads take
 * no user id; writes name the user, as the explicit filters always did.
 */

import type { IncomeFields, IncomeSource } from "@/lib/utils/income";
import type { TransactionFields } from "@/lib/utils/transaction-input";

export interface CategoryRef {
  id: string;
  name: string;
  icon: string;
  color: string;
}

export interface CategoryRecord extends CategoryRef {
  /** Null for a preset. */
  user_id: string | null;
  is_preset: boolean;
}

/** An income source, with when it was added (the upcoming list's fallback pay day). */
export interface IncomeSourceRecord extends IncomeSource {
  created_at: string;
}

/** An expense, with its category joined on. */
export interface TransactionRecord {
  id: string;
  amount: number;
  description: string | null;
  merchant: string | null;
  date: string; // YYYY-MM-DD
  recurrence: string;
  /** Set on a series' newest row once the commitment has been stopped. */
  ends_on: string | null;
  category_id: string | null;
  category: CategoryRef | null;
}

/** What names a series: a stored row or the fields of one about to be. */
export type SeriesOf = Pick<TransactionRecord, "recurrence" | "category_id" | "merchant">;

/** A monthly cap on one category's spending, with the category joined on. */
export interface BudgetRecord {
  id: string;
  category_id: string;
  amount: number;
  category: CategoryRef | null;
}

export interface ProfileRecord {
  savings_balance: number;
  onboarded: boolean;
}

/** Why a store call failed, in the store's terms and not Postgres'. */
export type StoreError =
  /** A unique constraint: a category name twice, a second profile row. */
  | { kind: "duplicate" }
  /** The per-user row cap on that table (migration 008). */
  | { kind: "row-limit" }
  /** An expense filed under a category its owner may not use (migration 008). */
  | { kind: "category-unavailable" }
  /** The store is the public demo's, and nothing written to it is kept. */
  | { kind: "read-only" }
  /** The write needs a column whose migration hasn't been applied yet. */
  | { kind: "not-migrated" }
  /** Anything else: a dropped connection, RLS, a CHECK constraint. Not for users. */
  | { kind: "failed"; cause: unknown };

export type StoreResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: StoreError };

/** A row for addMissing and how many expenses with its key the user should hold once it is in. */
export interface MissingRow {
  fields: TransactionFields;
  target: number;
}

export interface Store {
  profiles: {
    /** Null when the user has no profile row. */
    get(userId: string): Promise<StoreResult<ProfileRecord | null>>;
    setSavings(userId: string, savings: number): Promise<StoreResult<void>>;
    /**
     * Set the balance and flip `onboarded`, but only if it isn't already set,
     * as one conditional update so two parallel calls can't both win. True
     * when this call was the one that flipped it.
     */
    markOnboarded(userId: string, savings: number): Promise<StoreResult<boolean>>;
    /** Undo `markOnboarded` when the rest of onboarding failed, so a retry starts clean. */
    unmarkOnboarded(userId: string): Promise<StoreResult<void>>;
    /** Insert an onboarded profile. A `duplicate` means one already exists. */
    createOnboarded(userId: string, savings: number): Promise<StoreResult<void>>;
  };

  incomeSources: {
    /** Every source, oldest first. */
    list(): Promise<StoreResult<IncomeSourceRecord[]>>;
    add(userId: string, fields: IncomeFields): Promise<StoreResult<void>>;
    /** Removing a source that isn't there is not an error. */
    remove(userId: string, id: string): Promise<StoreResult<void>>;
  };

  budgets: {
    /**
     * Every budget, oldest first. Null when the budgets table doesn't exist
     * yet (migration 010 not applied), which callers treat as "no budgets
     * feature" rather than as a failed read.
     */
    list(): Promise<StoreResult<BudgetRecord[] | null>>;
    /** Insert, or change the amount of the one already on that category. */
    set(userId: string, categoryId: string, amount: number): Promise<StoreResult<void>>;
    /** Removing a budget that isn't there is not an error. */
    remove(userId: string, categoryId: string): Promise<StoreResult<void>>;
  };

  categories: {
    /** Presets and the user's own, presets first, then by name. */
    listVisible(): Promise<StoreResult<CategoryRecord[]>>;
    /** Only the user's own, by name. */
    listCustom(userId: string): Promise<StoreResult<CategoryRecord[]>>;
    find(id: string): Promise<StoreResult<CategoryRecord | null>>;
    add(
      userId: string,
      fields: { name: string; color: string }
    ): Promise<StoreResult<void>>;
    /** Custom categories only; expenses in it fall back to uncategorised and its budget goes. */
    remove(userId: string, id: string): Promise<StoreResult<void>>;
  };

  transactions: {
    /** Newest first. */
    listAll(): Promise<StoreResult<TransactionRecord[]>>;
    /** Dated on or after `day`, in no particular order. */
    listSince(day: string): Promise<StoreResult<TransactionRecord[]>>;
    /** Every standing commitment, however long ago it was logged, newest first. */
    listRecurring(): Promise<StoreResult<TransactionRecord[]>>;
    /**
     * The rows of each series `of` names (lib/utils/recurrence.ts seriesKey),
     * in one list ordered as listRecurring is: only those rows of it.
     */
    listSeries(of: SeriesOf[]): Promise<StoreResult<TransactionRecord[]>>;
    listRecent(count: number): Promise<StoreResult<TransactionRecord[]>>;
    get(userId: string, id: string): Promise<StoreResult<TransactionRecord | null>>;
    add(userId: string, fields: TransactionFields): Promise<StoreResult<void>>;
    /** All of the rows in one write, or none of them when it fails. */
    addMany(userId: string, rows: TransactionFields[]): Promise<StoreResult<void>>;
    /**
     * The import's insert. In one step that no other write of the user's can
     * interleave with, each row is stored only while the user holds fewer
     * than its `target` expenses with the same key (lib/utils/expense-key.ts);
     * rows after that are skipped. A rejected row fails the chunk and stores
     * none of it, as addMany does.
     */
    addMissing(userId: string, rows: MissingRow[]): Promise<StoreResult<{ added: number; skipped: number }>>;
    /** False when no expense of the user's has that id. */
    update(
      userId: string,
      id: string,
      fields: TransactionFields,
      /** Drop the row's end date in the same write: a date after it resumes the series. */
      clearEnd?: boolean
    ): Promise<StoreResult<boolean>>;
    /** Removing an expense that isn't there is not an error. */
    remove(userId: string, id: string): Promise<StoreResult<void>>;
    /**
     * Stop (a day) or resume (null) a recurring expense. False when no
     * expense of the user's has that id. Which rows to write is
     * lib/entities/series.ts's call.
     */
    setEndsOn(
      userId: string,
      id: string,
      day: string | null
    ): Promise<StoreResult<boolean>>;
    /**
     * Give every listed expense of the user's the same category, merchant and
     * recurrence, so a series stays one series after its newest row is edited.
     */
    retag(
      userId: string,
      ids: string[],
      fields: Pick<TransactionFields, "category_id" | "merchant" | "recurrence">
    ): Promise<StoreResult<void>>;
  };
}

export function stored<T>(value: T): StoreResult<T> {
  return { ok: true, value };
}

export function storeFailed(error: StoreError): StoreResult<never> {
  return { ok: false, error };
}

/** What to log for a store error: the underlying cause when there is one. */
export function storeCause(error: StoreError): unknown {
  return error.kind === "failed" ? error.cause : error;
}

/**
 * The value, or throw. For a page, where a failed read goes to the error
 * boundary and not to an empty state that looks like real data.
 */
export function orThrow<T>(result: StoreResult<T>): T {
  if (result.ok) return result.value;
  const { error } = result;
  throw new Error(
    error.kind === "failed" ? "A database read failed." : `A database read failed: ${error.kind}.`,
    { cause: error.kind === "failed" ? storeCause(error) : undefined }
  );
}
