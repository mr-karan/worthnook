# Rehearsal: assistant scene

Gold: `ai-cards` (a request typed into a composer, a card answered in the
thread and kept as the record) and `panel-annotation` for the layout. Kept:
the composer anchors the thread, the request is typed and sent, the card
stays after it is answered. Changed: the product is the web app's Plan,
inset top and left and off the bottom; the Assistant panel straddles its
right edge over the inspector's filler, whole from top to bottom so its
composer shows. No sparkle and no purple: the panel's header is words only.

Beats: the panel's empty state, "Ask about your money … Nothing is saved
until you approve it." with three suggestions (0 to 1.0 s). The cursor
clicks the composer and types "Move 2,000 from Shopping to Groceries", then
clicks send (about 1.6 to 3.2 s). The request lands against the composer and
the empty state closes. The tool row "Move ₹2,000.00 from Shopping to
Groceries in 2026-11" arrives with Needs approval, and the confirmation with
Decline and Approve (about 4.0 s). Nothing in Plan moves. The cursor clicks
Approve: the badge rolls to Done, the confirmation reads "You approved: …",
and Groceries rolls ₹1,800.00 to ₹3,800.00 and Shopping ₹5,000.00 to
₹3,000.00 (about 6.5 s). The scene rests there, which is also the poster.

Compact (below 560px, 350 × 600): Plan as a sheet with its two rows, the
panel as a sheet over its lower part, whole, composer included.

Captured: the playground route at 1280 and 390 (`--gate`); the built site at
1280 and 390, light, dark and reduced motion.

Film:
- Playground `--gate`: passes at 1280 and 390.
- Built site `--gate`: the six `kit override:` false positives only.
- `touching: wa-tool-title … wa-badge`: the title is cut with an ellipsis,
  and the checker measures the whole text; the zoom shows a clear gap.
- Fixed: an empty pane while only the request showed (the composer and the
  thread pinned to it); 800 to 1,800 grew a digit, so Groceries now starts at
  ₹1,800.00; a window bled off the left and cut its chrome (now panel over
  product); the Approve button was cut by the compact crop.

Review (fresh eye) → response:
1. No composer, so the request appears from nowhere and the pane is empty →
   composer added, request typed and sent, thread pinned to it.
2. Plan was mostly bars → four real categories.
3. Tool title cut to fit → left: the panel cuts it the same way, and the
   confirmation under it says it whole.
4. Cursor dropped into the empty panel → parks beside the Plan pills.
5. Compact void under "You approved" → the composer fills the foot.
6. "in 2026-11" is a machine month → left: it is the panel's real wording
   (`toolText.ts`, `move_budget`).

Assumptions:
- The web app docks the panel at the window's edge; here it is drawn as a
  card over the page so both stay readable at docs width.

Not checked:
- Safari and touch devices; theme toggled mid-play; widths between 560 and
  720px.
