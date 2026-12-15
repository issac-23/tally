/**
 * E2E for the read-only demo dashboard (issue #177): the pen on the trace,
 * the 6M/1Y/2Y range row, and light-only / scrollbar behaviour.
 *
 * Tests find things by role and accessible name only, so layout, logo and
 * card restyles don't break them.
 *
 * How each test can fail (each was broken locally once to prove it goes red):
 *
 *  pen keyboard  - arrows stop moving the pen / change by the wrong sign
 *                  (onKeyDown in runway-projection.tsx); Home/End don't hit
 *                  0 / ceiling; Reset doesn't restore the average.
 *                  Break check: swap ArrowUp/ArrowDown signs.
 *  pen mouse     - pointer capture or move handler broken, so a real drag
 *                  leaves aria-valuenow unchanged; drag direction inverted.
 *                  Break check: make onPointerMove a no-op.
 *  range row     - buttons missing, aria-pressed not following the click,
 *                  or the chart ignoring the horizon (its summary label,
 *                  which names the end month, stays the same).
 *                  Break check: stop passing `horizon` into the view.
 *  light only    - a theme control comes back, a `dark` class or
 *                  data-theme lands on <html>, a saved tally-theme=dark is
 *                  honoured, or an OS dark preference flips the page.
 *                  Break check: put className "dark" on <html>.
 *  scrollbar     - scrollbar-color goes back to `auto` (an opaque track
 *                  over the paper grid) or color-scheme stops being light.
 *                  Break check: delete scrollbar-color from :root.
 *
 * Not covered: touch drag, exact pixel position of the pen, real scrollbar
 * paint (headless Chromium may use overlay bars; only the computed style
 * is checked).
 */
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";

const seen: Record<string, unknown> = {};

test.beforeEach(async ({ context, page, baseURL }) => {
  await context.addCookies([
    { name: "tally_demo", value: "1", url: baseURL! },
  ]);
  await page.goto("/dashboard", { waitUntil: "networkidle" }); // hydrated before clicks
});

test.afterAll(() => {
  // Only a full green run may replace the committed artifact.
  if (Object.keys(seen).length < 5) return;
  mkdirSync("e2e-artifacts", { recursive: true });
  writeFileSync(
    "e2e-artifacts/chart-pen-range-light.json",
    JSON.stringify(seen, null, 2) + "\n",
  );
});

const pen = (page: Page) =>
  page.getByRole("slider", { name: "Monthly spending to try" });
const value = async (page: Page) =>
  Number(await pen(page).getAttribute("aria-valuenow"));
const reset = (page: Page) => page.getByRole("button", { name: "Reset" });

test("pen moves with the keyboard", async ({ page }) => {
  await expect(pen(page)).toBeVisible();
  const start = await value(page);
  const max = Number(await pen(page).getAttribute("aria-valuemax"));

  await pen(page).focus();
  await page.keyboard.press("ArrowDown"); // down the paper = more spending
  const more = await value(page);
  expect(more).toBeGreaterThan(start);
  await expect(reset(page)).toBeVisible();

  await page.keyboard.press("ArrowUp");
  expect(await value(page)).toBe(start);

  await page.keyboard.press("Home");
  expect(await value(page)).toBe(0);
  await page.keyboard.press("End");
  expect(await value(page)).toBe(max);

  await reset(page).click();
  expect(await value(page)).toBe(start);
  seen.penKeyboard = { start, afterDown: more, max };
});

test("pen moves with a mouse drag", async ({ page }) => {
  const start = await value(page);
  const box = (await pen(page).boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;

  // Up first: less spending. Small moves so neither end clamps.
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 10, { steps: 5 });
  await page.mouse.up();
  const up = await value(page);
  expect(up).toBeLessThan(start);
  await expect(reset(page)).toBeVisible();

  const box2 = (await pen(page).boundingBox())!;
  const x2 = box2.x + box2.width / 2;
  const y2 = box2.y + box2.height / 2;
  await page.mouse.move(x2, y2);
  await page.mouse.down();
  await page.mouse.move(x2, y2 + 25, { steps: 5 });
  await page.mouse.up();
  expect(await value(page)).toBeGreaterThan(up);
  seen.penMouse = { start, afterDragUp: up, afterDragDown: await value(page) };
});

test("range row switches the chart window", async ({ page }) => {
  const row = page.getByRole("group", { name: "Projection range" });
  const chart = page.getByRole("img", { name: /^Savings projection:/ });
  const summaries: Record<string, string> = {};

  for (const label of ["6M", "1Y", "2Y"]) {
    await row.getByRole("button", { name: label, exact: true }).click();
    for (const other of ["6M", "1Y", "2Y"]) {
      await expect(
        row.getByRole("button", { name: other, exact: true }),
      ).toHaveAttribute("aria-pressed", String(other === label));
    }
    summaries[label] = (await chart.getAttribute("aria-label"))!;
  }
  // Each window ends in a different month, so the summary must differ.
  expect(new Set(Object.values(summaries)).size).toBe(3);
  seen.range = summaries;
});

test.describe("light only", () => {
  test.use({ colorScheme: "dark" }); // an OS dark preference must not apply

  test("no theme control, no dark class, saved dark ignored", async ({
    page,
  }) => {
    // Plant the old choice, then load again.
    await page.evaluate(() => localStorage.setItem("tally-theme", "dark"));
    await page.reload();

    await expect(
      page.getByRole("button", { name: /theme|dark|system/i }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("radio", { name: /theme|dark|light|system/i }),
    ).toHaveCount(0);

    const state = await page.evaluate(() => ({
      htmlClass: document.documentElement.className, // hashed names, not recorded
      dataTheme: document.documentElement.getAttribute("data-theme"),
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
      background: getComputedStyle(document.body).backgroundColor,
      saved: localStorage.getItem("tally-theme"),
    }));
    expect(state.htmlClass).not.toMatch(/dark/);
    expect(state.dataTheme).toBeNull();
    expect(state.colorScheme).toBe("light");
    expect(state.background).toBe("rgb(230, 236, 228)"); // paper, not ink
    expect(state.saved).toBeNull(); // leftover value is cleaned up
    const { htmlClass: _omit, ...stable } = state;
    void _omit;
    seen.lightOnly = stable;
    await page.screenshot({
      path: "e2e-artifacts/chart-pen-range-light.png",
      fullPage: true,
    });
  });

  test("scrollbar has a clear track", async ({ page }) => {
    const sb = await page.evaluate(
      () => getComputedStyle(document.documentElement).scrollbarColor,
    );
    expect(sb).not.toBe("auto");
    expect(sb).toMatch(/rgba\(0, 0, 0, 0\)$/); // thumb, then transparent track
    seen.scrollbarColor = sb;
  });
});
