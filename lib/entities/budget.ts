/** Writing monthly budgets: set (create or change) and remove. */

import { positiveMoney } from "@/lib/utils/fields";
import { MAX_BUDGETS, rowLimitMessage } from "@/lib/utils/limits";
import { canUseCategory } from "./category-access";
import { fail, failStore, ok, PAGES, type Store, type WriteResult } from "./write";

const MESSAGES = {
  rowLimit: rowLimitMessage(MAX_BUDGETS, "budgets"),
};

// Budgets are set in Settings and drawn on the dashboard.
function changed(): WriteResult {
  return ok(PAGES.dashboard, PAGES.settings);
}

/**
 * Give a category a monthly budget, or change the one it has. The amount is
 * rounded to cents the way every other amount is.
 */
export async function setBudget(
  store: Store,
  userId: string,
  categoryId: string,
  amount: number | string
): Promise<WriteResult> {
  if (!categoryId) return fail("Pick a category.");

  const money = positiveMoney(amount);
  if (!money.ok) return fail(money.error);

  const usable = await canUseCategory(store, userId, categoryId);
  if (!usable.ok) return failStore("setBudget", usable.error, MESSAGES);

  const saved = await store.budgets.set(userId, categoryId, money.value);
  if (!saved.ok) return failStore("setBudget", saved.error, MESSAGES);

  return changed();
}

export async function removeBudget(
  store: Store,
  userId: string,
  categoryId: string
): Promise<WriteResult> {
  if (!categoryId) return fail("Missing category id.");

  const removed = await store.budgets.remove(userId, categoryId);
  if (!removed.ok) return failStore("removeBudget", removed.error);

  return changed();
}
