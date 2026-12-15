import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  session: { kind: "user", user: { id: "u" }, store: {} } as unknown,
  fixtures: false,
  get: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("@/lib/session", () => ({
  requireSession: async () => {
    if ((h.session as { kind: string }).kind === "anonymous") throw new Error("REDIRECT");
    return h.session;
  },
  viewerTimeZone: async () => "UTC",
}));
vi.mock("@/lib/supabase/server", () => ({ fixturesEnabled: () => h.fixtures }));
vi.mock("@/components/forms/expense-form", () => ({ ExpenseForm: () => null }));
vi.mock("@/components/forms/repeat-control", () => ({ RepeatControl: () => null }));

import EditTransactionPage from "./page";

const UUID = "11111111-1111-4111-8111-111111111111";
const render = (id: string) => EditTransactionPage({ params: Promise.resolve({ id }) });

function sessionOf(kind: "user" | "demo" | "anonymous") {
  h.get.mockResolvedValue({ ok: true, value: null });
  h.session =
    kind === "anonymous"
      ? { kind }
      : {
          kind,
          user: { id: "u" },
          store: {
            transactions: { get: h.get },
            categories: { listVisible: async () => ({ ok: true, value: [] }) },
          },
        };
}

describe("edit transaction page id guard", () => {
  beforeEach(() => {
    h.fixtures = false;
    h.get.mockReset();
  });

  it("404s a non-uuid id for a real session without querying", async () => {
    sessionOf("user");
    await expect(render("fx-1")).rejects.toThrow("NOT_FOUND");
    expect(h.get).not.toHaveBeenCalled();
  });

  it("lets a demo session read its readable ids", async () => {
    sessionOf("demo");
    await expect(render("demo-tx-1")).rejects.toThrow("NOT_FOUND");
    expect(h.get).toHaveBeenCalled();
  });

  it("lets dev fixtures read their readable ids", async () => {
    sessionOf("user");
    h.fixtures = true;
    await expect(render("fx-tx-1")).rejects.toThrow("NOT_FOUND");
    expect(h.get).toHaveBeenCalled();
  });

  it("redirects a signed-out visitor before judging the id", async () => {
    sessionOf("anonymous");
    await expect(render("junk")).rejects.toThrow("REDIRECT");
    await expect(render(UUID)).rejects.toThrow("REDIRECT");
  });
});
