import Link from "next/link";
import { redirect } from "next/navigation";
import type { CSSProperties } from "react";
import { Inbox, Plus } from "lucide-react";
import { resolveSession, viewerTimeZone } from "@/lib/session";
import { RunwayCard } from "@/components/dashboard/runway-card";
import { SavingsProjectionSection } from "@/components/dashboard/savings-projection";
import { SpendingBreakdown } from "@/components/dashboard/spending-breakdown";
import { BudgetPanel } from "@/components/dashboard/budget-panel";
import { CommittedPanel } from "@/components/dashboard/committed-panel";
import { BreakdownTabs } from "@/components/dashboard/breakdown-tabs";
import { UpcomingPanel } from "@/components/dashboard/upcoming-panel";
import { TransactionRow } from "@/components/dashboard/transaction-row";
import { formatCurrency } from "@/lib/utils/format";
import { loadFinancialPicture } from "@/lib/finance/financial-picture";

export default async function DashboardPage() {
  const session = await resolveSession();
  if (session.kind === "anonymous") {
    redirect("/");
  }
  const { user, store } = session;

  // The windows below are cut from the day the viewer is on, not the day
  // the server is on. On Vercel those differ for most of the Americas after
  // about 7pm, which used to empty the Today tile.
  const result = await loadFinancialPicture(
    store,
    user.id,
    new Date(),
    await viewerTimeZone()
  );

  if (result.status === "needs-onboarding") {
    redirect("/onboarding");
  }
  if (result.status === "unavailable") {
    // A failed read is not an empty account. Throwing hands it to
    // dashboard/error.tsx, which says so and offers a retry, rather than
    // drawing zeros that look like real numbers.
    throw new Error("The financial picture could not be read.");
  }

  const {
    savings,
    monthlyIncome,
    incomeSchedule,
    burnRate,
    hasSpendingData,
    runway,
    projectionScale,
    spending: summary,
    commitments,
    upcoming,
    categorySlices,
    merchantSlices,
    periodComparison,
    recent,
    budgets,
  } = result.picture;

  const displayName =
    user.user_metadata?.full_name ||
    user.user_metadata?.name ||
    user.email ||
    "there";

  return (
    <main className="px-4 py-6 sm:px-6 sm:py-10">
      <div className="max-w-7xl mx-auto space-y-6 sm:space-y-8">

        {/* Welcome + primary action */}
        <section className="flex items-start justify-between gap-4 flex-col sm:flex-row sm:items-end">
          <div>
            <h1 className="text-display font-display tracking-tight text-[var(--color-foreground)]">
              Welcome, {displayName}.
            </h1>
          </div>
          <Link
            href="/transactions/new"
            className="btn-primary touch-target w-full px-4 py-2.5 text-sm sm:w-auto"
          >
            <Plus size={16} />
            Add expense
          </Link>
        </section>

        {/* Runway + today/week/month on the left, projection chart on the right */}
        <section
          className="t-reveal grid grid-cols-1 lg:grid-cols-3 gap-4"
          style={{ "--i": 1 } as CSSProperties}
        >
          <div className="lg:col-span-1 space-y-4">
            <RunwayCard runway={runway} hasSpendingData={hasSpendingData} />
            {/* "Last 7 days" rather than "This week": the util measures a
                trailing window, not a calendar week. The 30 day total is the
                "Currently spending" figure on the runway card, so it isn't
                repeated here. */}
            <div className="grid grid-cols-2 gap-3">
              <SummaryCard label="Today" amount={summary.today} />
              <SummaryCard label="Last 7 days" amount={summary.this_week} />
            </div>
          </div>
          <div className="lg:col-span-2">
            <SavingsProjectionSection
              scale={projectionScale}
              savings={savings}
              monthlyIncome={monthlyIncome}
              incomeSchedule={incomeSchedule}
              monthlyAvgSpend={burnRate}
              hasSpendingData={hasSpendingData}
            />
          </div>
        </section>

        {/* Sits directly under the runway, because it explains the burn rate
            the runway is built on: how much of it you can't choose. */}
        <div className="t-reveal" style={{ "--i": 2 } as CSSProperties}>
          <CommittedPanel summary={commitments} />
        </div>

        {/* Secondary tier: the next 30 days as a strip, then the detail. */}
        <div
          className="t-reveal space-y-6 sm:space-y-8"
          style={{ "--i": 3 } as CSSProperties}
        >
        <UpcomingPanel summary={upcoming} />

        <BudgetPanel budgets={budgets} />

        <BreakdownTabs
          category={
            <SpendingBreakdown
              title="Spending by category"
              slices={categorySlices}
              comparison={periodComparison}
            />
          }
          merchant={
            <SpendingBreakdown
              title="Spending by merchant"
              slices={merchantSlices}
              maxItems={8}
              emptyMessage="No merchants tracked yet. Add a merchant when you log an expense to see this break down."
            />
          }
        />
        </div>

        {/* Recent transactions */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-[var(--color-foreground)]">
              Recent transactions
            </h2>
            {recent.length > 0 && (
              <Link
                href="/transactions"
                className="touch-target -mr-2 inline-flex shrink-0 items-center justify-center px-2 text-sm text-[var(--color-foreground-muted)] hover:text-[var(--color-foreground)] transition-colors"
              >
                See all →
              </Link>
            )}
          </div>

          {recent.length > 0 ? (
            <ul className="bg-[var(--color-surface-raised)] border border-[var(--color-border)] rounded overflow-hidden">
              {recent.map((t, i) => (
                <li
                  key={t.id}
                  className={
                    i > 0 ? "border-t border-[var(--color-border)]" : ""
                  }
                >
                  <TransactionRow transaction={t} />
                </li>
              ))}
            </ul>
          ) : (
            <div className="bg-[var(--color-surface-raised)] border border-dashed border-[var(--color-border-strong)] rounded p-8 text-center space-y-2">
              <Inbox
                size={28}
                className="mx-auto text-[var(--color-foreground-subtle)]"
                aria-hidden
              />
              <p className="text-sm text-[var(--color-foreground-muted)]">
                No transactions yet. Log your first one to get started.
              </p>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}

interface SummaryCardProps {
  label: string;
  amount: number;
}

function SummaryCard({ label, amount }: SummaryCardProps) {
  return (
    <div className="bg-[var(--color-surface-raised)] border border-[var(--color-border)] rounded p-4 min-w-0">
      <p className="text-xs uppercase tracking-widest text-[var(--color-foreground-muted)] font-medium">
        {label}
      </p>
      <p className="text-xl sm:text-2xl font-bold mt-1 text-[var(--color-foreground)] tabular-nums">
        {formatCurrency(amount)}
      </p>
    </div>
  );
}

