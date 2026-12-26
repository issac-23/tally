/**
 * E2E for the transactions list's Edit links: scrolling the list must not
 * request every edit page. Each prefetch runs the proxy, and signed in that
 * is a Supabase auth call, all for pages nobody opened.
 *
 * Break check: drop `prefetchEdit={false}` in transaction-browser.tsx; this goes red
 * with a request per row.
 */
import { expect, test } from "@playwright/test";

test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([{ name: "tally_demo", value: "1", url: baseURL! }]);
});

test("scrolling the list requests no edit page, and an Edit link still opens one", async ({ page }) => {
  const requested = new Set<string>();
  page.on("request", (r) => {
    const { pathname } = new URL(r.url());
    if (pathname.endsWith("/edit")) requested.add(pathname);
  });
  await page.goto("/transactions", { waitUntil: "networkidle" });
  const links = page.getByRole("link", { name: /^Edit / });
  await links.last().scrollIntoViewIfNeeded();
  await page.waitForTimeout(1000);
  expect([...requested]).toEqual([]);

  await links.last().click();
  await expect(page).toHaveURL(/\/transactions\/.+\/edit$/);
  expect(requested.size).toBe(1);
});
