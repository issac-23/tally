import Link from "next/link";
import { redirect } from "next/navigation";
import type { CSSProperties } from "react";
import { Inbox, Plus } from "lucide-react";
import { resolveSession, viewerTimeZone } from "@/lib/session";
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
  const now = new Date();
  const timeZone = await viewerTimeZone();
  const result = await loadFinancialPicture(store, user.id, now, timeZone);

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

  // Panel indices run on from the readout row's 01 to 03, skipping panels
  // that don't render.
  let panel = 3;
  const nextIndex = () => String(++panel).padStart(2, "0");

  return (
    <main className="px-4 py-6 sm:px-6 sm:py-10">
      <div className="max-w-7xl mx-auto space-y-6 sm:space-y-8">

        {/* Greeting stays quiet; the runway below is the answer. */}
        <section className="flex items-center justify-between gap-4">
          <p className="text-sm text-[var(--color-foreground-muted)]">
            Welcome, {displayName}.
          </p>
          <Link
            href="/transactions/new"
            className="btn-primary touch-target shrink-0 px-4 py-2.5 text-sm"
          >
            <Plus size={16} />
            Add expense
          </Link>
        </section>

        <div className="t-reveal" style={{ "--i": 1 } as CSSProperties}>
          <SavingsProjectionSection
            scale={projectionScale}
            savings={savings}
            monthlyIncome={monthlyIncome}
            incomeSchedule={incomeSchedule}
            monthlyAvgSpend={burnRate}
            hasSpendingData={hasSpendingData}
            updatedAt={now.toLocaleTimeString("en-US", {
              hour: "numeric",
              minute: "2-digit",
              timeZone,
            })}
            sample={session.kind === "demo"}
          />
        </div>

        {/* One ruled readout row in place of separate tiles. "Last 7 days"
            rather than "This week": the util measures a trailing window. */}
        <section
          aria-label="Spending readout"
          className="t-reveal grid grid-cols-2 border border-[var(--color-border)] border-t-[var(--color-foreground)] sm:grid-cols-[1fr_1fr_2fr]"
          style={{ "--i": 2 } as CSSProperties}
        >
          <Readout index="01" label="Today">{formatCurrency(summary.today)}</Readout>
          <Readout index="02" label="Last 7 days" divided>
            {formatCurrency(summary.this_week)}
          </Readout>
          <Readout index="03" label="Budget vs spending" wide>
            <BudgetVsSpending
              budget={runway.monthly_budget_limit}
              spending={runway.monthly_avg_spend}
              hasSpendingData={hasSpendingData}
            />
          </Readout>
        </section>

        {/* Sits directly under the runway, because it explains the burn rate
            the runway is built on: how much of it you can't choose. */}
        <Cell index={nextIndex()} className="t-reveal" style={{ "--i": 3 } as CSSProperties}>
          <CommittedPanel summary={commitments} />
        </Cell>

        {/* Secondary tier: the next 30 days as a strip, then the detail. */}
        <div
          className="t-reveal space-y-6 sm:space-y-8"
          style={{ "--i": 4 } as CSSProperties}
        >
        <Cell index={nextIndex()}>
          <UpcomingPanel summary={upcoming} />
        </Cell>

        {budgets.length > 0 && (
          <Cell index={nextIndex()}>
            <BudgetPanel budgets={budgets} />
          </Cell>
        )}

        <Cell index={nextIndex()}>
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
        </Cell>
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

          <Cell index={nextIndex()}>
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
          </Cell>
        </section>
      </div>
    </main>
  );
}

/**
 * A panel with a tiny index on its top rule, like the numbered cells of an
 * instrument panel. Decoration only, so hidden from screen readers.
 */
function Cell({
  index,
  className = "",
  style,
  children,
}: {
  index: string;
  className?: string;
  style?: CSSProperties;
  children: React.ReactNode;
}) {
  return (
    <div className={`relative ${className}`} style={style}>
      <span aria-hidden className="cell-index">
        {index}
      </span>
      {children}
    </div>
  );
}

function Readout({
  index,
  label,
  divided = false,
  wide = false,
  children,
}: {
  index: string;
  label: string;
  divided?: boolean;
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`relative min-w-0 px-4 py-3 ${
        wide
          ? "col-span-2 border-t border-[var(--color-border)] sm:col-span-1 sm:border-l sm:border-t-0"
          : divided
            ? "border-l border-[var(--color-border)]"
            : ""
      }`}
    >
      <span
        aria-hidden
        className="absolute right-2 top-2 font-mono text-[10px] text-[var(--color-foreground-subtle)]"
      >
        {index}
      </span>
      <p className="label-mono label-bracket">{label}</p>
      <div className="font-display mt-0.5 text-3xl text-[var(--color-foreground)]">
        {children}
      </div>
    </div>
  );
}

/** Recommended budget against the real monthly pace, delta in status colour. */
function BudgetVsSpending({
  budget,
  spending,
  hasSpendingData,
}: {
  budget: number;
  spending: number;
  hasSpendingData: boolean;
}) {
  const over = spending - budget;
  return (
    <>
      <span>{formatCurrency(spending, { showCents: false })}</span>
      <span className="text-xl text-[var(--color-foreground-muted)]">
        {" "}
        of {formatCurrency(budget, { showCents: false })}/mo
      </span>
      {hasSpendingData && Math.abs(over) >= 1 && (
        <span
          className="ml-2 font-sans text-sm font-semibold"
          style={{
            color:
              over > 0 ? "var(--color-status-red)" : "var(--color-status-green)",
          }}
        >
          {formatCurrency(Math.abs(over), { showCents: false })}{" "}
          {over > 0 ? "over" : "under"}
        </span>
      )}
      <p className="mt-1 font-sans text-xs leading-snug text-[var(--color-foreground-muted)]">
        The budget is your monthly income plus a twelfth of your savings, so
        savings last a year at that pace.
      </p>
    </>
  );
}
