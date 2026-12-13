# Worthnook web design

A person checking a purchase needs the amount available in its category.
A person opening Bills needs the amount still unpaid. Put that number beside
the action it informs. Keep the explanation close enough to check.

## What the screen promises

| Screen | First decision | Evidence |
| --- | --- | --- |
| Overview | Is anything short today? | Current plan and bills above the selected period’s spending, income and activity |
| Plan | Can I afford this? | Compare available balances before and after a purchase, then choose how to fund it |
| Activity | Was this payment recorded? | Search and filters, then the matching ledger rows |
| Bills | What still needs paying? | Left to pay, ordered due dates and links to paid transactions |
| Accounts | Will I have enough in the right account? | Cleared entries, statement checks and a cash-flow calendar with optional income |

The server calculates the figures. `GET /api/v1/bootstrap` supplies the
current plan, active accounts, bills and dates. `GET /api/v1/overview`
supplies the selected period, including recent transactions and the remainder
after the five largest spending categories. Link figures to Activity using
the same period and metric. A refund reduces spending. A transfer is neither
income nor spending.

## Layout and interaction

Use the existing React and Base UI components in `src/components/ui/`.
The sidebar and phone menu share account links. Actions must work by keyboard,
touch and pointer. Keep a visible focus indicator and a label for each icon.
A pending write disables its own control. A failed write must leave a way to retry.

Let the space a component has determine what fits. On phones, Assigned moves under the category and Available stays in the
last column. The category sheet shows the full activity and carryover.
Select a category to open a side panel on wide screens or a sheet on narrow
ones. Long names can wrap. Keep amounts aligned and tabular.

Check the smallest phone width, a tablet, and a desktop in light and dark
themes. Try long account names, card debt, zero available, refunds, incomplete
setup, and an unreachable server. Use seeded data for screenshots.

## Visual language

The palette lives in [index.css](src/index.css). Run `just ios-tokens` after
a palette change and `just check` to verify the generated Swift values.
The locally hosted fonts are Figtree for controls and rows, and Bricolage
Grotesque for titles and lead figures. Both need the Latin Extended subset
for the rupee sign.

Keep the navigation rail dark in both themes. Use its own high-contrast
colours for actions, focus and shortfalls. Reserve the valley illustration
for the welcome screen and the main planning decision. Pair each status colour
with text. Red signals a cash shortfall or overdue bill. Amber signals a
funding gap or card overspending. A normal card balance reads as money owed.
Keep existing figures still during refreshes and honour reduced motion.
