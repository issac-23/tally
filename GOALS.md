# Goals

A runway-first personal finance tracker that answers "how long can I keep spending like this?" and doubles as a public showcase of the author's craft.

## Success looks like

- The runway answer is understood at a glance and leads the dashboard. [from repo]
- A first-time visitor can evaluate the product through the read-only demo without signing up, and sees a product built with care. [from repo]
- Only real data and real claims appear: no fabricated proof, and no dev fixtures in a production build (`npm run verify:no-fixtures`). [from repo]
- The interface works from about 390px wide to desktop (`e2e/mobile.spec.ts`). [from repo]
- One user's data is never readable by another, enforced by Postgres Row Level Security. [from repo]
- `npm run check` passes, and CI runs the same checks. [from repo]
- Recruiters and reviewers who open the demo come away positive. [inferred]

## Subsystems

- Runway, projection and breakdown maths (`lib/utils`, `lib/entities`): Vitest unit and flow tests via `npm run test:run`.
- Recurring series (stop, resume, series identity, see ADR 0001): `*.e2e.test.ts` flow tests under `lib/`.
- Demo mode (`app/demo`, `lib/demo`): `app/demo/route.test.ts`, `e2e/demo-refusal.spec.ts`.
- Auth and sessions (`lib/supabase`, `proxy.ts`): `lib/supabase/middleware.test.ts`, `lib/session.test.ts`.
- Database schema and RLS (`supabase/migrations`): no automated check found.
- Charts and layout: `e2e/chart.spec.ts`, `e2e/mobile.spec.ts`, run locally with `npm run test:e2e`.
- Attribution guard: `scripts/check-attribution.test.ts` and `attribution-guard.yml`.

## Not goals

None stated in the docs.

## Decisions (Issac, 2026-12-31)

- Left to me ("whatever is best"). Defaults chosen: run the Playwright suite in CI, since AGENTS.md prefers E2E; the demo audience is the only measure, no user-count target.

## Still open

- How to verify the hand-applied migrations: still open.
