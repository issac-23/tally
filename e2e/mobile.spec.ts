/**
 * Phone check (390px, touch): no page scrolls sideways, and every visible
 * link, button and field is at least 44px tall and wide. Uses the demo
 * account; finds nothing by class, only by element type.
 *
 * How it can fail: a layout change makes a page wider than the viewport, or a
 * control loses its `touch-target` class / min-height. The failure message
 * lists the offending controls.
 * Break check: delete `touch-target` from the logo link in top-nav.tsx.
 *
 * Writes e2e-artifacts/mobile-390.json (per route: overflow px, small
 * controls) after a full green run.
 */
import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});

const routes = [
  "/dashboard",
  "/transactions",
  "/transactions/new",
  "/transactions/import",
  "/settings",
];
const seen: Record<string, unknown> = {};

test.afterAll(() => {
  if (Object.keys(seen).length < routes.length) return;
  mkdirSync("e2e-artifacts", { recursive: true });
  writeFileSync(
    "e2e-artifacts/mobile-390.json",
    JSON.stringify(seen, null, 2) + "\n",
  );
});

for (const route of routes) {
  test(`390px: ${route}`, async ({ context, page, baseURL }) => {
    await context.addCookies([
      { name: "tally_demo", value: "1", url: baseURL! },
    ]);
    await page.goto(route, { waitUntil: "networkidle" });

    const { overflow, small } = await page.evaluate(() => {
      const de = document.documentElement;
      const small = [
        ...document.querySelectorAll(
          'a[href],button,input:not([type=hidden]),select,textarea,[role=slider]',
        ),
      ]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return (
            r.width > 0 &&
            getComputedStyle(el).visibility !== "hidden" &&
            (r.height < 43.5 || r.width < 43.5) &&
            // visually hidden file inputs and the like
            !el.closest("[hidden],.sr-only")
          );
        })
        .map((el) => {
          const r = el.getBoundingClientRect();
          const name = (
            el.getAttribute("aria-label") ||
            el.textContent ||
            ""
          )
            .trim()
            .slice(0, 30);
          return `${el.tagName.toLowerCase()} "${name}" ${Math.round(r.width)}x${Math.round(r.height)}`;
        });
      return { overflow: de.scrollWidth - de.clientWidth, small };
    });

    seen[route] = { overflow, small };
    expect(overflow, "horizontal scroll").toBeLessThanOrEqual(0);
    expect(small, "controls under 44px").toEqual([]);
  });
}
