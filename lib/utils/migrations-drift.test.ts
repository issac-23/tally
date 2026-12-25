/**
 * The app checks input before it writes (lib/utils/limits.ts, recurrence.ts)
 * and the database checks it again (supabase/migrations). They are the same
 * rules written twice, in two languages, and nothing but this test notices
 * when one side moves: raise a limit in the app and the database quietly
 * keeps the old one, so users hit a raw constraint error where the form said
 * yes.
 *
 * This reads the migration files and compares the numbers and lists in them
 * with the constants the app uses.
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { toStoreError } from "@/lib/store/supabase-store";
import { INCOME_RECURRENCE_OPTIONS } from "./income";
import {
  MAX_AMOUNT,
  MAX_BUDGETS,
  MAX_CATEGORIES,
  MAX_CATEGORY_NAME_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  MAX_INCOME_NAME_LENGTH,
  MAX_INCOME_SOURCES,
  MAX_MERCHANT_LENGTH,
  MAX_TRANSACTIONS,
} from "./limits";
import { RECURRENCE_OPTIONS } from "./recurrence";

const DIR = path.resolve(__dirname, "../../supabase/migrations");

/** A migration's SQL with its `--` comments removed, so a number in prose can't match. */
function migration(prefix: string): string {
  const file = readdirSync(DIR).find((name) => name.startsWith(prefix));
  if (!file) throw new Error(`no migration starting with ${prefix}`);
  return readFileSync(path.join(DIR, file), "utf8")
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
}

/** The first capture group of `pattern`, which must be there. */
function capture(sql: string, pattern: RegExp): string {
  const match = sql.match(pattern);
  if (!match) throw new Error(`migration no longer matches ${pattern}`);
  return match[1];
}

const sql008 = migration("008");

describe("migration 008 against lib/utils/limits.ts", () => {
  it("holds the same amount cap, which is what numeric(12, 2) can store", () => {
    // 10 integer digits and 2 decimals.
    expect(MAX_AMOUNT).toBe(10 ** 10 - 0.01);

    const range = capture(sql008, /transactions_amount_range\s+check \(amount > 0 and amount <= ([\d.]+)\)/);
    expect(Number(range)).toBe(MAX_AMOUNT);
    expect(Number(capture(sql008, /income_sources_amount_max\s+check \(amount <= ([\d.]+)\)/))).toBe(
      MAX_AMOUNT
    );
    expect(
      Number(
        capture(
          sql008,
          /profiles_savings_balance_range\s+check \(savings_balance >= 0 and savings_balance <= ([\d.]+)\)/
        )
      )
    ).toBe(MAX_AMOUNT);
  });

  it("holds the same text lengths", () => {
    const length = (column: string, constraint: string) =>
      Number(capture(sql008, new RegExp(`${constraint}\\s+check \\(char_length\\(${column}\\) <= (\\d+)\\)`)));

    expect(length("description", "transactions_description_length")).toBe(MAX_DESCRIPTION_LENGTH);
    expect(length("merchant", "transactions_merchant_length")).toBe(MAX_MERCHANT_LENGTH);
    expect(length("name", "income_sources_name_length")).toBe(MAX_INCOME_NAME_LENGTH);
  });

  it("lets a category name be at least as long as the app does", () => {
    // Deliberately not equal: the database's 50 is a backstop above the
    // app's 32, so the form can tighten without a migration. What must never
    // happen is the app accepting a name the database would turn down.
    const db = Number(
      capture(sql008, /categories_name_length\s+check \(char_length\(name\) <= (\d+)\)/)
    );
    expect(db).toBeGreaterThanOrEqual(MAX_CATEGORY_NAME_LENGTH);
  });

  it("holds the same per-user row caps", () => {
    const caps = new Map<string, number>();
    const trigger =
      /create trigger \w+\s+before insert on public\.(\w+)\s+for each row\s+execute function public\.enforce_row_cap\((\d+)\)/g;
    for (const [, table, cap] of sql008.matchAll(trigger)) caps.set(table, Number(cap));

    expect(Object.fromEntries(caps)).toEqual({
      transactions: MAX_TRANSACTIONS,
      income_sources: MAX_INCOME_SOURCES,
      categories: MAX_CATEGORIES,
    });
  });

  it("raises messages the store's error mapping still recognises", () => {
    const messages = Array.from(sql008.matchAll(/raise exception\s+'([^']+)'/g), (m) => m[1]);
    expect(messages).toHaveLength(2);

    // `%` placeholders are filled in by Postgres; the text before them is
    // what the mapping reads.
    const fill = ["transactions", "10000"];
    const rendered = messages.map((m) => {
      let i = 0;
      return m.replace(/%/g, () => fill[i++] ?? "%");
    });
    const kinds = rendered.map((message) =>
      toStoreError({ code: "23514", message }).kind
    );
    expect(kinds.sort()).toEqual(["category-unavailable", "row-limit"]);
  });
});

