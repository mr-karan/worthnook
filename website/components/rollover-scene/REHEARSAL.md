# Rehearsal: rollover scene

Gold: `subscriptions` for a value carried by a chip into a figure that
rolls. Kept: the chip leaves the value it stands for and lands on a pill of
the same size, and the total rolls after the landing. Changed: the window
is the web app's Plan with its inspector on the selected category, and one
click (next month) starts the story. Figures follow the example in
`content/docs/plan.mdx`, Month end.

Beats: open on October: Ready to Assign ₹30,000.00, Groceries overspent
−₹2,000.00, Eating Out ₹1,500.00 (0 to 1.3 s). The cursor clicks the next
month; the heading rolls to November, then Activity rolls to ₹0.00 and the
inspector's Carried over rolls to ₹1,500.00 (about 2.2 s). A −₹2,000.00 chip
buds off Groceries, whose pill fades to ₹0.00, and flies to a note under
Ready to Assign, which opens its room as the chip lifts (3.8 s). Ready to
Assign rolls to ₹28,000.00 and "Groceries overspent in October" fades in
(5.1 s). The scene rests there (7.7 s), which is also the poster.

Compact (below 560px, 350 × 470): the Plan page alone as a sheet, the
Activity column and the inspector dropped. The chip flies the same way.

Captured: the playground route at 1280 and 390 (`--gate`); the built site at
1280 and 390, light, dark and reduced motion.

Film:
- Playground `--gate`: passes at 1280 and 390.
- Built site `--gate`: the six `kit override:` false positives only.
- `vanishes with no exit` (the flyer) and `appears with no entrance` (the
  note's pill): the `Fly` handoff, both in one set as the kit prescribes.
- `fly size: 88x22 from 70x18`: the checker compares the flyer with the
  `Swap` text inside the pill; the flyer and the pill it leaves are both
  88 × 22.
- `touching: .00`: the minor digits are part of the figure, as on the hero.
- `settle snap` on `Count` digit strips: the kit's roll, nothing visible.
- Fixed: the Groceries pill jumped in width when its figure changed (now a
  `Swap`); the inspector's "Assigned this month" wrapped in October.

Review (fresh eye) → response:
1. Heading still read October while figures were November → the heading
   turns first, figures 250ms later.
2. Inspector half empty → Move money and its recent rows.
3. Carry-over never seen happening → Carried over rolls with the figures.
4. Empty band under Ready to Assign before the chip → the note's room opens
   as the chip lifts.
5. Note text popped in → fades in after the landing.
6. Cursor parked in the inspector → parks beside Ready to Assign.
7. Selected row's tint overshoots the table's rule → left; it is Plan's own
   selected-row inset, as on the hero.

Assumptions:
- "Groceries overspent in October" is an annotation; Plan does not print it.

Not checked:
- Safari and touch devices; theme toggled mid-play; widths between 560 and
  720px.
