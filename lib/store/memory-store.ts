/**
 * An in-memory store that behaves like the database behind the real one.
 *
 * It backs the dev fixtures, the public demo and the tests, and it holds
 * itself to the rules the migrations enforce, so a flow that works here
 * can't be one the real database would turn down:
 *
 *  - a category name is unique per user, compared exactly (not case-folded);
 *  - each user has at most MAX_TRANSACTIONS / MAX_INCOME_SOURCES /
 *    MAX_CATEGORIES rows, checked before anything else on an insert;
 *  - an expense or a budget can only use a preset or the writer's own
 *    category; deleting a category leaves its expenses uncategorised and
 *    deletes its budget;
 *  - one budget per category per user, and at most MAX_BUDGETS;
 *  - the amount, length, date-order and recurrence CHECKs;
 *  - a write for someone other than the signed-in user is refused, the way
 *    row-level security refuses it;
 *  - removing a row that isn't there succeeds, and a read that fails comes
 *    back as an error, the two things the old query emulation got wrong.
 *
 * Which of those is which constraint is written next to each check. The
 * numbers come from lib/utils/limits.ts, and migrations-drift.test.ts keeps
 * that file and the migrations in step, so this store follows the SQL by
 * way of it.
 */

import { newestFirst } from "@/lib/store/transaction-order";
import type { IncomeFields } from "@/lib/utils/income";
import { INCOME_RECURRENCE_OPTIONS } from "@/lib/utils/income";
import {
  MAX_AMOUNT,
  MAX_BUDGETS,
  MAX_CATEGORIES,
  MAX_DESCRIPTION_LENGTH,
  MAX_INCOME_NAME_LENGTH,
  MAX_INCOME_SOURCES,
  MAX_MERCHANT_LENGTH,
  MAX_TRANSACTIONS,
  roundToCents,
  textLength,
} from "@/lib/utils/limits";
import { sameExpenseKey } from "@/lib/utils/expense-key";
import { isRecurrence, seriesKey } from "@/lib/utils/recurrence";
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
  type StoreResult,
  type TransactionRecord,
} from "@/lib/store/types";

// ---------------------------------------------------------------- row shapes

export interface CategoryRow {
  id: string;
  user_id: string | null;
  name: string;
  color: string;
  icon: string;
  is_preset: boolean;
  created_at: string;
}

export interface TransactionRow {
  id: string;
  user_id: string;
  amount: number;
  description: string | null;
  merchant: string | null;
  category_id: string | null;
  date: string;
  recurrence: string;
  /** Absent reads as null, so seeds written before 009 still load. */
  ends_on?: string | null;
  created_at: string;
}

export interface IncomeSourceRow {
  id: string;
  user_id: string;
  name: string;
  amount: number;
  recurrence: string;
  starts_on: string | null;
  ends_on: string | null;
  /** Migration 011; rows from before it have none. */
  pay_on?: string | null;
  created_at: string;
}

export interface BudgetRow {
  id: string;
  user_id: string;
  category_id: string;
  amount: number;
  created_at: string;
}

// No monthly_salary: the app reads income from income_sources now.
export interface ProfileRow {
  id: string;
  savings_balance: number;
  onboarded: boolean;
}

/** Everything the store holds. Mutated in place, so callers can seed and inspect it. */
export interface MemoryData {
  /** Null models the sign-up trigger never having made a profile row. */
  profile: ProfileRow | null;
  categories: CategoryRow[];
  transactions: TransactionRow[];
  incomeSources: IncomeSourceRow[];
  /** Absent reads as none, so seeds written before 010 still load. */
  budgets?: BudgetRow[];
}

export interface MemoryOptions {
  /** The signed-in user. Reads are scoped to them and writes must be theirs. */
  viewerId: string;
  data: MemoryData;
  /** How every read fails, if it does. "throw" is a dropped connection. */
  failReads?: "error" | "throw";
  /** Every write fails. */
  failWrites?: boolean;
  /** Pretend latency in ms, so loading states can be seen. */
  latencyMs?: number;
}

const READ_FAILURE = {
  message: "Fixture mode: simulated database read failure.",
  code: "FX503",
};
const WRITE_FAILURE = {
  message: "Fixture mode: simulated database failure.",
  code: "FX500",
};

let sequence = 0;
let lastCreated = 0;

