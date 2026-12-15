import { redirect } from "next/navigation";
import type { CSSProperties } from "react";
import { DEMO_USER, resolveSession, viewerTimeZone } from "@/lib/session";
import { createReadOnlyDemoStore } from "@/lib/demo/read-only-store";
import { loadFinancialPicture } from "@/lib/finance/financial-picture";
import { SavingsProjectionSection } from "@/components/dashboard/savings-projection";
import { SignInButton } from "@/components/ui/sign-in-button";
import { Logo } from "@/components/ui/logo";
import { TimeZoneSync } from "@/components/time-zone-sync";

const steps = [
  ["01", "Log what you spend", "Add expenses as they happen, or import a CSV from your bank."],
  ["02", "Read the runway", "Tally sets your savings and income against your real pace and gives one number in months."],
  ["03", "Try another pace", "Drag the pen to a different monthly spend and watch the line move. Nothing is saved."],
] as const;

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const { error } = await searchParams;
  // Only a real session skips the landing page. A demo visitor who comes
  // back here is leaving the demo, and should see the way in again.
  const session = await resolveSession();
  if (session.kind === "user") {
    redirect("/dashboard");
  }

  // The figure on this page is the demo account's own, read the same way the
  // dashboard reads it, so what a visitor sees here is what the demo opens on.
  const result = await loadFinancialPicture(
    createReadOnlyDemoStore(new Date(), await viewerTimeZone()),
    DEMO_USER.id,
    new Date(),
    await viewerTimeZone()
  );
  const picture = result.status === "ready" ? result.picture : null;

  return (
    <main className="px-4 pb-10 sm:px-6 sm:pb-16">
      <TimeZoneSync />
      <div className="mx-auto max-w-7xl">
        <header className="flex h-14 items-center">
          <Logo size="md" withWordmark />
        </header>

        {error === "auth_failed" && (
          <p
            role="alert"
            className="mt-2 border-l-2 border-[var(--color-status-red)] bg-[var(--color-status-red-bg)] px-2 py-1.5 text-sm font-medium text-[var(--color-status-red)]"
          >
            Sign-in didn&apos;t work. Try again.
          </p>
        )}

        <section className="t-reveal pt-6 sm:pt-12" style={{ "--i": 0 } as CSSProperties}>
          <p className="label-mono label-bracket">The question</p>
          <h1 className="font-display mt-2 max-w-4xl text-[clamp(44px,9vw,104px)] font-extrabold leading-[0.9] tracking-[-0.01em] text-[var(--color-foreground)]">
            How long can you keep spending like this?
          </h1>
          <p className="mt-5 max-w-xl text-base leading-relaxed text-[var(--color-foreground-muted)] sm:text-lg">
            Tally takes your savings, your income and what you actually spend,
            and gives you the answer in months.
          </p>

          <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-start">
            {/* A plain anchor and not a Link: following it sets a cookie, which
                a prefetch must not do. */}
            <a
              href="/demo"
              className="btn-primary touch-target px-6 py-3 text-base sm:min-w-52"
            >
              Try the demo
            </a>
            <div className="sm:w-60">
              <SignInButton />
            </div>
          </div>
          <p className="mt-3 text-sm text-[var(--color-foreground-muted)]">
            The demo is a sample account. No sign-in, and nothing you do is saved.
          </p>
        </section>

        {picture && (
          <section
            aria-label="Sample runway"
            className="t-reveal mt-10 border-t border-[var(--color-foreground)] pt-3 sm:mt-14"
            style={{ "--i": 1 } as CSSProperties}
          >
            <p className="label-mono label-bracket mb-4">
              Sample account, Alex Demo
            </p>
            <SavingsProjectionSection
              scale={picture.projectionScale}
              savings={picture.savings}
              monthlyIncome={picture.monthlyIncome}
              incomeSchedule={picture.incomeSchedule}
              monthlyAvgSpend={picture.burnRate}
              hasSpendingData={picture.hasSpendingData}
              updatedAt="today"
              sample
            />
          </section>
        )}

        <section
          aria-label="How it works"
          className="t-reveal mt-10 grid border border-[var(--color-border)] border-t-[var(--color-foreground)] sm:mt-14 sm:grid-cols-3"
          style={{ "--i": 2 } as CSSProperties}
        >
          {steps.map(([index, title, body], i) => (
            <div
              key={index}
              className={`p-4 sm:p-5 ${i > 0 ? "border-t border-[var(--color-border)] sm:border-l sm:border-t-0" : ""}`}
            >
              <p className="label-mono">{index}</p>
              <h2 className="font-display mt-1 text-h1 text-[var(--color-foreground)]">
                {title}
              </h2>
              <p className="mt-1 text-sm leading-relaxed text-[var(--color-foreground-muted)]">
                {body}
              </p>
            </div>
          ))}
        </section>

        <p className="mt-8 text-xs text-[var(--color-foreground-muted)]">
          Open source. Each person&apos;s data is private to them. Built with
          Next.js and Supabase.
        </p>
      </div>
    </main>
  );
}
