/**
 * What the in-memory stores (the demo and the dev fixtures) share: the preset
 * categories migration 002 seeds, and a deterministic random source.
 * presets.test.ts parses the migration and fails if this list drifts from it.
 */

import type { CategoryRow } from "@/lib/store/memory-store";

/** `key` is only for building synthetic ids (`cat-${key}`); the rest is the migration's. */
export const PRESETS: ReadonlyArray<
  Omit<CategoryRow, "id" | "created_at" | "user_id" | "is_preset"> & { key: string }
> = [
  { key: "food", name: "Food", color: "#D4722A", icon: "utensils" },
  { key: "groceries", name: "Groceries", color: "#3D9A6B", icon: "shopping-cart" },
  { key: "housing", name: "Housing", color: "#C49A0A", icon: "home" },
  { key: "transport", name: "Transport", color: "#5A8A9A", icon: "car" },
  { key: "fun", name: "Entertainment", color: "#A0728A", icon: "tv" },
  { key: "shopping", name: "Shopping", color: "#E8A55A", icon: "shopping-bag" },
  { key: "health", name: "Health", color: "#B83232", icon: "heart" },
  { key: "bills", name: "Bills", color: "#7C6A5A", icon: "zap" },
  { key: "subscriptions", name: "Subscriptions", color: "#C75C1A", icon: "smartphone" },
  { key: "other", name: "Other", color: "#B5A090", icon: "tag" },
];

/** The preset rows with ids `${idPrefix}-${key}`, owned by nobody. */
export function presetRows(idPrefix: string, createdAt: string): CategoryRow[] {
  return PRESETS.map(({ key, ...p }) => ({
    ...p,
    id: `${idPrefix}-${key}`,
    user_id: null,
    is_preset: true,
    created_at: createdAt,
  }));
}

/** Deterministic, so a reload shows the same numbers. */
export function mulberry32(seed: number): () => number {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
