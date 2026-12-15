import { redirect } from "next/navigation";
import { resolveSession, viewerTimeZone } from "@/lib/session";
import { orThrow } from "@/lib/store/types";
import { monthlyIncome } from "@/lib/utils/income";
import { SettingsForm } from "./settings-form";
import { BudgetForm, type BudgetRow } from "./budget-form";
import { CategoryForm } from "./category-form";
import { IncomeSources } from "./income-sources";

export default async function SettingsPage() {
  const session = await resolveSession();
  if (session.kind === "anonymous") {
    redirect("/");
  }
  const { user, store } = session;

  const [profileResult, incomeResult, categoryResult, visibleResult, budgetResult] =
    await Promise.all([
    store.profiles.get(user.id),
    store.incomeSources.list(),
    // Only the user's own categories — presets aren't editable, so listing
    // them here would offer a Remove button that would always be refused.
    store.categories.listCustom(user.id),
    store.categories.listVisible(),
    store.budgets.list(),
  ]);

  const savings = orThrow(profileResult)?.savings_balance ?? 0;
  const incomeSources = orThrow(incomeResult);
  // Worked out here, in the viewer's zone, rather than in the client
  // component: that one is rendered twice, on the server and again in the
  // browser, and around a month change the two disagree about which month
  // it is — so a source ending that month was in one total and not the other.
  const incomeTotal = monthlyIncome(
    incomeSources,
    new Date(),
    await viewerTimeZone()
  );
  const customCategories = orThrow(categoryResult).map(({ id, name, color }) => ({
    id,
    name,
    color,
  }));

  // Budgets are optional: null means the table isn't there yet (hide the
  // section), and a failed read shows a message here instead of taking the
  // whole page to the error boundary.
  let budgetRows: BudgetRow[] | null = null;
  if (budgetResult.ok && budgetResult.value !== null && visibleResult.ok) {
    const amounts = new Map(
      budgetResult.value.map((b) => [b.category_id, b.amount])
    );
    budgetRows = visibleResult.value.map((c) => ({
      categoryId: c.id,
      name: c.name,
      icon: c.icon,
      color: c.color,
      amount: amounts.get(c.id) ?? null,
    }));
  }
  const budgetsUnreadable =
    !budgetResult.ok || (budgetResult.value !== null && !visibleResult.ok);

  return (
    <main className="px-4 py-6 sm:px-6 sm:py-10">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="space-y-1.5">
          <p className="label-mono label-bracket">Setup</p>
          <h1 className="text-display font-display tracking-tight text-[var(--color-foreground)]">
            Settings
          </h1>
          <p className="text-sm text-[var(--color-foreground-muted)]">
            Update what you have and what comes in. Tally recalculates your
            runway and budget the moment you save.
          </p>
        </div>

        <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="relative border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] p-5 sm:p-6">
            <span aria-hidden className="cell-index">01</span>
            <div className="mb-5 space-y-1.5 border-b border-[var(--color-border)] pb-4">
              <h2 className="label-mono label-bracket text-[var(--color-foreground)]">
                Savings
              </h2>
              <p className="text-sm text-[var(--color-foreground-muted)]">
                What you have to fall back on. The runway divides this by what
                you burn.
              </p>
            </div>
            <SettingsForm initialSavings={savings} />
          </div>

          <div className="relative border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] p-5 sm:p-6">
            <span aria-hidden className="cell-index">02</span>
            <div className="mb-5 space-y-1.5 border-b border-[var(--color-border)] pb-4">
              <h2 className="label-mono label-bracket text-[var(--color-foreground)]">
                Income
              </h2>
              <p className="text-sm text-[var(--color-foreground-muted)]">
                Everything coming in, at whatever cadence it arrives.
              </p>
            </div>
            <IncomeSources sources={incomeSources} monthlyTotal={incomeTotal} />
          </div>

          <div className="relative border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] p-5 sm:p-6">
            <span aria-hidden className="cell-index">03</span>
            <div className="mb-5 space-y-1.5 border-b border-[var(--color-border)] pb-4">
              <h2 className="label-mono label-bracket text-[var(--color-foreground)]">
                Custom categories
              </h2>
              <p className="text-sm text-[var(--color-foreground-muted)]">
                Add your own buckets for expenses that do not fit the presets.
              </p>
            </div>
            <CategoryForm categories={customCategories} />
          </div>

          {(budgetRows || budgetsUnreadable) && (
            <div className="relative border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] p-5 sm:p-6">
              <span aria-hidden className="cell-index">04</span>
              <div className="mb-5 space-y-1.5 border-b border-[var(--color-border)] pb-4">
                <h2 className="label-mono label-bracket text-[var(--color-foreground)]">
                  Monthly budgets
                </h2>
                <p className="text-sm text-[var(--color-foreground-muted)]">
                  A cap per category for the calendar month. The dashboard warns
                  you from 80% of it.
                </p>
              </div>
              {budgetRows ? (
                <BudgetForm rows={budgetRows} />
              ) : (
                <p className="text-sm text-[var(--color-status-red)]" role="alert">
                  Your budgets could not be loaded. Try again in a moment.
                </p>
              )}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
