import Link from "next/link";
import { redirect } from "next/navigation";
import { Inbox } from "lucide-react";
import { resolveSession } from "@/lib/session";
import { orThrow } from "@/lib/store/types";
import { TransactionBrowser } from "@/components/dashboard/transaction-browser";

export default async function TransactionsPage() {
  const session = await resolveSession();
  if (session.kind === "anonymous") {
    redirect("/");
  }
  const { store } = session;

  // A failed read goes to the error boundary rather than showing an empty
  // list that looks like an account with no expenses.
  const transactions = orThrow(await store.transactions.listAll());

  return (
    <main className="px-4 py-6 sm:px-6 sm:py-10">
      <div className="max-w-3xl mx-auto space-y-8">

        {/* Title + add */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-1.5">
            <p className="label-mono label-bracket">Ledger</p>
            <h1 className="text-display font-display tracking-tight text-[var(--color-foreground)]">
              Transactions
            </h1>
          </div>
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
            <Link
              href="/transactions/new"
              className="btn-primary touch-target w-full px-4 py-2 text-sm sm:w-auto"
            >
              + Add expense
            </Link>
          </div>
        </div>

        {/* List, bucketed by month so a long history stays scannable */}
        {transactions.length > 0 ? (
          <TransactionBrowser transactions={transactions} />
        ) : (
          <EmptyState />
        )}
      </div>
    </main>
  );
}

function EmptyState() {
  return (
    <div className="bg-[var(--color-surface-raised)] border border-dashed border-[var(--color-border-strong)] p-8 text-center space-y-3 sm:p-12">
      <Inbox
        size={32}
        className="mx-auto text-[var(--color-foreground-subtle)]"
        aria-hidden
      />
      <p className="font-medium text-[var(--color-foreground)]">
        No transactions yet
      </p>
      <p className="text-sm text-[var(--color-foreground-muted)] max-w-xs mx-auto">
        Log your first expense and Tally will start tracking your spending.
      </p>
      <Link
        href="/transactions/new"
        className="btn-primary mt-2 px-4 py-2 text-sm"
      >
        Add your first expense
      </Link>
    </div>
  );
}
