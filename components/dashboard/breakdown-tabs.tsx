"use client";

import { useState, type ReactNode } from "react";

interface BreakdownTabsProps {
  category: ReactNode;
  merchant: ReactNode;
}

/**
 * The two spending breakdowns share one slot: they answer the same question
 * from different angles, so showing both at full weight doubled the page.
 * Only the open one is mounted, so its chart measures a visible box.
 */
export function BreakdownTabs({ category, merchant }: BreakdownTabsProps) {
  const [tab, setTab] = useState<"category" | "merchant">("category");
  const tabs = [
    { id: "category", label: "By category" },
    { id: "merchant", label: "By merchant" },
  ] as const;

  return (
    <section aria-label="Spending breakdown" className="space-y-3">
      <div role="tablist" aria-label="Group spending by" className="flex gap-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`breakdown-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls="breakdown-panel"
            onClick={() => setTab(t.id)}
            className={`touch-target rounded-full px-4 text-sm font-medium transition-colors ${
              tab === t.id
                ? "bg-[var(--color-brand-subtle)] text-[var(--color-brand)]"
                : "text-[var(--color-foreground-muted)] hover:text-[var(--color-foreground)]"
            }`}
            style={{ transitionDuration: "var(--tabs-dur)" }}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id="breakdown-panel"
        aria-labelledby={`breakdown-tab-${tab}`}
        key={tab}
        className="t-fade-in"
      >
        {tab === "category" ? category : merchant}
      </div>
    </section>
  );
}
