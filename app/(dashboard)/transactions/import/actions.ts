"use server";

import { runWrite } from "@/lib/entities/run-write";
import {
  importTransactions,
  previewTransactionImport,
  type ImportPreview,
  type ImportResult,
} from "@/lib/entities/transaction-import";
import { fail, NOT_SIGNED_IN, ok, PAGES } from "@/lib/entities/write";
import { resolveSession } from "@/lib/session";

// Thin adapters over lib/entities/transaction-import; see settings/actions.ts.
//
// The text is the file as read in the browser. Next caps an action's request
// body at 1MB by default; the import's own cap (MAX_IMPORT_BYTES, 512KB) is
// checked again in the entity, and leaves room for the JSON escaping of quotes
// and line breaks on the way here.

const NOT_TEXT = "That file couldn't be read as text.";

export async function previewImportAction(text: string): Promise<ImportPreview> {
  if (typeof text !== "string") return { ok: false, error: NOT_TEXT };
  // A read, so the demo previews like anyone else; only the import is refused.
  const session = await resolveSession();
  if (session.kind === "anonymous") return { ok: false, error: NOT_SIGNED_IN };
  return previewTransactionImport(session.store, session.user.id, text);
}

export async function importAction(text: string): Promise<ImportResult> {
  const nothing = { ok: false, added: 0, duplicates: 0, rejected: [] };
  if (typeof text !== "string") return { ...nothing, error: NOT_TEXT };

  const result = await runWrite(async (store, userId) => {
    const outcome = await importTransactions(store, userId, text);
    // A partial import still changed the pages.
    return outcome.ok || outcome.added > 0
      ? { ...ok(PAGES.dashboard, PAGES.transactions), data: outcome }
      : { ...fail(outcome.error ?? ""), data: outcome };
  });
  return result.data ?? { ...nothing, error: result.ok ? undefined : result.error };
}
