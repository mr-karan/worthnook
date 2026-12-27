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

Check the smallest phone width, a tablet, and a desktop in light and dark. Try long account names, card debt, zero available, refunds, incomplete
setup, and an unreachable server. Use seeded data for screenshots.

## Visual language

Colours, type, corners, depth, spacing and motion are tokens in
[original.css](src/original.css). [index.css](src/index.css) maps them to
utilities. Use `surface` for a sheet on the page, `lead` for the one panel with
the page's main figure, `meter` for a bar and `view-strip` for a row of views.
A theme changes all of these. Original is the default. The others are one file
each in [public/looks](public/looks), fetched when somebody looks at one:
its tokens for light and dark, and a few rules for what tokens cannot say. The
root's `data-look` names the theme, called a look in code, and `data-theme` is
light or dark. Components never ask which theme is on. Take corners, edges,
shadows and sizes from the tokens, and check a new screen in every theme.
To add a theme, write its file, then name it in `src/lib/look.ts`, `index.html`
and `AppearancePanel.tsx`. The tests check its contrast and that no token is
missing.

Original's locally hosted fonts are Figtree for controls and rows, and Bricolage
Grotesque for titles and lead figures. Both need the Latin Extended subset
for the rupee sign.

Keep Original's navigation rail dark in light and in dark. Use its own high-contrast
colours for actions, focus and shortfalls. Reserve the valley illustration
for the welcome screen and the main planning decision. Pair each status colour
with text. Red signals a cash shortfall or overdue bill. Amber signals a
funding gap or card overspending. A normal card balance reads as money owed.
Keep existing figures still during refreshes and honour reduced motion.

## What to show once

Lead with the decision in the table above. Use the amount or its heading as
the link to the supporting entries. Show the dates those entries cover once.
Keep the start and end dates in Plan when the budget month starts after the
first. Show a comparison’s dates on each bar so either bar can open Activity
for that period. Use one colour for spending bars. Length shows the amount.

Keep a calculation beside the figure when someone needs it to check the
result. Use the shared summary chevron for native disclosures. Give phone
controls a touch target of at least 44 by 44 CSS pixels. A labelled row can
provide the target for a small checkbox.

## Money

Pass integer minor units to the formatters in `src/lib/money.ts`. Use
`Figure` for a lead amount. Standalone amounts drop the decimal point and
zeros only for whole amounts. Keep all configured digits for a fraction.

Use `moneyColumn` once per aligned column, including its totals. If any
amount has a fraction, every row in that column shows the currency’s full
precision. Use `MoneyColumns` to share that decision with nested rows.
Keep `formatMajorUnits` for inputs and `fmtExact` for payment confirmations.

## Live changes

A visible signed-in tab listens to `/api/v1/events`. A ledger event tells
the tab to fetch current figures from the server. Group events that arrive
together. Close the stream while hidden and refresh on return or reconnect.
Keep the current figures visible while refreshing. Initialise an editor from
the row the person opened and keep their draft and focus through updates.

An owner with no accounts can start by hand or connect an agent. Keep the
one-time token in the open Agents panel only. The setup prompt contains
the server address and skill name. Never include a token in that prompt.
