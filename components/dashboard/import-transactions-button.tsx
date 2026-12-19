"use client";

import { useEffect, useRef, useState } from "react";
import { Upload } from "lucide-react";
import {
  importAction,
  previewImportAction,
} from "@/app/(dashboard)/transactions/import/actions";
import type {
  ImportPreview,
  ImportResult,
} from "@/lib/entities/transaction-import";
import { IMPORT_TOO_BIG, MAX_IMPORT_BYTES } from "@/lib/utils/csv-import";
import { formatCurrency } from "@/lib/utils/format";

const GENERIC = "Couldn't import that file. Try a smaller one.";
const MAX_REJECTED_SHOWN = 50;

type Ready = Extract<ImportPreview, { ok: true }>;

// What the dialog shows. "reading" covers the preview call; "importing" keeps
// the preview on screen with its buttons disabled.
type View =
  | { kind: "closed" }
  | { kind: "reading" }
  | { kind: "error"; message: string }
  | { kind: "preview"; text: string; preview: Ready; importing: boolean }
  | { kind: "done"; result: ImportResult };

const buttonClass =
  "touch-target inline-flex w-full items-center justify-center gap-2 rounded border px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto";
const plainClass = `${buttonClass} border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] text-[var(--color-foreground)] hover:bg-[var(--color-surface)]`;
const primaryClass = `${buttonClass} border-[var(--color-brand)] bg-[var(--color-brand)] text-[var(--color-on-brand)] hover:opacity-90`;

export function ImportTransactionsButton() {
  const [view, setView] = useState<View>({ kind: "closed" });
  const fileRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const importingRef = useRef(false);

  // A native modal gives the focus trap and Escape for free.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (view.kind !== "closed" && !dialog.open) dialog.showModal();
    if (view.kind === "closed" && dialog.open) dialog.close();
  }, [view.kind]);

  function close() {
    setView({ kind: "closed" });
    // Lets the same file be chosen again.
    if (fileRef.current) fileRef.current.value = "";
  }

  async function handleFile(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      setView({ kind: "error", message: IMPORT_TOO_BIG });
      return;
    }
    setView({ kind: "reading" });
    try {
      const text = await file.text();
      const preview = await previewImportAction(text);
      setView(
        preview.ok
          ? { kind: "preview", text, preview, importing: false }
          : { kind: "error", message: preview.error }
      );
    } catch {
      setView({ kind: "error", message: GENERIC });
    }
  }

  async function handleConfirm() {
    // The ref flips synchronously; `view` only updates on the next render, so
    // a fast double click would otherwise send the file twice.
    if (view.kind !== "preview" || importingRef.current) return;
    importingRef.current = true;
    const { text, preview } = view;
    setView({ kind: "preview", text, preview, importing: true });
    try {
      // "done" drops the preview, so the same file can't be sent again
      // without choosing it again.
      setView({ kind: "done", result: await importAction(text) });
    } catch {
      // The request may have died after some rows were saved.
      setView({
        kind: "error",
        message:
          "The import didn't finish and some rows may already be saved. Reload the page, then import the same file again: rows already added are skipped.",
      });
    } finally {
      importingRef.current = false;
    }
  }

  return (
    <>
      <input
        ref={fileRef}
        type="file"
        accept=".csv,text/csv"
        aria-label="Choose a CSV file to import"
        className="hidden"
        onChange={(e) => handleFile(e.target.files?.[0])}
      />
      <button
        type="button"
        onClick={() => fileRef.current?.click()}
        className={plainClass}
      >
        <Upload size={16} aria-hidden />
        Import CSV
      </button>

      <dialog
        ref={dialogRef}
        aria-labelledby="import-title"
        // Escape must not hide a running import: its result would never be shown.
        onCancel={(e) => {
          if (view.kind === "reading" || (view.kind === "preview" && view.importing)) {
            e.preventDefault();
          }
        }}
        onClose={() => view.kind !== "closed" && close()}
        className="m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded border border-[var(--color-border)] bg-[var(--color-surface-raised)] p-5 text-[var(--color-foreground)] backdrop:bg-black/40"
      >
        <h2 id="import-title" className="mb-3 text-base font-semibold">
          Import transactions
        </h2>
        <Body view={view} onConfirm={handleConfirm} onClose={close} />
      </dialog>
    </>
  );
}

