import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { buildDemoData } from "@/lib/demo/data";
import { fixtureData, SCENARIOS } from "@/lib/dev/fixtures";
import type { MemoryData } from "@/lib/store/memory-store";
import { PRESETS, presetRows } from "./presets";

// Read the seed the way Postgres would see it, so a change there fails here.
const migration = readFileSync("supabase/migrations/002_categories.sql", "utf8");
const seeded = [
  ...migration.matchAll(/\(null,\s*'([^']+)',\s*'(#[0-9A-Fa-f]{6})',\s*'([^']+)',\s*true\)/g),
].map(([, name, color, icon]) => ({ name, color, icon }));

describe("PRESETS", () => {
  it("matches the categories migration 002 seeds, in order", () => {
    expect(seeded.length).toBeGreaterThan(0);
    expect(PRESETS.map(({ name, color, icon }) => ({ name, color, icon }))).toEqual(seeded);
  });

  it("gives every preset a distinct id", () => {
    expect(new Set(presetRows("x", "t").map((c) => c.id)).size).toBe(seeded.length);
  });
});

/** Every category a row points at must be one the account can see. */
function expectKnownCategories(data: MemoryData) {
  const ids = new Set(data.categories.map((c) => c.id));
  for (const t of data.transactions) {
    if (t.category_id !== null) expect(ids.has(t.category_id)).toBe(true);
  }
  for (const b of data.budgets ?? []) expect(ids.has(b.category_id)).toBe(true);
}

describe("seeded data", () => {
  it("only uses categories the demo account has", () => {
    expectKnownCategories(buildDemoData(new Date(2026, 10, 9, 12)));
  });

  it.each(SCENARIOS)("only uses categories the %s fixture has", (scenario) => {
    expectKnownCategories(fixtureData(scenario));
  });

  it("gives the demo the preset categories under their real names", () => {
    const names = buildDemoData().categories.filter((c) => c.is_preset).map((c) => c.name);
    expect(names).toEqual(seeded.map((s) => s.name));
  });

  it("keeps same-day demo rows in creation order past 60 rows", () => {
    const rows = buildDemoData(new Date(2026, 10, 9, 12)).transactions;
    const stamps = rows.map((t) => t.created_at);
    expect(new Set(stamps).size).toBe(stamps.length);
    const byId = [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at));
    const seq = (id: string) => Number(id.replace("demo-tx-", ""));
    for (let i = 1; i < byId.length; i++) {
      if (byId[i].date === byId[i - 1].date) expect(seq(byId[i].id)).toBeGreaterThan(seq(byId[i - 1].id));
    }
  });
});