/** Zero-padded so string order is creation order, for the id tie-break. */
const transactionId = () => `mem-tx-${String(++sequence).padStart(9, "0")}`;

/** Strictly increasing per statement; one batch shares one, as now() is the transaction start. */
function createdNow(): string {
  lastCreated = Math.max(Date.now(), lastCreated + 1);
  return new Date(lastCreated).toISOString();
}

function failed(cause: unknown): StoreResult<never> {
  return storeFailed({ kind: "failed", cause });
}

function violates(constraint: string): StoreResult<never> {
  return failed({
    code: "23514",
    message: `new row violates check constraint "${constraint}"`,
  });
}

/** numeric(_, 2) rounds what it is given. */
const cents = roundToCents;

function byName(a: { name: string }, b: { name: string }): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

export function createMemoryStore(options: MemoryOptions): Store {
  const { viewerId, data } = options;

  async function pause(): Promise<void> {
    if (options.latencyMs) {
      await new Promise((resolve) => setTimeout(resolve, options.latencyMs));
    }
  }

  /** Run a read. Faults come first, as they would from a database that is down. */
  async function read<T>(run: () => T): Promise<StoreResult<T>> {
    await pause();
    if (options.failReads === "throw") {
      throw new Error("[tally fixtures] simulated database failure on read");
    }
    if (options.failReads === "error") return failed(READ_FAILURE);
    return stored(run());
  }

  /** Run a write for `userId`. Returns the store error to report, or the value. */
  async function write<T>(
    userId: string,
    run: () => StoreResult<T>
  ): Promise<StoreResult<T>> {
    await pause();
    if (options.failWrites) return failed(WRITE_FAILURE);
    // Row-level security: the insert/update policies need auth.uid() = user_id.
    if (userId !== viewerId) {
      return failed({ code: "42501", message: "new row violates row-level security policy" });
    }
    return run();
  }

  // What the signed-in user can see of the categories table (RLS).
  const visibleCategory = (c: CategoryRow) => c.is_preset || c.user_id === viewerId;

  function categoryRecord(c: CategoryRow): CategoryRecord {
    return {
      id: c.id,
      user_id: c.user_id,
      name: c.name,
      icon: c.icon,
      color: c.color,
      is_preset: c.is_preset,
    };
  }

  /** A joined category. The embed goes through RLS too: one the viewer can't see is null. */
  function categoryRef(id: string | null): CategoryRef | null {
    const category = data.categories.find((c) => c.id === id);
    return category && visibleCategory(category)
      ? { id: category.id, name: category.name, icon: category.icon, color: category.color }
      : null;
  }

  function transactionRecord(t: TransactionRow): TransactionRecord {
    return {
      id: t.id,
      amount: t.amount,
      description: t.description,
      merchant: t.merchant,
      date: t.date,
      recurrence: t.recurrence,
      ends_on: t.ends_on ?? null,
      category_id: t.category_id,
      category: categoryRef(t.category_id),
    };
  }

  const budgetRows = (): BudgetRow[] => (data.budgets ??= []);

  function budgetRecord(b: BudgetRow): BudgetRecord {
    return { id: b.id, category_id: b.category_id, amount: b.amount, category: categoryRef(b.category_id) };
  }

  /** Every row is checked as add would check it before any is kept: one insert statement saves all of its rows or none. */
  function insertAll(userId: string, rows: TransactionFields[]): StoreResult<void> {
    const count = mine(data.transactions).length;
    for (const [i, fields] of rows.entries()) {
      if (!categoryUsable(userId, fields.category_id)) {
        return storeFailed({ kind: "category-unavailable" });
      }
      if (count + i >= MAX_TRANSACTIONS) return rowLimit();
      const bad = transactionViolation(fields);
      if (bad) return bad;
    }
    const created_at = createdNow();
    for (const fields of rows) {
      data.transactions.push({
        id: transactionId(),
        user_id: userId,
        ...fields,
        amount: cents(fields.amount),
        created_at,
      });
    }
    return stored(undefined);
  }

  const mine = <T extends { user_id: string }>(rows: T[]) =>
    rows.filter((row) => row.user_id === viewerId);

  /** transactions_ and budgets_category_ownership: a preset, or one of the writer's own. */
  function categoryUsable(userId: string, categoryId: string | null): boolean {
    if (categoryId === null) return true;
    const category = data.categories.find((c) => c.id === categoryId);
    return !!category && visibleCategory(category) && (category.is_preset || category.user_id === userId);
  }

  /** transactions_amount_range, _description_length, _merchant_length and 005's recurrence. */
  function transactionViolation(f: TransactionFields): StoreResult<never> | null {
    if (!(f.amount > 0 && f.amount <= MAX_AMOUNT)) return violates("transactions_amount_range");
    if (f.description !== null && textLength(f.description) > MAX_DESCRIPTION_LENGTH) {
      return violates("transactions_description_length");
    }
    if (f.merchant !== null && textLength(f.merchant) > MAX_MERCHANT_LENGTH) {
      return violates("transactions_merchant_length");
    }
    if (!isRecurrence(f.recurrence)) return violates("transactions_recurrence_check");
    return null;
  }

  function incomeViolation(f: IncomeFields): StoreResult<never> | null {
    if (!(f.amount > 0)) return violates("income_sources_amount_check");
    if (f.amount > MAX_AMOUNT) return violates("income_sources_amount_max");
    if (textLength(f.name) > MAX_INCOME_NAME_LENGTH) return violates("income_sources_name_length");
    if (!INCOME_RECURRENCE_OPTIONS.some((o) => o.value === f.recurrence)) {
      return violates("income_sources_recurrence_check");
    }
    if (f.starts_on && f.ends_on && f.ends_on < f.starts_on) {
      return violates("income_sources_dates_ordered");
    }
    if (f.pay_on && ((f.ends_on && f.pay_on > f.ends_on) || (f.starts_on && f.pay_on < f.starts_on))) {
      return violates("income_sources_pay_on_in_range");
    }
    return null;
  }

  const savingsViolation = (savings: number) =>
    savings >= 0 && savings <= MAX_AMOUNT ? null : violates("profiles_savings_balance_range");

  const rowLimit = (): StoreResult<never> => storeFailed({ kind: "row-limit" });

  return {
    profiles: {
      get: (userId) =>
        read((): ProfileRecord | null => {
          const profile = data.profile;
          if (!profile || profile.id !== viewerId || profile.id !== userId) return null;
          return { savings_balance: profile.savings_balance, onboarded: profile.onboarded };
        }),

      setSavings: (userId, savings) =>
        write(userId, () => {
          const bad = savingsViolation(savings);
          if (bad) return bad;
          // Like an UPDATE: a missing row is zero rows changed, not an error.
          if (data.profile && data.profile.id === userId) {
            data.profile.savings_balance = cents(savings);
          }
          return stored(undefined);
        }),

      markOnboarded: (userId, savings) =>
        write(userId, () => {
          const bad = savingsViolation(savings);
          if (bad) return bad;
          const profile = data.profile;
          if (!profile || profile.id !== userId || profile.onboarded) return stored(false);
          profile.savings_balance = cents(savings);
          profile.onboarded = true;
          return stored(true);
        }),

      unmarkOnboarded: (userId) =>
        write(userId, () => {
          if (data.profile && data.profile.id === userId) data.profile.onboarded = false;
          return stored(undefined);
        }),

      createOnboarded: (userId, savings) =>
        write(userId, () => {
          const bad = savingsViolation(savings);
          if (bad) return bad;
          // The primary key is the user id.
          if (data.profile && data.profile.id === userId) {
            return storeFailed({ kind: "duplicate" });
          }
          data.profile = { id: userId, savings_balance: cents(savings), onboarded: true };
          return stored(undefined);
        }),
    },

    incomeSources: {
      list: () =>
        read((): IncomeSourceRecord[] =>
          mine(data.incomeSources)
            .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0))
            .map((s) => ({
              id: s.id,
              name: s.name,
              amount: s.amount,
              recurrence: s.recurrence,
              starts_on: s.starts_on,
              ends_on: s.ends_on,
              pay_on: s.pay_on ?? null,
              created_at: s.created_at,
            }))
        ),

      add: (userId, fields) =>
        write(userId, () => {
          // The row-cap trigger runs before the CHECKs.
          if (mine(data.incomeSources).length >= MAX_INCOME_SOURCES) return rowLimit();
          const bad = incomeViolation(fields);
          if (bad) return bad;
          data.incomeSources.push({
            id: `mem-inc-${++sequence}`,
            user_id: userId,
            ...fields,
            amount: cents(fields.amount),
            created_at: createdNow(),
          });
          return stored(undefined);
        }),

      remove: (userId, id) =>
        write(userId, () => {
          data.incomeSources = data.incomeSources.filter(
            (s) => !(s.id === id && s.user_id === userId)
          );
          return stored(undefined);
        }),
    },

    categories: {
      listVisible: () =>
        read(() =>
          data.categories
            .filter(visibleCategory)
            .sort((a, b) =>
              a.is_preset !== b.is_preset ? (a.is_preset ? -1 : 1) : byName(a, b)
            )
            .map(categoryRecord)
        ),

      listCustom: (userId) =>
        read(() =>
          data.categories
            .filter((c) => !c.is_preset && c.user_id === userId && visibleCategory(c))
            .sort(byName)
            .map(categoryRecord)
        ),

      find: (id) =>
        read(() => {
          const category = data.categories.find((c) => c.id === id);
          return category && visibleCategory(category) ? categoryRecord(category) : null;
        }),

      add: (userId, fields) =>
        write(userId, () => {
          if (data.categories.filter((c) => c.user_id === userId).length >= MAX_CATEGORIES) {
            return rowLimit();
          }
          // categories_name_length is a looser backstop than the app's 32.
          if (textLength(fields.name) > 50) return violates("categories_name_length");
          // unique (user_id, lower(name)), migration 014.
          if (
            data.categories.some(
              (c) => c.user_id === userId && c.name.toLowerCase() === fields.name.toLowerCase()
            )
          ) {
            return storeFailed({ kind: "duplicate" });
          }
          data.categories.push({
            id: `mem-cat-${++sequence}`,
            user_id: userId,
            name: fields.name,
            color: fields.color,
            icon: "tag",
            is_preset: false,
            created_at: createdNow(),
          });
          return stored(undefined);
        }),

      remove: (userId, id) =>
        write(userId, () => {
          data.categories = data.categories.filter(
            (c) => !(c.id === id && c.user_id === userId && !c.is_preset)
          );
          // ON DELETE SET NULL on transactions.category_id.
          const live = new Set(data.categories.map((c) => c.id));
          for (const t of data.transactions) {
            if (t.category_id && !live.has(t.category_id)) t.category_id = null;
          }
          // ON DELETE CASCADE on budgets.category_id.
          data.budgets = budgetRows().filter((b) => live.has(b.category_id));
          return stored(undefined);
        }),
    },

    budgets: {
      list: () =>
        read(() =>
          mine(budgetRows())
            .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0))
            .map(budgetRecord)
        ),

      set: (userId, categoryId, amount) =>
        write(userId, () => {
          // Triggers fire in name order: ownership, then the row cap, then the
          // CHECK. The upsert fires the insert trigger even when it updates,
          // so the cap is checked on every set (see migration 010).
          if (!categoryUsable(userId, categoryId)) {
            return storeFailed({ kind: "category-unavailable" });
          }
          const rows = mine(budgetRows());
          if (rows.length >= MAX_BUDGETS) return rowLimit();
          // numeric(12, 2) rounds the value before the CHECK sees it.
          const value = cents(amount);
          if (!(value > 0 && value <= MAX_AMOUNT)) return violates("budgets_amount_range");
          // unique (user_id, category_id): on conflict, update the amount.
          const existing = rows.find((b) => b.category_id === categoryId);
          if (existing) {
            existing.amount = value;
          } else {
            budgetRows().push({
              id: `mem-bud-${++sequence}`,
              user_id: userId,
              category_id: categoryId,
              amount: value,
              created_at: createdNow(),
            });
          }
          return stored(undefined);
        }),

      remove: (userId, categoryId) =>
        write(userId, () => {
          data.budgets = budgetRows().filter(
            (b) => !(b.category_id === categoryId && b.user_id === userId)
          );
          return stored(undefined);
        }),
    },

    transactions: {
      listAll: () =>
        read(() => mine(data.transactions).sort(newestFirst).map(transactionRecord)),

      listSince: (day) =>
        read(() =>
          mine(data.transactions)
            .filter((t) => t.date >= day)
            .sort(newestFirst)
            .map(transactionRecord)
        ),

      listRecurring: () =>
        read(() =>
          mine(data.transactions)
            .filter((t) => t.recurrence !== "once")
            .sort(newestFirst)
            .map(transactionRecord)
        ),

      listSeries: (of) =>
        read(() => {
          const keys = new Set(of.map(seriesKey));
          return mine(data.transactions)
            .filter((t) => t.recurrence !== "once")
            .sort(newestFirst)
            .map(transactionRecord)
            .filter((t) => keys.has(seriesKey(t)));
        }),

      listRecent: (count) =>
        read(() =>
          mine(data.transactions).sort(newestFirst).slice(0, count).map(transactionRecord)
        ),

      get: (userId, id) =>
        read(() => {
          const row = mine(data.transactions).find((t) => t.id === id && t.user_id === userId);
          return row ? transactionRecord(row) : null;
        }),

      add: (userId, fields) =>
        write(userId, () => {
          // Triggers fire in name order: ownership, then the row cap, then CHECKs.
          if (!categoryUsable(userId, fields.category_id)) {
            return storeFailed({ kind: "category-unavailable" });
          }
          if (mine(data.transactions).length >= MAX_TRANSACTIONS) return rowLimit();
          const bad = transactionViolation(fields);
          if (bad) return bad;
          data.transactions.push({
            id: transactionId(),
            user_id: userId,
            ...fields,
            amount: cents(fields.amount),
            created_at: createdNow(),
          });
          return stored(undefined);
        }),

      addMany: (userId, rows) => write(userId, () => insertAll(userId, rows)),

      // One synchronous step, as the database function is one locked step: the
      // count and the insert can't be split by another request.
      addMissing: (userId, rows) =>
        write(userId, () => {
          const held = new Map<string, number>();
          for (const t of mine(data.transactions)) {
            const key = sameExpenseKey(transactionRecord(t));
            held.set(key, (held.get(key) ?? 0) + 1);
          }
          const fresh: TransactionFields[] = [];
          for (const { fields, target } of rows) {
            const key = sameExpenseKey(fields);
            if ((held.get(key) ?? 0) >= target) continue;
            held.set(key, (held.get(key) ?? 0) + 1);
            fresh.push(fields);
          }
          const result = insertAll(userId, fresh);
          return result.ok ? stored({ added: fresh.length, skipped: rows.length - fresh.length }) : result;
        }),

      update: (userId, id, fields, clearEnd) =>
        write(userId, () => {
          const row = data.transactions.find((t) => t.id === id && t.user_id === userId);
          if (!row) return stored(false);
          // Nothing new to check unless the category changed.
          if (
            fields.category_id !== row.category_id &&
            !categoryUsable(userId, fields.category_id)
          ) {
            return storeFailed({ kind: "category-unavailable" });
          }
          const bad = transactionViolation(fields);
          if (bad) return bad;
          const endsOn = fields.recurrence === "once" || clearEnd ? null : (row.ends_on ?? null);
          if (endsOn !== null && endsOn < fields.date) return violates("transactions_ends_on_check");
          Object.assign(row, fields, { amount: cents(fields.amount) });
          row.ends_on = endsOn;
          return stored(true);
        }),

      setEndsOn: (userId, id, day) =>
        write(userId, () => {
          const row = data.transactions.find((t) => t.id === id && t.user_id === userId);
          if (!row) return stored(false);
          // transactions_ends_on_check.
          if (day !== null && (row.recurrence === "once" || day < row.date)) {
            return violates("transactions_ends_on_check");
          }
          row.ends_on = day;
          return stored(true);
        }),

      retag: (userId, ids, fields) =>
        write(userId, () => {
          if (!categoryUsable(userId, fields.category_id)) {
            return storeFailed({ kind: "category-unavailable" });
          }
          const wanted = new Set(ids);
          const rows = data.transactions.filter((t) => wanted.has(t.id) && t.user_id === userId);
          for (const t of rows) {
            // Only these three, as the Supabase store does: older rows keep their own date and amount.
            t.category_id = fields.category_id;
            t.merchant = fields.merchant;
            t.recurrence = fields.recurrence;
            // A one-off has nothing to end (transactions_ends_on_check).
            if (fields.recurrence === "once") t.ends_on = null;
          }
          return stored(undefined);
        }),

      remove: (userId, id) =>
        write(userId, () => {
          data.transactions = data.transactions.filter(
            (t) => !(t.id === id && t.user_id === userId)
          );
          return stored(undefined);
        }),
    },
  };
}