describe("migration 010 against lib/utils/limits.ts", () => {
  const sql010 = migration("010");

  it("holds the same amount cap and per-user row cap", () => {
    expect(
      Number(capture(sql010, /budgets_amount_range\s+check \(amount > 0 and amount <= ([\d.]+)\)/))
    ).toBe(MAX_AMOUNT);
    expect(
      Number(capture(sql010, /before insert on public\.budgets\s+for each row\s+execute function public\.enforce_row_cap\((\d+)\)/))
    ).toBe(MAX_BUDGETS);
  });

  it("caps rows above what one budget per usable category can reach", () => {
    // The upsert fires the insert trigger, so a cap at the real maximum would
    // refuse every edit once a user had a budget on every category.
    const presets = migration("002").match(/,\s*true\)/g)?.length ?? 0;
    expect(presets).toBeGreaterThan(0);
    expect(MAX_BUDGETS).toBeGreaterThan(presets + MAX_CATEGORIES);
  });

  it("reuses 008's guards rather than adding messages the store can't map", () => {
    expect(sql010).not.toMatch(/raise exception/);
    expect(sql010).toMatch(/execute function public\.enforce_category_ownership\(\)/);
  });
});

describe("migration 011 against validateIncomeInput", () => {
  const sql011 = migration("011");

  it("adds pay_on and refuses one outside starts_on..ends_on, as the validator does", () => {
    expect(sql011).toMatch(/alter table public\.income_sources\s+add column pay_on date;/);
    const check = capture(sql011, /income_sources_pay_on_in_range\s+check \(([\s\S]*?)\)\s+not valid;/);
    expect(check.replace(/\s+/g, " ")).toBe(
      "pay_on is null or ((ends_on is null or pay_on <= ends_on) and (starts_on is null or pay_on >= starts_on))"
    );
    expect(sql011).not.toMatch(/raise exception/);
  });
});

describe("migration 012 against validateIncomeInput", () => {
  it("bounds all three income dates from 1900, as the validator does", () => {
    const sql012 = migration("012");
    for (const column of ["starts_on", "ends_on", "pay_on"]) {
      expect(sql012).toContain(`${column} >= '1900-01-01'`);
    }
    expect(sql012).toMatch(/not valid;/);
  });
});

describe("migration 009 against the commitment-end rule", () => {
  it("adds ends_on and refuses one on a one-off or before the row's own date", () => {
    const sql009 = migration("009");
    expect(sql009).toMatch(/add column ends_on date/);
    const check = capture(sql009, /transactions_ends_on_check\s+check \(([\s\S]*?)\) not valid;/);
    // The memory store re-implements this check; this pins the SQL side.
    expect(check.replace(/\s+/g, " ")).toBe("ends_on is null or (recurrence <> 'once' and ends_on >= date)");
  });
});

describe("triggers the memory store re-implements", () => {
  /** "table:function" for each trigger across every migration. */
  function triggers(): string[] {
    const found: string[] = [];
    const pattern =
      /create trigger \w+\s+(?:before|after) [\w ]+ on (?:public|auth)\.(\w+)\s+(?:referencing new table as \w+\s+)?for each (?:row|statement)\s+execute (?:function|procedure) (?:public\.)?(\w+)\(/g;
    for (const file of readdirSync(DIR).filter((name) => /^\d{3}_.*\.sql$/.test(name))) {
      for (const [, table, fn] of migration(file.slice(0, 3)).matchAll(pattern)) found.push(`${table}:${fn}`);
    }
    return found.sort();
  }

  it("has exactly the triggers the app knows about", () => {
    // A new trigger is new behaviour the memory store would not have: add it
    // there (lib/store/memory-store.ts) and then here.
    expect(triggers()).toEqual(
      [
        "budgets:enforce_category_ownership",
        "budgets:enforce_row_cap",
        "budgets:set_updated_at",
        "categories:enforce_row_cap",
        "income_sources:enforce_row_cap",
        "income_sources:set_updated_at",
        "profiles:set_updated_at",
        "transactions:enforce_category_ownership",
        "transactions:enforce_row_cap",
        "transactions:enforce_row_cap_once",
        "users:handle_new_user",
      ]
    );
  });
});

describe("recurrence lists against lib/utils/recurrence.ts", () => {
  /** The values inside `recurrence in ( ... )` of a migration. */
  function recurrenceList(sql: string): string[] {
    const list = capture(sql, /recurrence in \(([^)]*)\)/);
    return Array.from(list.matchAll(/'([^']+)'/g), (m) => m[1]);
  }

  it("lets transactions repeat in every way the app offers", () => {
    expect(recurrenceList(migration("005"))).toEqual(RECURRENCE_OPTIONS.map((o) => o.value));
  });

  it("lets income repeat in every way the app offers", () => {
    expect(recurrenceList(migration("006"))).toEqual(INCOME_RECURRENCE_OPTIONS.map((o) => o.value));
  });
});

