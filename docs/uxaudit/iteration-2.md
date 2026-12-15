# uxaudit iteration 2

**Provisional.** Audited git SHA `25c594206393c0755d997e51a9201e8d5363eda0` (the local `main` the session started from: `origin/main` at `c1fd79b` plus the two unmerged light-theme commits `3cd0077` and `25c5942` from #183). This PR itself contains no app changes. The other redesign PRs (cohesion, logo, landing, pages, colours, polish) had not landed, so these numbers measure the pre-redesign app and must be re-run after they merge.

Run on `http://localhost:3111/demo` (`next dev -p 3111` from the worktree). The issue text says `:3000`; that port was taken by another dev server. Viewport `desktop` (1440x900), scenario mode `locked` (iteration-1's `project-context.json` reused, so the measuring stick is the same).

Iteration-1 results were found at `C:\Users\issac\tally\.agents\uxaudit\tally\iteration-1` (gitignored, not in the repo).

## Result

| | iteration-1 | iteration-2 |
|---|---|---|
| passed | 30 | **36** |
| failed | 3 | 3 |
| unverifiable | 8 | **2** |
| total | 41 | 41 |
| UX band | 14/24 pass | 19/24 pass |
| UI risk band | 16/17 pass | 17/17 pass |

Most of the gain is the six journeys that iteration-1 could not judge because the capture was broken. Those now have real evidence.

## Before and after, per check

Only checks whose result changed, plus every check that is not a pass now. Every other check with a result (all 17 ai-slop, plus value-prop, copy, craft, first-impression, hierarchy, vague-button, empty-state, excise and two accessibility checks) passed in both.

| check | iteration-1 | iteration-2 | note |
|---|---|---|---|
| journey: browse-transactions | fail | pass | |
| journey: exit-demo | fail | pass (re-captured with a /dashboard visit after exiting) | iteration-1 ran signed in as the fixture user; the demo's "Exit demo" link now works as the journey intends |
| journey: explore-projection | unverifiable | **fail** | see Found 1 |
| journey: import-csv | unverifiable | pass | file now picked; preview shows 3 to add, 1 rejected; demo confirm is refused with a message |
| journey: landing-to-demo | unverifiable | pass | cold start, one click to the demo |
| journey: log-expense | unverifiable | pass | category chosen, submit enabled, demo refusal shown in-form |
| journey: read-runway | pass | pass | first capture was judged fail (chart caught mid-draw); re-captured with a 4 s wait and the By merchant tab, now pass, see Found 2 |
| journey: stop-recurring | unverifiable | pass | Stop repeating reached and activated; demo refusal shown |
| journey: update-settings | unverifiable | unverifiable | re-captured: savings, a budget and a custom category saved with a visible demo refusal each; the Add income form was opened but not submitted |
| first-time-user-experience | unverifiable | pass | real cold start: landing, one click on Try the demo, populated dashboard |
| desirability/delight-moments | fail | pass | |
| usability/system-status-visibility | pass | **fail** | judge: no app-level status (saving, last updated), close call |
| usability/feature-consistency | unverifiable | unverifiable | needs reference pages the capture does not supply |
| accessibility/font-hierarchy | pass | **fail** | L1 script: `h1 (11px) is barely larger than body (16px)` |

## What was wrong with the iteration-1 capture

| journey | problem | fix (in `scripts/uxaudit/`) |
|---|---|---|
| import-csv | plugin has no file-pick action, script stopped at the click | own runner adds `upload`; `sample-import.csv` has 3 valid rows and 1 bad category |
| log-expense | no category chosen, submit stayed disabled | runner adds `select`; picks Food & Drink |
| update-settings | typed values but never changed one | sets savings to 15000 and a budget to 450, then saves |
| stop-recurring | amount typed but never saved or stopped | opens a recurring row and clicks Stop repeating |
| landing-to-demo, first-time | not a cold start | see below |

Cold start: the plugin's `openTarget` loads the starting URL first and clears cookies afterwards, so the page has already set its cookie. The runner opens a fresh browser context and visits the start URL with nothing stored. Separately, iteration-1's evidence (signed-in "Alex Rivera", "Sign out", a Netflix row that the demo data does not have) shows the app was running with dev fixtures, where every visitor counts as signed in and `/` redirects to `/dashboard`. This is inferred from the evidence, not confirmed. Iteration-2 ran with no `.env.local`, so the real demo path was used. That means exit-demo, landing and first-time are not like-for-like with iteration-1.

The four journeys that were not broken (browse-transactions, exit-demo, explore-projection, read-runway) were ported with selectors updated to the real demo data.

## Run notes

- The plugin's L1/L2 and L3/L4 pipeline ran as documented, except journey capture (own runner, same `NNN.png` + `steps.json` layout) and a missing `PYTHONUTF8=1` (below). Reconciler and Proposer were not run.
- 10 L3 and 10 L4 judge subagents were dispatched. One L4 judge hit a rate limit and was resumed. One L3 check (`ai-slop/emoji-feel`) was missed in the first dispatch and judged afterwards (pass).
- `accessibility/axe-core` has no result in either iteration.
- `completed_steps` in `steps.json` can exceed `total_steps`; the runner counts the initial and final frames as steps.

## Plugin failures on Windows (not patched)

1. `generate_dashboard.py` cannot start:

```
Traceback (most recent call last):
  File "C:\Users\issac\.claude\plugins\cache\gotalab-uxaudit\uxaudit\0.1.0\skills\uxaudit\scripts\generate_dashboard.py", line 25, in <module>
    import fcntl
ModuleNotFoundError: No module named 'fcntl'
```

`fcntl` is Unix-only. No dashboard was produced for iteration-2; `benchmark.json` is the output.

2. `run_all_checks.py` crashes when its output is redirected, because Python uses cp1252 and the script prints emoji:

```
File ".../run_all_checks.py", line 98, in main
    print("\U0001f9ea Validating check manifests...")
UnicodeEncodeError: 'charmap' codec can't encode character '\U0001f9ea' in position 0: character maps to <undefined>
```

Worked around with the `PYTHONUTF8=1` environment variable, no plugin edit.

## Found (not fixed; no app changes in this PR)

1. **"Try tighter spending" raises spending.** On the demo the real spend is $3,045/mo. The button moved the what-if to $10,000/mo, dropping the runway from "Indefinite" to about 2.7 months. The judge failed value delivery and feedback quality on this. Likely the button's target is computed from a "two months of savings" rule that exceeds current spend when the runway is already indefinite (`components/dashboard/projection-explorer.tsx`, the `tight` value). Judge finding, not reproduced by hand.
2. **read-runway "fail" was a capture artefact (resolved).** The judge saw the savings line as a short stub with the end dot unconnected. A viewport screenshot in a real browser, taken 0.5 s and 4.5 s after load, shows the full line from TODAY to DEC. The full-page screenshots in the journey likely caught the line mid-draw. The journey was re-captured with a 4 s wait and a click on the By merchant tab, and the re-judge passed all four axes. The judge still noted the chart redraws from zero after every scroll or click.
3. Judges noted: the Recent-transactions dates shift by a day between two frames (server and browser time zones may disagree); the Import and Export buttons jump about 300 px sideways when the export message appears; the stop-recurring result frame shows the top nav about 60 px low with the demo banner gone; the red outline on a valid budget value reads like an input error.
4. Judge's own caveats: update-settings and feature-consistency need more capture (income and category cards; reference pages). exit-demo never reloads `/dashboard` after exiting.

## Reproduce

Start the app with no `.env.local`, then for each file in `scripts/uxaudit/journeys/`:

```
node scripts/uxaudit/capture-journey.mjs scripts/uxaudit/journeys/<id>.json <evidence-dir> [--base http://localhost:3111]
```

The runner needs Playwright from the plugin's data dir (override with `UXAUDIT_PLAYWRIGHT_DIR`).
