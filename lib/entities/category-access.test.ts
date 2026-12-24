import { describe, it, expect } from "vitest";
import { canUseCategory } from "./category-access";
import { createFixtureStore } from "@/lib/dev/fixtures";
import type { Store, StoreResult } from "@/lib/store/types";
import type { CategoryRecord } from "@/lib/store/types";
import { OTHER as OTHER_USER_ID, USER as USER_ID } from "@/lib/test-support";


/** Answers every lookup with one fixed result, as if RLS had let it through. */
function storeFinding(result: StoreResult<CategoryRecord | null>): Store {
  return { categories: { find: async () => result } } as unknown as Store;
}

const category = (user_id: string | null, is_preset: boolean): CategoryRecord => ({
  id: "c1",
  user_id,
  is_preset,
  name: "x",
  icon: "tag",
  color: "#111111",
});

const unavailable = { ok: false, error: { kind: "category-unavailable" } };

describe("canUseCategory", () => {
  const store = createFixtureStore({ scenario: "full:categories" });

  it("allows a preset", async () => {
    expect(await canUseCategory(store, USER_ID, "cat-food")).toEqual({ ok: true, value: null });
  });

  it("allows the user's own category", async () => {
    expect(await canUseCategory(store, USER_ID, "cat-fx-books")).toEqual({ ok: true, value: null });
  });

  it("rejects an id that doesn't exist", async () => {
    expect(await canUseCategory(store, USER_ID, "cat-nope")).toEqual(unavailable);
  });

  it("rejects someone else's category even if the row comes back", async () => {
    const other = storeFinding({ ok: true, value: category(OTHER_USER_ID, false) });
    expect(await canUseCategory(other, USER_ID, "c1")).toEqual(unavailable);
  });

  it("passes a failed lookup on", async () => {
    const failed = { ok: false as const, error: { kind: "failed" as const, cause: new Error("boom") } };
    expect(await canUseCategory(storeFinding(failed), USER_ID, "x")).toEqual(failed);
  });
});
