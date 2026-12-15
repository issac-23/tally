// Journey capture for the uxaudit re-run (issue #189).
//
// Same input and evidence layout as the plugin's capture_journey.mjs
// (NNN.png frames + steps.json), plus the actions that script can't express:
//   select  { selector, value|label }   choose an <option>
//   upload  { selector, file }          set an <input type=file> (file is repo-relative)
// Every run opens a fresh browser context (no cookies, no storage) and visits
// the starting URL first, so a cold start is real: nothing is cleared after a
// page that has already set a cookie.
//
// usage: node capture-journey.mjs <journey.json> <evidence-dir> [--base http://localhost:3111]
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const pwDir =
  process.env.UXAUDIT_PLAYWRIGHT_DIR ??
  join(homedir(), ".claude/plugins/data/uxaudit-gotalab-uxaudit/node_modules");
const { chromium } = createRequire(join(pwDir, "x.js"))("playwright");

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const baseIdx = args.indexOf("--base");
const base = baseIdx >= 0 ? args.splice(baseIdx, 2)[1] : "http://localhost:3111";
const [journeyPath, outDir] = args;
if (!journeyPath || !outDir) {
  console.error("usage: node capture-journey.mjs <journey.json> <evidence-dir> [--base URL]");
  process.exit(1);
}

const journey = JSON.parse(readFileSync(journeyPath, "utf8"));
const viewport = journey.viewport?.width ? journey.viewport : { width: 1440, height: 900 };
const startUrl = new URL(journey.starting_path ?? "/", base).href;
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport, extraHTTPHeaders: { "Cache-Control": "no-cache" } });
const page = await ctx.newPage();
await page.goto(startUrl, { waitUntil: "networkidle", timeout: 30000 });

const steps = [];
let frame = 0;
let lastHash = null;
let run = 0;
const hashes = [];

async function shot(intent) {
  frame += 1;
  const name = String(frame).padStart(3, "0");
  await page.screenshot({ path: join(outDir, `${name}.png`), fullPage: journey.viewport_only !== true });
  const hash = createHash("sha1").update(readFileSync(join(outDir, `${name}.png`))).digest("hex").slice(0, 12);
  run = hash === lastHash ? run + 1 : 0;
  lastHash = hash;
  hashes.push(hash);
  return { screenshot: `${name}.png`, intent, frame_hash: hash, identical_to_previous: run > 0, identical_run_length: run };
}

const locate = (sel) =>
  sel.startsWith("text=") ? page.getByText(sel.slice(5), { exact: false }).first() : page.locator(sel).first();

await page.waitForTimeout(800);
steps.push({ idx: 0, action: "initial-load", status: "ok", ...(await shot("initial")) });

let failed = null;
for (const [i, step] of (journey.steps ?? []).entries()) {
  const rec = { idx: i + 1, action: step.action, status: "ok" };
  try {
    if (step.action === "navigate") {
      await page.goto(new URL(step.url, base).href, { waitUntil: "networkidle", timeout: 30000 });
      rec.url = step.url;
    } else if (step.action === "click") {
      const before = { url: page.url(), len: await page.evaluate(() => document.body.innerHTML.length) };
      await locate(step.selector).click({ timeout: 8000 });
      rec.selector = step.selector;
      if (step.expect_change) {
        const timeout = step.expect_change.timeout_ms ?? 5000;
        try {
          await page.waitForFunction(
            (b) => location.href !== b.url || Math.abs(document.body.innerHTML.length - b.len) > 20,
            before,
            { timeout }
          );
          rec.state_changed = true;
        } catch {
          rec.status = "no-state-change";
          rec.error = `click on ${step.selector} but no URL or DOM change within ${timeout}ms`;
        }
      }
    } else if (step.action === "type") {
      await locate(step.selector).fill(step.text ?? "");
      rec.selector = step.selector;
      rec.text_length = (step.text ?? "").length;
    } else if (step.action === "select") {
      await page.locator(step.selector).first().selectOption(step.value !== undefined ? { value: step.value } : { label: step.label });
      rec.selector = step.selector;
    } else if (step.action === "upload") {
      await page.locator(step.selector).first().setInputFiles(resolve(repoRoot, step.file));
      rec.selector = step.selector;
      rec.file = step.file;
    } else if (step.action === "wait") {
      if (step.selector) await locate(step.selector).waitFor({ state: "visible", timeout: 10000 });
      else await page.waitForTimeout(step.ms ?? 500);
    } else if (step.action === "scroll") {
      await page.evaluate((s) => (s.to === "bottom" ? window.scrollTo(0, document.body.scrollHeight) : s.to === "top" ? window.scrollTo(0, 0) : window.scrollBy(0, s.delta ?? 0)), step);
    } else if (step.action === "screenshot") {
      Object.assign(rec, await shot(step.name ?? `step-${i + 1}`));
    } else {
      throw new Error(`unknown action ${step.action}`);
    }
  } catch (e) {
    rec.status = "error";
    rec.error = `${e.name}: ${e.message}`.slice(0, 240);
    try {
      Object.assign(rec, await shot(`error-${i + 1}`));
    } catch {}
  }
  steps.push(rec);
  if (rec.status !== "ok") {
    failed = rec;
    break;
  }
}

steps.push({ idx: steps.length, action: "final-state", status: "ok", ...(await shot(failed ? "after-error" : "final")) });

const unique = new Set(hashes);
let maxRun = 0;
let cur = 0;
hashes.forEach((h, i) => {
  cur = i > 0 && h === hashes[i - 1] ? cur + 1 : 1;
  maxRun = Math.max(maxRun, cur);
});
writeFileSync(
  join(outDir, "steps.json"),
  JSON.stringify(
    {
      name: journey.name,
      goal: journey.goal,
      starting_url: startUrl,
      success_criteria: journey.success_criteria ?? "",
      viewport,
      cold_start: true,
      viewport_only: journey.viewport_only === true,
      total_steps: (journey.steps ?? []).length,
      completed_steps: steps.filter((s) => s.status === "ok" && s.action !== "initial-load" && s.action !== "final-state").length,
      failed_at: failed ? failed.idx : null,
      frame_diff: { total_frames: hashes.length, unique_frames: unique.size, max_identical_run: maxRun, capture_made_progress: unique.size >= 3 },
      steps,
      captured_at: new Date().toISOString(),
    },
    null,
    2
  )
);
await browser.close();
console.error(`[journey] ${journey.id}: ${failed ? `FAILED at step ${failed.idx} (${failed.error})` : "ok"}, ${hashes.length} frames`);
