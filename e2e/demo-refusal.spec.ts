/**
 * E2E for the demo's read-only refusal on the transactions list (#310): a
 * refused delete must say "This is a demo, so changes aren't saved." without
 * squeezing the row's name to nothing on a phone, and truncated names keep
 * their full text available.
 *
 * Break check: put `max-w-32` back on the error in
 * delete-transaction-button.tsx; the name-width assertion goes red.
 */
import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([{ name: "tally_demo", value: "1", url: baseURL! }]);
});

test("refused delete keeps the row name readable on a phone", async ({ page }) => {
  await page.goto("/transactions");

  await page.getByRole("button", { name: /^Delete / }).first().click();
  await page.getByRole("button", { name: /^Tap to confirm deleting / }).click();

  const message = page.getByText("This is a demo, so changes aren't saved.");
  await expect(message).toBeVisible();

  // The row that refused: the nearest ancestor holding a truncated name.
  const row = page.locator("div.flex-wrap", { has: message }).first();
  const name = row.locator("p.truncate").first();
  const box = await name.boundingBox();
  expect(box!.width).toBeGreaterThan(60);

  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollWidth).toBeLessThanOrEqual(390);
});

test("truncated transaction names expose their full text", async ({ page }) => {
  await page.goto("/transactions");
  const name = page.locator("p.truncate[title]").first();
  await expect(name).toHaveAttribute("title", /\S/);
  expect(await name.getAttribute("title")).toBe(await name.textContent());
});