function Body({
  view,
  onConfirm,
  onClose,
}: {
  view: View;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const footer = "mt-4 flex flex-col gap-2 sm:flex-row sm:justify-end";

  if (view.kind === "reading") {
    return (
      <p role="status" className="text-sm">
        Reading file…
      </p>
    );
  }

  if (view.kind === "error") {
    return (
      <>
        <p role="alert" className="text-sm text-[var(--color-danger,#b91c1c)]">
          {view.message}
        </p>
        <div className={footer}>
          <button type="button" onClick={onClose} className={plainClass}>
            Close
          </button>
        </div>
      </>
    );
  }

  if (view.kind === "done") {
    const { result } = view;
    return (
      <>
        {result.ok ? (
          <p role="status" className="text-sm">
            Added {result.added}, skipped {result.duplicates}{" "}
            {result.duplicates === 1 ? "duplicate" : "duplicates"},{" "}
            {result.rejected.length} rejected.
            {result.carryFailed &&
              " A repeating charge that was stopped may need its stop checked."}
          </p>
        ) : (
          <p role="alert" className="text-sm text-[var(--color-danger,#b91c1c)]">
            {result.error}
            {result.carryFailed &&
              " A repeating charge that was stopped may need its stop checked."}
          </p>
        )}
        <div className={footer}>
          <button type="button" onClick={onClose} className={plainClass}>
            Close
          </button>
        </div>
      </>
    );
  }

  if (view.kind !== "preview") return null;

  const { preview, importing } = view;
  const shown = preview.rejected.slice(0, MAX_REJECTED_SHOWN);

  return (
    <>
      <p className="text-sm">
        {preview.toAdd} to add, {preview.duplicates}{" "}
        {preview.duplicates === 1 ? "duplicate" : "duplicates"} skipped,{" "}
        {preview.rejected.length} rejected.
      </p>

      {preview.toAdd === 0 ? (
        <p className="mt-3 text-sm text-[var(--color-foreground-muted)]">
          Nothing new to import.
        </p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Transactions to add</caption>
            <thead className="text-[var(--color-foreground-muted)]">
              <tr>
                <th className="py-1 pr-3 font-medium">Date</th>
                <th className="py-1 pr-3 text-right font-medium">Amount</th>
                <th className="py-1 pr-3 font-medium">Category</th>
                <th className="py-1 font-medium">Note</th>
              </tr>
            </thead>
            <tbody>
              {preview.sample.map((r) => (
                <tr key={r.line} className="border-t border-[var(--color-border)]">
                  <td className="py-1 pr-3 whitespace-nowrap">{r.date}</td>
                  <td className="py-1 pr-3 text-right tabular-nums">
                    {formatCurrency(r.amount)}
                  </td>
                  <td className="py-1 pr-3">{r.categoryName}</td>
                  <td className="py-1">{r.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {preview.toAdd > preview.sample.length && (
            <p className="mt-2 text-sm text-[var(--color-foreground-muted)]">
              and {preview.toAdd - preview.sample.length} more
            </p>
          )}
        </div>
      )}

      {shown.length > 0 && (
        <div className="mt-4">
          <h3 className="text-sm font-medium">Rejected rows</h3>
          <ul className="mt-1 space-y-1 text-sm text-[var(--color-foreground-muted)]">
            {shown.map((r) => (
              <li key={r.line}>
                Line {r.line}: {r.reason}
              </li>
            ))}
          </ul>
          {preview.rejected.length > shown.length && (
            <p className="mt-1 text-sm text-[var(--color-foreground-muted)]">
              and {preview.rejected.length - shown.length} more
            </p>
          )}
        </div>
      )}

      <div className={footer}>
        <button
          type="button"
          onClick={onClose}
          disabled={importing}
          className={plainClass}
        >
          Cancel
        </button>
        {preview.toAdd > 0 && (
          <button
            type="button"
            onClick={onConfirm}
            disabled={importing}
            className={primaryClass}
          >
            {importing ? "Importing…" : `Import ${preview.toAdd} ${preview.toAdd === 1 ? "transaction" : "transactions"}`}
          </button>
        )}
      </div>
    </>
  );
}
