"use client";

import { useId, useState, useTransition } from "react";
import { setBudgetAction, removeBudgetAction } from "./actions";
import { CategoryIcon } from "@/components/ui/category-icon";
import { useErrorShake } from "@/lib/hooks/use-error-shake";
import { formatCurrency } from "@/lib/utils/format";

export interface BudgetRow {
  categoryId: string;
  name: string;
  icon: string;
  color: string;
  /** Null when the category has no budget. */
  amount: number | null;
}

export function BudgetForm({ rows }: { rows: BudgetRow[] }) {
  return (
    <ul className="space-y-3">
      {rows.map((r) => (
        <BudgetRowForm key={r.categoryId} row={r} />
      ))}
    </ul>
  );
}

function BudgetRowForm({ row }: { row: BudgetRow }) {
  const inputId = useId();
  const [value, setValue] = useState(row.amount === null ? "" : String(row.amount));
  // Follow the server's amount after a save or clear without remounting, so
  // focus and the "Saved" note survive.
  const [prevAmount, setPrevAmount] = useState(row.amount);
  if (row.amount !== prevAmount) {
    setPrevAmount(row.amount);
    setValue(row.amount === null ? "" : String(row.amount));
  }
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [isPending, startTransition] = useTransition();
  const { ref: shakeRef, shake, clearError } = useErrorShake<HTMLInputElement>();

  function run(action: () => Promise<{ error?: string }>) {
    setError(null);
    setSaved(false);
    startTransition(async () => {
      const result = await action();
      if (result.error) {
        setError(result.error);
        shake();
      } else {
        setSaved(true);
      }
    });
  }

  return (
    <li className="space-y-1.5">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run(() => setBudgetAction(row.categoryId, value));
        }}
        className="space-y-1.5"
      >
        <label
          htmlFor={inputId}
          className="flex items-center gap-2 text-sm font-medium text-[var(--color-foreground)]"
        >
          <span className="shrink-0" style={{ color: row.color }}>
            <CategoryIcon name={row.icon} size={14} />
          </span>
          <span className="min-w-0 flex-1 truncate">{row.name}</span>
          <span className="shrink-0 font-mono text-xs font-normal tabular-nums text-[var(--color-foreground-muted)]">
            {row.amount === null
              ? "No budget"
              : `Budget ${formatCurrency(row.amount)} a month`}
          </span>
        </label>
        <div className="flex items-center gap-2">
          <input
            ref={shakeRef}
            id={inputId}
            type="text"
            inputMode="decimal"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setSaved(false);
              if (error) setError(null);
              clearError();
            }}
            placeholder="Monthly budget in dollars"
            aria-invalid={error ? true : undefined}
            className="t-input min-h-11 min-w-0 flex-1 rounded border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] px-3 py-2 font-mono tabular-nums disabled:cursor-not-allowed disabled:bg-[var(--color-surface)] disabled:text-[var(--color-foreground-subtle)] text-[var(--color-foreground)] focus:border-[var(--color-brand)] focus:outline-none focus:ring-2 focus:ring-[var(--color-brand-subtle)] [&.is-error]:border-[var(--color-status-red)]"
          />
          <button
            type="submit"
            disabled={isPending || value.trim() === ""}
            className="btn-primary min-h-11 px-3 py-2 text-sm"
          >
            {isPending ? "Saving..." : "Save"}
          </button>
          {row.amount !== null && (
            <button
              type="button"
              disabled={isPending}
              onClick={() => run(() => removeBudgetAction(row.categoryId))}
              className="inline-flex min-h-11 shrink-0 items-center rounded px-3 py-2 font-mono text-xs uppercase tracking-wider font-medium text-[var(--color-foreground-muted)] transition-colors hover:bg-[var(--color-status-red-bg)] hover:text-[var(--color-status-red)] disabled:text-[var(--color-foreground-subtle)]"
            >
              Clear
            </button>
          )}
        </div>
      </form>
      <p className="text-xs" aria-live="polite">
        {error ? (
          <span className="border-l-2 border-[var(--color-status-red)] bg-[var(--color-status-red-bg)] px-2 py-1 font-medium text-[var(--color-status-red)]">{error}</span>
        ) : saved ? (
          <span className="font-mono uppercase tracking-wider text-[var(--color-status-green)]">Saved</span>
        ) : null}
      </p>
    </li>
  );
}
