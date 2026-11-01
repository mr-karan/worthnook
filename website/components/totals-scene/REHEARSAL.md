# Rehearsal: totals scene

Gold: `table-edit` for a value fed by a row a beat later, and `subscriptions`
for a system story with no cursor and figures that roll with `Count`.
Kept: one window inset top and left (32px), off the right and the bottom,
the hero shadow, rows in one grid. Changed: the window is the web app's
Activity page in Worthnook's tokens (the shared look in
`../worthnook-stage/look.css`), and the scene plays once. It replaces the
static ledger table on the landing page and tells the same story.

Beats: open on Activity with today's Chai Point and yesterday's two rows
(0 to 1.2 s). BigBasket −₹2,400.00 books and Spending rolls ₹18,450.00 to
₹20,850.00 (1.2 s). "BigBasket, returned" +₹600.00 books; Spending rolls to
₹20,250.00, Refunds ₹350.00 to ₹950.00, Income stays (3.7 s). "Paid the
card" books as "Transfer to HDFC card" with "Not spending" under its
amount, and no total moves (6.4 s). The scene rests there
(8.8 s), which is also the poster.

Compact (below 640px, 350 × 520): the same page at phone width as a sheet
with no browser chrome; the three totals in two columns; the register drops
its column heads and shows the category under the payee; filler rows
instead of yesterday's, so no heading sits on the crop.

Captured: the playground route at 1280 and 390 (`--gate`); the built site
(`just docs-build`, served statically) at 1280 and 390, light, dark and
reduced motion.

Film:
- Playground `--gate`: passes at 1280 and 390.
- Built site `--gate`: six `kit override:` lines, every run, the known false
  positive (the checker finds kit CSS by a `/kit/` URL; Next bundles it into
  hashed chunks). No other never-intentional line.
- `jump:` and `settle snap` on `Count` digit strips: the kit's roll resets
  its strip to an equal glyph after a roll; nothing visible moves.
- Fixed: a note under the Spending figure failed `loose stack`; the note
  moved under the transfer's own amount.
- `layout: wt-main leaves … below its last child`: the window bleeds off the
  bottom on purpose.
- Fixed: Refunds started at ₹0.00 and grew a digit, so its figure jumped
  sideways; it now starts at ₹350.00. A row's room opened empty before its
  words; the words now arrive while the room opens.

Review (fresh eye) → response:
1. Two gutters (15px top) → measured 32px top and left in the stage; not
   changed.
2. Opens on one real row → yesterday's group added (two real rows).
3. The card beat has no visible answer → "Not spending" under the
   transfer's amount, in the transfer ink.
4. The row's room stands open and empty → words arrive with the room.

Assumptions:
- "BigBasket, returned" and "Paid the card" follow the static table this
  replaces. "Not spending" is an annotation, not product copy.

Not checked:
- Safari and touch devices; Chrome only.
- Theme toggled while the scene plays (checked on load only).
- Container widths between 640 and 984px: the wide design scales down there.