describe("migration 016 (import_transactions_chunk) against 008 and the app", () => {
  const sql016 = migration("016");
  const sql008 = migration("008");

  it("takes the lock enforce_row_cap takes, so imports and plain adds queue on one key", () => {
    // enforce_row_cap: pg_advisory_xact_lock(hashtext(tg_table_name), hashtext(new.user_id::text))
    expect(sql008).toMatch(/pg_advisory_xact_lock\(hashtext\(tg_table_name\), hashtext\(new\.user_id::text\)\)/);
    expect(sql016).toMatch(/pg_advisory_xact_lock\(hashtext\('transactions'\), hashtext\(p_user_id::text\)\)/);
  });

  it("runs as the caller with an empty search_path, so RLS and the triggers apply", () => {
    expect(sql016).toMatch(/security invoker/);
    expect(sql016).not.toMatch(/security definer/);
    expect(sql016).toMatch(/set search_path = ''/);
  });

  it("matches on every part of the app's expense key and counts only the user's rows", () => {
    for (const part of [
      "t.user_id = p_user_id",
      "t.date = v_date",
      "t.amount = v_amount",
      "t.category_id is not distinct from v_category",
      "coalesce(t.description, '')",
      "lower(btrim(",
      "t.recurrence = v_recur",
    ]) {
      expect(sql016).toContain(part);
    }
  });

  it("refuses a user id that is not the session's before it takes any lock", () => {
    const guard = sql016.indexOf("p_user_id is distinct from auth.uid()");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(sql016.indexOf("pg_advisory_xact_lock"));
  });

  it("is callable by signed-in users only", () => {
    expect(sql016).toMatch(/revoke execute on function public\.import_transactions_chunk\(uuid, jsonb\) from public, anon/);
    expect(sql016).toMatch(/grant execute on function public\.import_transactions_chunk\(uuid, jsonb\) to authenticated/);
  });
});

/*
 * 017 replaces 016's function and 008's transactions cap. Ways it could go
 * wrong: the cap moves, stops being enforced, or raises text the store can't
 * map; the lock differs from the other writers'; a part of the expense key, the
 * session check or the grants is lost in the rewrite.
 */
describe("migration 017 (one insert per import chunk) against 008, 016 and the app", () => {
  const sql017 = migration("017");

  it("swaps the per-row cap on transactions for one check per statement, at the same cap", () => {
    expect(sql017).toMatch(/drop trigger if exists transactions_row_cap on public\.transactions/);
    const cap = capture(
      sql017,
      /create trigger transactions_row_cap\s+after insert on public\.transactions\s+referencing new table as inserted\s+for each statement\s+execute function public\.enforce_row_cap_once\((\d+)\)/
    );
    expect(Number(cap)).toBe(MAX_TRANSACTIONS);
    // The rows are already in when it counts, so the cap itself is allowed.
    expect(sql017).toMatch(/if total > cap then/);
  });

  it("raises the message the store maps to row-limit", () => {
    const message = capture(sql017, /raise exception '(row limit reached[^']*)'/);
    expect(message).toBe(capture(migration("008"), /raise exception '(row limit reached[^']*)'/));
    expect(sql017).toMatch(/errcode = 'check_violation'/);
    expect(toStoreError({ code: "23514", message })).toEqual({ kind: "row-limit" });
  });

  it("takes the lock every other write of the user's expenses takes", () => {
    expect(sql017).toMatch(/pg_advisory_xact_lock\(hashtext\(tg_table_name\), hashtext\(owner::text\)\)/);
    expect(sql017).toMatch(/pg_advisory_xact_lock\(hashtext\('transactions'\), hashtext\(p_user_id::text\)\)/);
  });

  it("keeps 016's key, session check, caller rights and grants", () => {
    for (const part of [
      "t.user_id = p_user_id",
      "t.date = r.date",
      "t.amount = r.amount",
      "t.category_id is not distinct from r.category_id",
      "coalesce(t.description, '')",
      "lower(btrim(coalesce(t.merchant, ''), E' \\t\\n\\r'))",
      "t.recurrence = coalesce(r.recurrence, 'once')",
      "security invoker",
      "revoke execute on function public.import_transactions_chunk(uuid, jsonb) from public, anon",
      "grant execute on function public.import_transactions_chunk(uuid, jsonb) to authenticated",
    ]) {
      expect(sql017).toContain(part);
    }
    expect(sql017).not.toMatch(/security definer/);
    const guard = sql017.indexOf("p_user_id is distinct from auth.uid()");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(sql017.indexOf("hashtext('transactions')"));
  });
});

describe("the README's migration list", () => {
  it("names every migration, in order", () => {
    const readme = readFileSync(path.resolve(__dirname, "../../README.md"), "utf8");
    const listed = Array.from(readme.matchAll(/^\d+\. `(\d{3}_\w+\.sql)`/gm), (m) => m[1]);
    expect(listed).toEqual(readdirSync(DIR).filter((name) => name.endsWith(".sql")).sort());
  });
});
