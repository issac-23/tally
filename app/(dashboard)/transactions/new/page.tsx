import Link from "next/link";
import { redirect } from "next/navigation";
import { resolveSession } from "@/lib/session";
import { orThrow } from "@/lib/store/types";
import { ExpenseForm } from "@/components/forms/expense-form";

export default async function NewTransactionPage() {
  const session = await resolveSession();
  if (session.kind === "anonymous") {
    redirect("/");
  }
  const { store } = session;

  // Categories visible to this user (presets + their own), presets first.
  const categories = orThrow(await store.categories.listVisible());

  return (
    <main className="px-6 py-10">
      <div className="max-w-md mx-auto space-y-8">

        {/* Title */}
        <div className="flex items-end justify-between gap-3">
          <div className="space-y-1.5">
            <p className="label-mono label-bracket">Ledger</p>
            <h1 className="text-display font-display tracking-tight text-[var(--color-foreground)]">
              Add an expense
            </h1>
            <p className="text-sm text-[var(--color-foreground-muted)]">
              Quick log, only amount and category are required.
            </p>
          </div>
          <Link
            href="/transactions"
            className="inline-flex min-h-11 shrink-0 items-center font-mono text-xs uppercase tracking-wider text-[var(--color-foreground-muted)] transition-colors hover:text-[var(--color-brand)]"
          >
            Cancel
          </Link>
        </div>

        {/* Form */}
        <div className="relative bg-[var(--color-surface-raised)] border border-[var(--color-border-strong)] p-5 sm:p-6">
          <ExpenseForm categories={categories ?? []} />
        </div>

      </div>
    </main>
  );
}
