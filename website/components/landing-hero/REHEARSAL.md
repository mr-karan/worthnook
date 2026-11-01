# Rehearsal: landing hero

Gold: `device-pair` (kept: window inset top-left and off the bottom, phone
straddling its right edge a third outside, one 32px gutter, the hero shadow).
Motion borrowed from `subscriptions` (a system story with no cursor, values
rolling with `Count`). Changed: the window is Worthnook's web Plan in its own
tokens, the phone runs the iPhone app on Activity, the phone covers the Plan
inspector's filler and never the table, and the scene plays once instead of
looping.

Beats: open on a finished Plan and Activity (0 to 1.2 s); Messages banner
drops in (1.2 s); the Swiggy row's room opens, then its words fade in
(3.0 s); Eating Out's bar grows, Activity rolls −₹1,520.00 to −₹2,760.00 and
Available ₹4,480.00 to ₹3,240.00 (4.3 s); the scene rests on that frame
(6.7 s), which is also the poster. Ready to Assign reads ₹0.00 throughout.
`play="once"`; the host's Replay button remounts the stage.

Compact (below 640px of container, 350 × 540): the phone leads, pinned a
gutter from the top and left; a Plan card (₹0.00 and the Eating Out row) sits
inside the phone's outline over filler rows only.

Captured: the stageshow playground route at 1280 and 390 (`--gate`, `--states`);
the built site (`just docs-build`, served statically) at 1280 and 390, light
and dark, reduced motion at both widths; slowed beats for the booking and the
Plan roll. Videos recorded from the built site at 1280 light, 1280 dark and
390.

Film:
- Playground `--gate`: passes at 1280 and 390, and with `--states`.
- Built site `--gate`: six `kit override:` lines for `.ss-phone__*` selectors,
  every run. They are the kit's own rules in `stageshow/phone.css` (the
  android selectors among them are never used here). The check finds kit CSS
  by a `/kit/` stylesheet URL, and Next merges all CSS into hashed chunks. The
  scene's only phone rule sets a background colour. No other line.
- `small text` ("now" at 8.9px in compact): fixed with a 13.5px timestamp in
  compact only.
- `appears with no entrance` on `Count`'s digit strips during the roll: the
  kit's own roll mechanism, not an element appearing; left.
- Coverage reads "inconclusive" on every run: the machine was loaded (load
  average about 5), so samples had gaps over 27ms.

Review (fresh eye) → response:
1. End frame lost the SMS and left a blank band → the banner stays; the scene
   ends on the poster.
2. Compact card level with the phone's edges and cutting "Yesterday" → card
   inset 40px (14px inside the screen edges); compact drops that heading.
3. Eating Out started at −₹1,240, the SMS amount, so it read as doubled →
   starts at −₹1,520.
4. Eating Out is highlighted from the first frame → kept. It is Plan's real
   selected-row state, it names the focal row, and the inspector beside it is
   that row's details.
5. Booked row's words crowded "Today" as the room opened → room opens first,
   words fade in 220ms later.
6. Banner faded over the status bar on exit → no exit any more.
7. "now" under 10px → fixed in compact.
8. "••4904." alone on line two → body carries the available limit, so line
   two is full.

Assumptions:
- Product copy at zero: the eyebrow is Plan's "All money assigned"; the hint
  is the brief's "Every rupee has a job." (Plan itself says "All money is in
  categories.").
- The iPhone banner comes from Messages: a green tile with a filled bubble.
- `budget.home.arpa` is a stand-in self-hosted address.

Unresolved:
- The phone in compact is whole between two gutters. Cropping it at 1:1 would
  cut row amounts, which are real words.

Not checked:
- Touch devices and Safari; Chrome only (headless and the app's browser pane).
- Theme toggled while the scene plays (the stage follows the `dark` class,
  checked only on load).
- Container widths between 640 and 984px: the wide design scales down there
  (0.74 at a 768px viewport), so its 13px text renders near 9.6px.
