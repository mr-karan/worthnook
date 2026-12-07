# UX score rubric

`scripts/ux-score.ts` scores the web client out of 100: 50 objective points
from scripted checks, 50 design points from a blind judge. Every run uses the
same seed ledger (`data/ux/seed.db`, made once by `seed-demo.ts`), the same
viewports, the same task scripts and this rubric. Do not edit the weights,
formulas or rubric during an experiment; a changed scorer makes earlier scores
incomparable.

## Setup

- Server: `bun src/index.ts` on a fresh copy of the seed, auth on, logged in as
  the `dev` fixture user. A local fake model answers statement and Quick Entry
  prompts, so AI paths are deterministic and nothing leaves the machine.
- Browser: headless Chrome over the DevTools protocol, sRGB, no scrollbars.
- Variants: desktop 1440×900 at 1x and phone 390×844 at 2x, each in light and
  dark (`prefers-color-scheme`).
- Screens: Overview, Activity, Plan, Insights, Import, Accounts, Settings, the
  Log dialog (top bar) and the transaction detail (a Swiggy row).

## Objective half (50)

| Part | Points | Measure | Maps to [0, 1] |
| --- | --- | --- | --- |
| Layout stability | 10 | CLS per scenario: each screen's load (unexpected shifts), each dialog open, four in-app route changes, an Activity search and a Plan filter chip (all shifts, input or not) | `max(0, 1 - cls / 0.1)`, mean |
| Accessibility | 10 | axe-core violations per screen and variant, weighted by node count × impact (critical 4, serious 3, moderate 2, minor 1) | `1 / (1 + weighted / 10)`, mean |
| Token contrast | 5 | 26 token pairs in light and dark: text on surfaces 4.5:1, borders and rings 3:1 | share passing |
| No horizontal scroll | 5 | Phone: page and `#main-content` scroll width, and no element past the right edge outside its own scroller | share of screens clean |
| Tap targets | 10 | Phone: each visible control must hit-test to itself at its centre and 21.5 px out along each axis, a 44 px cross that rounded corners do not fail (inline text links, controls nested in a larger control and controls parked off screen are exempt) | share passing, mean over screens |
| Core tasks | 10 | Five scripted tasks on desktop light: actions (clicks plus typed entries) and wall time to the visible done state | `0.5 × min(1, 2 / actions) + 0.5 × min(1, 1000 / ms)`, 0 if not done, mean |

Tasks:

1. Log an expense from the top bar ("swiggy 340", read the line, save).
2. Find and fix a wrong category in Activity (search Fabindia, Shopping to
   Gifts & Festivals).
3. Assign money in Plan until Ready to Assign is 0 (put the whole figure in
   Investments).
4. Add a waiting bank message (the unread Paytm message; fill what the draft
   misses; add).
5. Import a statement up to the review step (Activity, Upload statement, the
   synthetic HDFC CSV, rows shown).

A task script may change only when the UI path itself changes; the formula
never does.

## Design half (50)

A judge subagent scores screenshots. It never sees code, diffs, commit
messages or which version is newer. Per screen it sees the desktop light and
phone dark screenshots of each version, labelled A and B in a random order
(`ux-score.ts packet`); the key stays outside the packet.

Each item is scored 1 to 5 for each version:

1. **purpose**: Can a first-time person tell what this screen is for and what
   to do next?
2. **hierarchy**: Does type, weight, space and position make the most important
   thing read first, and the rest in a sensible order?
3. **consistency**: Does it follow `server/webapp/design.md`: colour only for
   status, tokens, row anatomy, dates as people say them, one primary action?
4. **calm**: Is it free of clutter, noise and competing accents?
5. **polish**: Alignment, spacing, truncation, empty and loading states,
   consistent number formats.

Anchors: 1 broken or confusing, 2 works but weak, 3 acceptable, 4 good, 5 as
good as a best-in-class finance tool. Judges must use the full range and score
A and B independently; equal scores are fine when the versions do not differ
on that item.

A screen's design score is the mean of its five items. The design half is
`(mean over the 9 screens - 1) / 4 × 50`. Baseline per-screen scores are the
mean of three independent absolute judgements. An iteration's paired verdict
moves only the screens whose screenshots changed, by their after-minus-before
delta.

## Judge prompt

> You are a senior product designer judging screenshots of a household
> budgeting web app. Read the rubric in `<rubric path>` (section "Design
> half") and the design system in `<design.md path>`. Then open every image
> listed in `<packet.md path>`. For each screen, score each version present
> (A, and B when listed) on purpose, hierarchy, consistency, calm and polish,
> 1 to 5 each, judging the desktop and phone images together. Score each
> version on its own merits; do not guess which is newer. Write only this JSON
> to `<verdict path>`:
> `{"<screen>": {"A": {"purpose": n, "hierarchy": n, "consistency": n, "calm": n, "polish": n}, "B": {...}, "notes": "one line naming the biggest difference or weakness"}}`.

## Acceptance

Noise comes from three baseline runs: for each objective part, the spread
(max minus min) across the runs; for design, each screen's noise is the larger
of twice its standard deviation across the three absolute judgements and 0.2
on the 1 to 5 scale (one rubric item), so a single flipped item never counts. A change is kept only when the total
rises by more than the combined noise for the parts it touches, no part falls
by more than its own noise, and typecheck, tests and build pass.
