"use client";

import { useId, useState, useTransition } from "react";
import { Tag } from "lucide-react";
import { createCategory, deleteCategory } from "./actions";
import { SuccessCheck } from "@/components/ui/success-check";
import { GENERIC_ERROR } from "@/lib/utils/errors";
import { useErrorShake } from "@/lib/hooks/use-error-shake";
import { CATEGORY_PALETTE } from "@/lib/utils/category-palette";
import { MAX_CATEGORY_NAME_LENGTH } from "@/lib/utils/limits";

const CATEGORY_COLORS = CATEGORY_PALETTE;

export interface CustomCategory {
  id: string;
  name: string;
  color: string;
}

interface CategoryFormProps {
  /** The user's own categories. Presets aren't editable, so they're excluded. */
  categories: CustomCategory[];
}

export function CategoryForm({ categories }: CategoryFormProps) {
  const nameId = useId();
  const [name, setName] = useState("");
  const [color, setColor] = useState<string>(CATEGORY_COLORS[0]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  // A duplicate name is a field-level problem, so the name input is what
  // shakes — not the button.
  const { ref: shakeRef, shake, clearError } = useErrorShake<HTMLInputElement>();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccess(false);

    let result: { error?: string };
    try {
      result = await createCategory(name, color);
    } catch (err) {
      console.error(err);
      result = { error: GENERIC_ERROR };
    }

    if (result.error) {
      setError(result.error);
      shake();
    } else {
      setName("");
      setSuccess(true);
    }

    setSubmitting(false);
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <div className="space-y-1.5">
        <label htmlFor={nameId} className="label-mono block">
          Category name
        </label>
        <input
          id={nameId}
          ref={shakeRef}
          type="text"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setSuccess(false);
            // Correcting the value clears the error rather than leaving the
            // field sitting in a red state they're already fixing.
            if (error) setError(null);
            clearError();
          }}
          maxLength={MAX_CATEGORY_NAME_LENGTH}
          placeholder="Books, School, Coffee..."
          className="t-input min-h-11 w-full rounded border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] px-3 py-2.5 disabled:cursor-not-allowed disabled:bg-[var(--color-surface)] disabled:text-[var(--color-foreground-subtle)] text-[var(--color-foreground)] focus:border-[var(--color-brand)] focus:outline-none focus:ring-2 focus:ring-[var(--color-brand-subtle)] [&.is-error]:border-[var(--color-status-red)]"
        />
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-[var(--color-foreground)]">
          Color
        </legend>
        <div className="flex flex-wrap gap-2">
          {CATEGORY_COLORS.map((c, i) => (
            <button
              key={c}
              type="button"
              onClick={() => setColor(c)}
              aria-label={`Colour ${i + 1} of ${CATEGORY_COLORS.length}, ${c}`}
              aria-pressed={color === c}
              className={`h-9 w-9 rounded border transition-transform hover:scale-105 ${
                color === c
                  ? "border-[var(--color-foreground)] ring-2 ring-[var(--color-brand-subtle)]"
                  : "border-[var(--color-border)]"
              }`}
              style={{ backgroundColor: c }}
            />
          ))}
        </div>
      </fieldset>

      <div className="flex items-center justify-between gap-3">
        <button
          type="submit"
          disabled={submitting || name.trim().length < 2}
          className="btn-primary min-h-11 px-4 py-2.5 text-sm"
        >
          {submitting ? "Adding..." : "Add category"}
        </button>

        <p
          className="flex items-center gap-1.5 font-mono text-xs uppercase tracking-wider text-[var(--color-status-green)]"
          aria-live="polite"
        >
          <SuccessCheck shown={success} />
          {success ? "Added" : ""}
        </p>
      </div>

      {error && <p role="alert" className="border-l-2 border-[var(--color-status-red)] bg-[var(--color-status-red-bg)] px-2 py-1 text-xs font-medium text-[var(--color-status-red)]">{error}</p>}

      <CategoryList categories={categories} />
    </form>
  );
}

/**
 * Without this the form was write-only: you could add "Books" and the only
 * evidence it worked was a two-word "Added" that timed out.
 */
function CategoryList({ categories }: { categories: CustomCategory[] }) {
  return (
    <div className="border-t border-[var(--color-border)] pt-5">
      <p className="mb-3 text-xs font-medium uppercase tracking-widest text-[var(--color-foreground-muted)]">
        Your categories
      </p>

      {categories.length === 0 ? (
        <p className="text-sm text-[var(--color-foreground-muted)]">
          None yet. The presets cover most spending — add one here when
          something doesn&apos;t fit.
        </p>
      ) : (
        <>
          <ul className="space-y-1">
            {categories.map((c) => (
              <CategoryRow key={c.id} category={c} />
            ))}
          </ul>
          <p className="mt-3 text-xs text-[var(--color-foreground-muted)]">
            Removing a category keeps its expenses — they move to
            Uncategorized.
          </p>
        </>
      )}
    </div>
  );
}

function CategoryRow({ category }: { category: CustomCategory }) {
  const [confirming, setConfirming] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function handleDelete() {
    if (!confirming) {
      setConfirming(true);
      return;
    }
    startTransition(async () => {
      setError(null);
      let result: { error?: string };
      try {
        result = await deleteCategory(category.id);
      } catch (err) {
        console.error(err);
        result = { error: GENERIC_ERROR };
      }
      if (result.error) {
        setError(result.error);
        setConfirming(false);
      }
    });
  }

  return (
    <li className="flex items-center gap-2.5 rounded px-2 py-2 hover:bg-[var(--color-surface)]">
      <span
        className="h-4 w-4 shrink-0 rounded-sm"
        style={{ backgroundColor: category.color }}
        aria-hidden
      />
      <Tag size={14} className="shrink-0 text-[var(--color-foreground-subtle)]" aria-hidden />
      <span className="min-w-0 flex-1 truncate text-sm text-[var(--color-foreground)]">
        {category.name}
      </span>

      {error && (
        <span role="alert" className="border-l-2 border-[var(--color-status-red)] bg-[var(--color-status-red-bg)] px-2 py-1 text-xs font-medium text-[var(--color-status-red)]">{error}</span>
      )}
      <button
          type="button"
          onClick={handleDelete}
          onBlur={() => setConfirming(false)}
          disabled={isPending}
          aria-label={confirming ? `Tap to confirm removing ${category.name}` : `Remove ${category.name} category`}
          className={`shrink-0 rounded px-2 py-1 text-xs font-medium transition-colors disabled:opacity-60 ${
            confirming
              ? "bg-[var(--color-status-red-bg)] text-[var(--color-status-red)] hover:bg-[var(--color-status-red)] hover:text-[var(--color-background)]"
              : "text-[var(--color-foreground-muted)] hover:bg-[var(--color-status-red-bg)] hover:text-[var(--color-status-red)]"
          }`}
        >
          {isPending ? "Removing…" : confirming ? "Confirm" : "Remove"}
        </button>
    </li>
  );
}
