"use client";

import { useEffect, useId, useState } from "react";
import { updateProfile } from "./actions";
import { SuccessCheck } from "@/components/ui/success-check";
import { GENERIC_ERROR } from "@/lib/utils/errors";
import { useErrorShake } from "@/lib/hooks/use-error-shake";

const SAVED_BADGE_TIMEOUT_MS = 2500;

interface SettingsFormProps {
  initialSavings: number;
}

export function SettingsForm({ initialSavings }: SettingsFormProps) {
  const [savings, setSavings] = useState<number | string>(initialSavings);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const { ref: shakeRef, shake } = useErrorShake<HTMLButtonElement>();

  // Detect dirty state so the Save button feels purposeful.
  const isDirty = Number(savings) !== initialSavings;

  // Auto-clear the "Saved" confirmation so it doesn't linger.
  useEffect(() => {
    if (savedAt === null) return;
    const t = setTimeout(() => setSavedAt(null), SAVED_BADGE_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [savedAt]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    let result: { error?: string };
    try {
      result = await updateProfile(Number(savings));
    } catch (err) {
      console.error(err);
      result = { error: GENERIC_ERROR };
    }

    if (result.error) {
      setError(result.error);
      shake();
    } else {
      setSavedAt(Date.now());
    }
    setSubmitting(false);
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <Field
        label="Savings balance"
        value={savings}
        onChange={setSavings}
      />

      <div className="t-input-wrap space-y-3">
        <div className="flex items-center justify-between gap-3">
          <button
            ref={shakeRef}
            type="submit"
            disabled={submitting || !isDirty || savings === ""}
            className="btn-primary t-input min-h-11 px-4 py-2.5 text-sm"
          >
            {submitting ? "Saving..." : "Save changes"}
          </button>

          <p
            className="flex items-center gap-1.5 font-mono text-xs uppercase tracking-wider text-[var(--color-status-green)]"
            aria-live="polite"
          >
            <SuccessCheck shown={Boolean(savedAt) && !isDirty && !error} />
            {savedAt && !isDirty && !error ? "Saved" : ""}
          </p>
        </div>

        {error && (
          <p role="alert" className="border-l-2 border-[var(--color-status-red)] bg-[var(--color-status-red-bg)] px-2 py-1 text-xs font-medium text-[var(--color-status-red)]">{error}</p>
        )}
      </div>
    </form>
  );
}

interface FieldProps {
  label: string;
  value: number | string;
  onChange: (value: number | string) => void;
}

function Field({ label, value, onChange }: FieldProps) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="label-mono block">
        {label}
      </label>
      <div className="relative">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-foreground-muted)] text-sm">
          $
        </span>
        <input
          id={id}
          type="number"
          inputMode="decimal"
          step="0.01"
          min="0"
          value={value}
          onChange={(e) => {
            const v = e.target.value;
            onChange(v === "" ? "" : Number(v));
          }}
          className="w-full min-h-11 bg-[var(--color-surface-raised)] border border-[var(--color-border-strong)] rounded pl-7 pr-3 py-2.5 font-mono tabular-nums text-[var(--color-foreground)] disabled:cursor-not-allowed disabled:bg-[var(--color-surface)] disabled:text-[var(--color-foreground-subtle)] focus:outline-none focus:border-[var(--color-brand)] focus:ring-2 focus:ring-[var(--color-brand-subtle)] transition-all"
        />
      </div>
    </div>
  );
}
