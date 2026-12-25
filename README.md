# tally

A personal finance tracker that shows how long your savings will last
at your current spending rate. Sign in with Google, log expenses, and
see your runway projected forward with a dotted line marking when you'd hit
zero (1Y by default, 6M and 2Y on the chart).

**[Open the live demo](https://tally-issac.vercel.app/demo)**, one click, no
sign-in: it drops you straight into a read-only sample account. (The
[landing page](https://tally-issac.vercel.app) has the same "Try the demo"
button.)

![tally screenshot](./tally-screenshot.png)

## What it does

I built tally because I wanted one specific thing from a budget app:
a clear answer to "how long can I keep spending like this?" Most apps
I tried buried that answer behind income/expense balancing or didn't
have it at all. Tally puts it front and center. The dashboard leads
with a color-coded runway indicator, a savings projection line chart
with a depletion marker, and breakdowns of where the money actually
goes by category and by merchant.

The repo is open source but the data isn't. Per-user data isolation
is enforced by Postgres Row Level Security, so the public code can't
be used to read another user's numbers even if I made a mistake in
app-layer filtering.

## Stack

- **Framework:** Next.js 16 with App Router, TypeScript
- **Styling:** Tailwind CSS v4 with custom design tokens
- **Auth:** Supabase Auth with Google OAuth
- **Database:** Supabase Postgres with Row Level Security
- **Charts:** Recharts
- **Tests:** Vitest for unit tests and the `*.e2e.test.ts` flow tests,
  Playwright for browser tests in `e2e/`
- **Deployment:** Vercel

## Features

**The core idea**

- Color-coded runway indicator (healthy / watch / tight / critical)
  showing how long current savings will last at the current burn rate
- Savings projection line chart (6M, 1Y or 2Y) with a red depletion marker
  if you'd hit zero within the window
- Vs-prior-30-days spending delta with red-up / green-down semantics

**The basics**

- Google sign-in with per-user data isolation
- Add and delete expenses (amount, category, merchant, date, notes)
- Spending breakdowns by category and by merchant, each as a donut
  with a list of progress bars
- Recurring expenses count as a monthly commitment; stop one when you cancel
  it and it leaves your runway while its history stays
- Income sources (salary and others, each with its pay day) on the
  settings page, alongside savings
- Monthly budget per category, with a dashboard warning when a category
  is near its limit or over it
- Next-30-days panel listing upcoming recurring charges and income
- Export transactions to CSV, and import transactions from a CSV file
- Responsive layout for mobile and desktop

**The demo**

- "Try the demo" opens a read-only sample account, so nobody has to sign in
  to see the app. Its dates are worked out from today, so the runway and
  projection are always populated
- Changes are turned down with a message, and the demo never talks to
  Supabase, so there is no demo data to clean up or leak
- A signed-in user always sees their own account, even if they opened the
  demo first

![tally dashboard breakdowns](./tally-dashboard.png)

## Running locally

You'll need a free Supabase project.

```bash
git clone https://github.com/issac-23/tally
cd tally
npm install
cp .env.example .env.local
# Fill in your Supabase URL and anon key
# Apply the migrations below in order
npm run dev
```

Then open http://localhost:3000.

### Database migrations

The schema and RLS policies live in `supabase/migrations/`. There is no
migration runner: apply each file by hand, in the Supabase SQL editor,
in this order:

1. `001_profiles.sql`
2. `002_categories.sql`
3. `003_transactions.sql`
4. `004_lucide_icons.sql`
5. `005_recurrence.sql`
6. `006_income_sources.sql`
7. `007_heartbeat.sql`
8. `008_input_limits.sql`
9. `009_commitment_end.sql`
10. `010_budgets.sql`
11. `011_income_pay_day.sql`
12. `012_income_date_bounds.sql`
13. `013_db_hardening.sql`
14. `014_validate_and_unique_names.sql`
15. `015_dedupe_category_names.sql`
16. `016_import_transactions_chunk.sql`
17. `017_import_in_one_statement.sql`

### Google sign-in

Sign-in uses Google OAuth through Supabase Auth.

1. In Google Cloud Console, create an OAuth client (Web application) and
   add `https://<your-project-ref>.supabase.co/auth/v1/callback` as an
   authorized redirect URI.
2. In the Supabase dashboard, under Authentication > Providers, enable
   Google and paste in the client ID and secret.
3. Under Authentication > URL Configuration, set the Site URL and add
   `http://localhost:3000/auth/callback` and your production
   `/auth/callback` URL to the redirect allow list. After sign-in the
   app exchanges the code at `app/auth/callback/route.ts` and sends the
   user to `/dashboard`.

### Local fixtures (optional)

Set `TALLY_DEV_FIXTURES=1` in `.env.local` to replace Supabase with
seeded fake data (`lib/dev/fixtures.ts`), so the signed-in screens open
without Google sign-in. It is ignored in production builds. Leave it
unset to use real data.

## Tests

- `npm run test:run`: Vitest unit and flow tests (`**/*.test.ts`).
- `npm run check`: the same checks CI runs (tests, `tsc --noEmit`, lint,
  build, and the no-fixtures check).
- `npm run test:e2e`: Playwright tests in `e2e/`. It builds the app and
  starts it on port 3110 itself. Run `npx playwright install` once to get
  the browsers.

The Playwright suite runs locally only. `.github/workflows/ci.yml` does
not run it. Some tests write output to `e2e-artifacts/`, which is tracked
in git, so a run can show up as changes there.

## What I learned

- **Row Level Security as the actual security boundary.** Trusting
  the database to enforce per-user isolation instead of trusting
  application code to filter rows. The open-source-code-private-data
  model is only possible because RLS catches mistakes the app layer
  might miss.
- **Server vs client components in App Router.** The pattern of
  fetching data on the server, doing aggregation in pure functions,
  and rendering small client islands for interactivity. Recharts has
  to be client because it touches the DOM, but the data prep stays
  on the server.
- **Pure functions are how you actually test things.** All the math
  (runway, projection, category and merchant aggregation, period
  comparison) lives in plain TS files with no React, no Supabase, no
  DOM. That made unit-testing edge cases trivial: empty inputs,
  divide-by-zero, fractional depletion months, threshold boundaries.
- **Tests catch real bugs, not just regressions.** The spending util
  was silently dropping today's transactions for any user in a
  timezone west of UTC because `new Date("YYYY-MM-DD")` parses as UTC
  midnight while the threshold used local midnight. The test failed
  the moment it ran in EDT, surfaced the bug, prompted the fix.
