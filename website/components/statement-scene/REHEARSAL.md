# Rehearsal: statement scene

Gold: `static-card` for the layout (a window inset top, off the right and the
bottom, with one satellite over its sidebar, never over the content) and
`payout-flow` for slow, overlapping arrivals with no cursor. Changed: the
window is the web app's Upload a statement page in Worthnook's tokens, the
satellite is the statement itself as paper, and a `Connector` ties the
refused line on the paper to the note that names it.

Beats: the reading panel for `hdfc-savings-oct.pdf` (0 to 1.0 s); its steps
tick (1.0 s); each line of the paper ticks top to bottom as it is checked
against the file, and 09 Oct gets a warning mark and a strike (1.7 to 3.9 s);
the reading panel gives way to the summary, "Added 9 · already there 4" rolls
in and "The transactions add up to the closing balance." shows (4.4 s); "1
line was not read" opens with "Line 38: The amount is not on this line."
(6.2 s), then the connector draws from the struck line to it (6.7 s). The
scene rests there (9.1 s), which is also the poster.

Compact (below 560px, 350 × 540): stacked. The paper runs off the top, so
its heading is above the crop and its six lines read as a slice of a longer
file; the page sits below it as a sheet with no browser chrome. The refused
note carries the same warning mark as the struck line instead of a
connector.

Captured: the playground route at 1280 and 390 (`--gate`); the built site
at 1280 and 390, light, dark and reduced motion.

Film:
- Playground `--gate`: passes at 1280 and 390.
- Built site `--gate`: the six `kit override:` false positives only.
- `half-pixel glyph` at 390 on the file and check glyphs: 16px glyphs in 20px
  line boxes; the stage scale puts them on a half pixel. Left.
- `jump:` on `ss-connector__line` as the refused note opens: the connector
  now draws only after the note has opened (`tied`), so the jump happens
  while it is hidden.
- `manual: same-box content change` on the connector: watched; it draws on
  once.
- Fixed: the strike on 09 Oct showed before its line was checked; the
  loader glyph vanished in one frame (now crossfades into the check); 15px
  glyphs moved to 16px; the narration column was bars and is now words.
- Fixed in dark: the paper's bars took the dark stage's inks and vanished;
  the paper keeps light inks.

Review (fresh eye) → response:
1. Seven whole lines contradict "Added 9 · already there 4" and "Line 38" →
   the paper runs off the bottom (wide) or the top (compact).
2. Bars where the ticks draw the eye → narration words.
3. Compact loses the connector → the note repeats the line's warning mark.
4. The reading state leaves the pane half empty → left. It lasts about 3 s,
   and the page has nothing else under that panel while it reads.
5. The connector starts as a stub while the note grows → it draws after.
6. The reading panel ghosts alone → one crossfade clock.

Assumptions:
- Narrations are invented. The counts, the balance line and the refusal
  wording are the web app's own (`StatementSummary.tsx`, `upload.ts`).

Not checked:
- Safari and touch devices; theme toggled mid-play; widths between 560 and
  720px (the wide design scales down).
