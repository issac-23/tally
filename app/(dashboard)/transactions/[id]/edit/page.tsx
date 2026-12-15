import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { resolveSession, viewerTimeZone } from "@/lib/session";
import { today as todayIn } from "@/lib/utils/calendar";
import { recurrenceOption, recurringSeries, seriesKey } from "@/lib/utils/recurrence";
import { RepeatControl } from "@/components/forms/repeat-control";
import { orThrow } from "@/lib/store/types";
import { ExpenseForm } from "@/components/forms/expense-form";

export default async function EditTransactionPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  const session = await resolveSession();
  if (session.kind === "anonymous") {
    redirect("/");
  }
  const { user, store } = session;

  // Both reads are independent, so pay for one round trip rather than two.
  const [transactionResult, categoriesResult] = await Promise.all([
    store.transactions.get(user.id, id),
    store.categories.listVisible(),
  ]);
  const transaction = orThrow(transactionResult);
  const categories = orThrow(categoriesResult);

  // RLS means someone else's row reads as missing, which is the right
  // answer to show either way: a 404, not a "you can't see this".
  if (!transaction) {
    notFound();
  }

  const today = todayIn(new Date(), await viewerTimeZone());
  const repeats = recurrenceOption(transaction.recurrence).perMonth > 0;
  // An end date still in the future hasn't stopped it yet.
  const endedOn =
    transaction.ends_on && transaction.ends_on <= today ? transaction.ends_on : null;

  // Only the row that stands for its series can be stopped; an end date on an
  // older row is ignored. No asOf, so a stopped newest row can still be resumed.
  let standsForSeries = false;
  if (repeats) {
    const recurring = orThrow(await store.transactions.listRecurring());
    const rows = recurring.filter((t) => seriesKey(t) === seriesKey(transaction));
    standsForSeries = recurringSeries(rows)[0]?.id === transaction.id;
  }

  return (
    <main className="px-6 py-10">
      <div className="max-w-md mx-auto space-y-8">
        <div className="flex items-end justify-between gap-3">
          <div className="space-y-1.5">
            <p className="label-mono label-bracket">Ledger</p>
            <h1 className="text-display font-display tracking-tight text-[var(--color-foreground)]">
              Edit expense
            </h1>
            <p className="text-sm text-[var(--color-foreground-muted)]">
              Changes apply to your runway straight away.
            </p>
          </div>
          <Link
            href="/transactions"
            className="inline-flex min-h-11 shrink-0 items-center font-mono text-xs uppercase tracking-wider text-[var(--color-foreground-muted)] transition-colors hover:text-[var(--color-brand)]"
          >
            Cancel
          </Link>
        </div>

        <div className="relative bg-[var(--color-surface-raised)] border border-[var(--color-border-strong)] p-5 sm:p-6">
          <ExpenseForm
            categories={categories}
            transaction={transaction}
          />
          {standsForSeries && <RepeatControl id={transaction.id} endedOn={endedOn} />}
        </div>
      </div>
    </main>
  );
}
