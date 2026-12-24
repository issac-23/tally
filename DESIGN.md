---
name: tally
description: A light-only "Drum Recorder" runway tracker. Chart paper, ink, one blue pen. Answers "how long will my savings last" first.
colors:
  background: "#E6ECE4"
  surface: "#DAE2D7"
  surface-raised: "#EFF3EC"
  grid-fine: "#d4ddd1"
  grid-major: "#c5d1c1"
  foreground: "#14202B"
  foreground-muted: "#46525D"
  foreground-subtle: "#7A8590"
  border: "rgb(20 32 43 / 0.16)"
  border-strong: "rgb(20 32 43 / 0.34)"
  brand: "#1F4FBF"
  brand-light: "#2D5FD3"
  brand-subtle: "#D2DCEF"
  on-brand: "#FFFFFF"
  status-green: "#0B6B45"
  status-yellow: "#7D6000"
  status-orange: "#A4460C"
  status-red: "#B42318"
typography:
  display:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "30px"
    fontWeight: 600
  h1:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "22px"
    fontWeight: 600
  h2:
    fontFamily: "Barlow Condensed, Arial Narrow, sans-serif"
    fontSize: "18px"
    fontWeight: 600
  body:
    fontFamily: "Barlow, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 400
  label:
    fontFamily: "ui-monospace, SFMono-Regular, Cascadia Mono, Menlo, Consolas, monospace"
    fontSize: "11px"
    fontWeight: 500
---

# Design System: Tally

Source of truth is `app/globals.css` (tokens, grid, captions, motion), `app/layout.tsx` (fonts) and the components. If this file and the code disagree, the code wins; fix this file.

## Overview

Tally is a drum recorder: a strip of chart paper with a ruled grid, a single blue pen drawing the trace, and ink-dark instrument readouts. The runway answer is the loudest thing on the page and everything else stays quiet so that answer is believable.

There is one theme, light. `color-scheme: light` is set on `:root`; there is no theme switch. `app/layout.tsx` runs a one-time script that removes the old `tally-theme` key from localStorage, nothing more.

## Colors

All tokens live on `:root` in `app/globals.css`. Components read them as `bg-[var(--color-surface)]` and similar.

