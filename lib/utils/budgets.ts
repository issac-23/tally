/**
 * How far into each category's monthly budget the user is.
 *
 * A budget covers a calendar month in the viewer's zone (the 1st through the
 * last day), not a trailing 30 days: "my food budget for March" is what
 * people mean, and it resets on the 1st.
 */

import type { BudgetRecord, TransactionRecord } from "@/lib/store/types";
import { monthKey, today } from "./calendar";

export type BudgetLevel = "ok" | "warning" | "over";

export interface BudgetUsage {
  categoryId: string;
  name: string;
  icon: string;
  color: string;
  /** The monthly cap. */
  budget: number;
  /** Spent in the category this calendar month. */
  spent: number;
  /** spent / budget: 1 is exactly on budget. */
  ratio: number;
  /** ok below 80%, warning from 80% up to and including 100%, over above it. */
  level: BudgetLevel;
}

/** A ratio as a whole percent; the bar clamps to 100, the status text does not. */
export const budgetPercent = (ratio: number, clamp = false): number =>
  clamp ? Math.min(100, Math.round(ratio * 100)) : Math.round(ratio * 100);

const toCents = (amount: number) => Math.round(amount * 100);

/**
 * One entry per budget, worst first. Spending with no category, or in a
 * category without a budget, isn't counted anywhere.
 *
 * shortcut: counts expense rows dated in this month, so a recurring
 * commitment last logged in an earlier month isn't counted until it is logged
 * again; project standing commitments into the month if users budget around them.
 */
export function budgetUsage(
  budgets: BudgetRecord[],
  transactions: Pick<TransactionRecord, "amount" | "date" | "category_id">[],
  now: Date,
  timeZone?: string
): BudgetUsage[] {
  // A day key starts with its month key. A row dated after the viewer's today
  // isn't spent yet, as in the other windows.
  const todayKey = today(now, timeZone);
  const month = `${monthKey(now, timeZone)}-`;
  const spentCents = new Map<string, number>();
  for (const t of transactions) {
    if (t.category_id === null || !t.date.startsWith(month) || t.date > todayKey) continue;
    spentCents.set(t.category_id, (spentCents.get(t.category_id) ?? 0) + toCents(t.amount));
  }

  const usage: BudgetUsage[] = [];
  for (const b of budgets) {
    // Hidden from the viewer, which the ownership trigger should make impossible.
    if (!b.category) continue;
    const cap = toCents(b.amount);
    const spent = spentCents.get(b.category_id) ?? 0;
    // Compared in whole cents, so 80% of a budget is exactly 80% and not
    // 79.999...% after adding up floats.
    const level: BudgetLevel = spent > cap ? "over" : spent * 5 >= cap * 4 ? "warning" : "ok";
    usage.push({
      categoryId: b.category_id,
      name: b.category.name,
      icon: b.category.icon,
      color: b.category.color,
      budget: cap / 100,
      spent: spent / 100,
      ratio: spent / cap,
      level,
    });
  }

  return usage.sort(
    (a, b) =>
      b.ratio - a.ratio ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
      (a.categoryId < b.categoryId ? -1 : a.categoryId > b.categoryId ? 1 : 0)
  );
}
