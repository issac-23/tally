# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary: the author, tracking their own spending and savings. Equally important: recruiters and reviewers who open the public read-only demo and judge the craft behind it. Open to anyone else who wants a runway-first budget tracker (sign in with Google).

## Product Purpose

Answers one question: "how long can I keep spending like this?" Shows how many months savings last at the current spending rate, with a 12-month projection and breakdowns of where the money goes. Success: the runway answer is understood at a glance, and a first-time visitor sees a product built with care and competence.

## Positioning

Runway first. Most budget apps bury "how long will my savings last" behind income/expense balancing; tally leads with it.

## Operating Context

Logged-in users add expenses and income (including recurring items), import/export CSV, set monthly category budgets and review the next 30 days of recurring charges. Visitors enter through "Try the demo" (/demo), a read-only sample account that refuses writes with "This is a demo, so changes aren't saved."

## Capabilities and Constraints

- Look: a light-only "Drum Recorder" (chart-paper grid, ink text, one blue pen, Barlow and Barlow Condensed); details in DESIGN.md. A logo redesign (#182) and layout/legibility changes (#181) were still pending when this was written.
- Next.js App Router, Tailwind v4 with custom tokens, Supabase auth (Google OAuth) and Postgres with Row Level Security, Recharts, deployed on Vercel.
- Runway indicator (healthy / watch / tight / critical), projection chart with depletion marker, category and merchant breakdowns, recurring commitments with stop, budgets with dashboard warning, upcoming charges, CSV import/export, settings.
- The demo account has no budgets, so the budget warning is not visible there.

## Brand Commitments

Binding (confirmed by the author): the runway answer leads the dashboard; the no-sign-in read-only demo stays; no fabricated proof anywhere; responsive from mobile (~390px) to desktop.

## Evidence on Hand

Live demo and a README screenshot (`tally-screenshot.png`). No testimonials, user counts or benchmarks exist; do not invent any.

## Product Principles

1. The runway answer comes before everything else.
2. A visitor must be able to evaluate the product without signing up.
3. Show only real data and real claims.
4. The interface must work on a phone as well as a desktop.
5. The craft should be visible to a reviewer without explanation.