- **Paper** (`--color-background` #E6ECE4): the page ground. **Surface** (#DAE2D7) is the recessed fill, **Surface Raised** (#EFF3EC) is the lifted fill for lists and cards.
- **Grid** (`--grid-fine` #d4ddd1, `--grid-major` #c5d1c1): the rules drawn on the body, see Ground.
- **Ink** (`--color-foreground` #14202B): text, the Today line, the top rule of the readout strip. **Ink Muted** (#46525D) is secondary text and clears 4.5:1 on the paper. **Ink Subtle** (#7A8590) is decoration only: empty-state icons, rules, idle affordances, the scrollbar thumb. Never body text.
- **Hairlines** (`--color-border` ink at 16%, `--color-border-strong` at 34%): all dividers and cell borders are ink-tinted, not grey.
- **Pen Blue** (`--color-brand` #1F4FBF; hover `--color-brand-light` #2D5FD3; wash `--color-brand-subtle` #D2DCEF; text on it `--color-on-brand` #FFFFFF): the trace, the primary button, the active tab, the focus ring, text selection.
- **Status** (green #0B6B45, yellow #7D6000, orange #A4460C, red #B42318, each with a `-bg` tint): runway health, spending deltas and depletion only. They are never decoration.
- **Chart palette** (`--color-chart-1` to `-8`): category slices, never health. 1 is pen blue, 2 is ink, the rest are muted blues, slate, tan, steel and a plum.

**The Health-Only Rule.** Green, yellow, orange and red mean runway health or spending direction. Categories use the chart palette.

**The One-Pen Rule.** Pen blue marks what is live or actionable: the trace, the primary action, the active tab, focus. It is not a category colour.

## Typography

Two families, loaded in `app/layout.tsx` with `next/font/local` from `@fontsource` files:

- **Barlow** (400, 500, 600, 700), variable `--font-barlow`: body, buttons, labels and microcopy. Body is 16px, line-height 1.6.
- **Barlow Condensed** (600, 800), variable `--font-barlow-condensed`: the instrument face. The `.font-display` class gives it weight 600, line-height 1.1 and tabular numerals, and is used for the runway figure, money numerals and headings. The runway figure uses weight 800 (`font-extrabold`).
- **Mono** (`--font-mono`, a system stack, no font file): captions and panel indexes.

Scale tokens: `--text-display` 30px, `--text-h1` 22px, `--text-h2` 18px.

**The Instrument-Numerals Rule.** Large money figures and page titles use `.font-display`; controls and dense lists use Barlow.

## Ground: chart paper

The `body` background is a four-layer grid: major rules every 80px (`--grid-major`) over fine rules every 16px (`--grid-fine`), on the paper colour. The scrollbar track is transparent (`scrollbar-color` with the Ink Subtle thumb) so the grid shows behind the bar.

## Cells and captions

- **Ruled cells:** panels are bordered by hairlines, not shadows. The dashboard readout strip is a grid with a `--color-border` outline and an ink top rule. Lists sit on Surface Raised with a hairline border and a 4px-class radius (`rounded`). Empty states use a dashed `--color-border-strong` border.
- **`.cell-index`:** a 10px mono panel number (01, 02, ...) sitting on the cell's top hairline at the top right, on a paper-coloured patch. Decoration only, `aria-hidden`.
- **`.label-mono`:** 11px uppercase mono, weight 500, 0.08em tracking, Ink Muted. Used for the instrument captions.
- **`.label-bracket`:** draws `[ ` and ` ]` around a caption via `::before`/`::after`, with the brackets marked as non-spoken (`content: ... / ""`). Example: `[ RUNWAY ]`.

## Components

- **Primary button** (`.btn-primary`, defined once in `app/globals.css`): Pen Blue fill, white 500-weight label, 0.25rem radius, 150ms background transition. Hover is `--color-brand-light`. Disabled is a Surface fill with Ink Subtle text and a not-allowed cursor; never half-opacity blue.
- **Nav tabs** (`.t-tabs`, `.t-tab`, `.t-tabs-pill`): a sliding Pen Blue Wash pill behind the active tab, 250ms. Active text is Pen Blue, inactive is Ink Muted. The mobile row (`.t-tabs--stretch`) shares the destinations across the full width with 44px tabs.
- **Focus:** a 2px Pen Blue outline with a 2px offset on links, buttons, inputs, selects, textareas and sliders.
- **Touch:** `.touch-target` guarantees a 44px minimum hit area under 768px or on a coarse pointer.
- **Number inputs:** spin buttons are removed so money does not read as incrementing by 1.

## The pen (projection chart)

`components/charts/runway-projection.tsx` is the recorder. One dashed Pen Blue trace (stroke 2.25, dash 7 5) over hairline gridlines, an ink Today line (stroke 1.5, no history is recorded so the trace starts there), and a depletion marker where the projection reaches zero. The part of the trace after depletion is drawn in `--color-status-red`. The trace inks in from the Today line once on load.

## Motion

Short, tied to a state change, and switched off under `prefers-reduced-motion`. Tokens are on `:root`:

- Tabs and general ease: 250ms, `cubic-bezier(0.22, 1, 0.36, 1)` (`--tabs-dur`, `--tabs-ease`).
- Trace draw-in (`.t-trace-draw`): 600ms, `cubic-bezier(0.45, 0, 0.25, 1)`, even ink speed.
- Roll between values: 200ms (`--roll-dur`). Runway sentence fade (`.t-fade-in`) uses the tabs duration.
- Card reveal (`.t-reveal`): two tab durations, rising 8px, staggered 60ms by the inline `--i`.
- Chart skeleton (`.t-chart-skeleton`): 1.2s opacity pulse.
- Error shake (`.t-input.is-shaking`): 6px, 4px overshoot, 80ms and 60ms steps; the message reverts after 3000ms.
- Text swap (`.t-text-swap`): 150ms with a 4px shift and 2px blur.
- Success check (`.t-success-check`): 500ms draw, rotate, bob and blur.

## Logo

`components/ui/logo.tsx`: a Pen Blue rounded square with a bold white "T", in three sizes (sm 32px, md 36px, lg 56px), optionally followed by a bold "Tally" wordmark.

## Pending

Not in this document yet because they had not landed on the branch it was written from:

- A logo redesign (#182) will replace the plain "T" square.
- Layout and legibility changes (#181) will touch `app/globals.css`.

Re-read the code and update the Colors, Ground, Cells and Logo sections once those merge.

## Do's and Don'ts

- **Do** lead every screen with the answer to its question; runway first on the dashboard.
- **Do** keep status colours for health and spending direction only.
- **Do** use hairlines and the grid for structure instead of shadows.
- **Don't** add a second accent colour.
- **Don't** use Ink Subtle for text that has to be read.
- **Don't** animate without a state change, and always honour reduced motion.
