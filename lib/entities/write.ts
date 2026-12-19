/**
 * What every entity write module shares: the shape of a result, the pages a
 * change has to refresh, and the one place a store error becomes a message.
 *
 * Each entity (transaction, income source, category, profile) has a module
 * that owns its writes end to end: validate, write, map the store's answer,
 * and say which pages the change touches. The server actions are adapters
 * over them and don't repeat any of it. The modules take the store and the
 * user id as arguments, so they run against the in-memory store in tests
 * without mocking the session or `next/cache`.
 */

import { storeCause, type Store, type StoreError } from "@/lib/store/types";
import { CATEGORY_UNAVAILABLE_MESSAGE } from "./category-access";
import { logAndFail } from "@/lib/utils/errors";

export type { Store };

/**
 * A page a write makes stale. `path` is a route as `revalidatePath` takes
 * it; a dynamic segment is named by its pattern with `type: "page"`.
 */
export interface Refresh {
  path: string;
  type?: "page" | "layout";
}

/** `data` is an optional payload a write hands back to its action, win or lose. */
export type WriteResult<T = never> =
  | { ok: true; refresh: Refresh[]; data?: T }
  // `refresh` is for a failure that still changed something, so those pages must reload.
  | { ok: false; error: string; refresh?: Refresh[]; data?: T };

export const NOT_SIGNED_IN = "You're not signed in.";

/** What the demo says to any change, since it keeps none. */
export const DEMO_READ_ONLY = "This is a demo, so changes aren't saved.";

/** Where the data each page draws on comes from, in one place. */
export const PAGES = {
  dashboard: { path: "/dashboard" },
  transactions: { path: "/transactions" },
  newTransaction: { path: "/transactions/new" },
  // The edit form lists categories and shows the row being edited.
  editTransaction: { path: "/transactions/[id]/edit", type: "page" },
  settings: { path: "/settings" },
} as const satisfies Record<string, Refresh>;

export function ok(...refresh: Refresh[]): WriteResult {
  return { ok: true, refresh };
}

export function fail(error: string, ...refresh: Refresh[]): WriteResult {
  return refresh.length ? { ok: false, error, refresh } : { ok: false, error };
}

/** What an entity says when the store turns a write down for a known reason. */
export interface WriteMessages {
  /** A unique constraint failed. */
  duplicate?: string;
  /** The per-user row cap was hit. */
  rowLimit?: string;
  /** The database is behind the app (a migration not applied yet). */
  notMigrated?: string;
}

/**
 * Turn a store error into a result: a rejection the user can act on becomes
 * its message, anything else is logged for the server log and reported as the
 * generic one.
 */
export function failStore(
  action: string,
  error: StoreError,
  messages: WriteMessages = {}
): WriteResult {
  if (error.kind === "duplicate" && messages.duplicate) return fail(messages.duplicate);
  if (error.kind === "row-limit" && messages.rowLimit) return fail(messages.rowLimit);
  if (error.kind === "not-migrated" && messages.notMigrated) return fail(messages.notMigrated);
  if (error.kind === "category-unavailable") return fail(CATEGORY_UNAVAILABLE_MESSAGE);
  if (error.kind === "read-only") return fail(DEMO_READ_ONLY);
  return { ok: false, ...logAndFail(action, storeCause(error)) };
}

/** Log a store error and carry on: the write that hit it still counts as done (log, don't fail). */
export function logStoreError(action: string, error: StoreError): void {
  logAndFail(action, storeCause(error));
}
