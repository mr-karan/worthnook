# Import a CSV or an Actual budget

Bring past entries from your bank or another budget app without retyping them. A CSV imports entries. An [Actual](https://actualbudget.org) export also brings accounts, category groups, transfers and assigned amounts.

Open **Settings > General** and choose **Import** (or start from the first screen on an empty ledger). Only the household owner signed in on the web app can import, even when login is turned off on the server. Import is off in the demo.

## Check the file and choices

1. **File.** Drop or pick your file. For CSVs, Worthnook detects encoding, separator, header row, columns, date order, decimal mark and grouping. Adjust columns on screen or open **How the file is written** for the rest. When dates could be day-first or month-first, Worthnook asks instead of guessing. Check the first five entries (with the month as a word) before continuing.
2. **Accounts.** For each account, choose **New account** (check credit card types, which are guessed from names, and enter the balance before the first entry), **Add to existing**, or **Skip**. Matching names are suggested, and archived accounts from earlier imports can be restored here. For an existing account, pick **Keep today's balance** (for older history, adjusting the starting balance) or **Add on top** (for missing entries).
3. **Decisions.** Appears only when rows need a choice, grouped together:
   - **Categories.** Matching categories are selected automatically; duplicates ask. Card payment categories are never suggested. New categories with money in ask whether they are income or spending with refunds, showing totals when both directions appear.
   - **Money in without a category.** Mark as income or refund and pick a category for all rows, by payee, or one by one.
   - **Possible transfers.** Opposite amounts on the same day across two accounts can be paired or kept separate. Pairs whose payees name each other (like “Transfer : Savings”) with no category are paired automatically.
   - **Rows that can't be read.** Listed with row number, text and reason; skipping them is your choice.
   - **Likely duplicates and deleted entries.** Skipped unless you choose to keep or restore them.
4. **Preview and save.** Review each account's before-and-after balance, entry count and skipped rows, then choose **Import**. Worthnook makes a backup first and saves the import as one change. If the ledger changes while you review, the preview refreshes before saving.

## What a CSV needs

- **Size limits.** Up to 16 MB, 25,000 entries and 200 columns. Split longer histories into smaller files. Names up to 200 characters, notes up to 2,000, dates and amounts up to 64.
- **Currency.** Every amount must be in your ledger's currency (nothing is converted). Set your currency first on an empty ledger.
- **Required columns.** A date column, plus either one signed amount column or separate money-out and money-in columns. Signs, brackets or `Dr`/`Cr` inside the amount distinguish money out from money in. Unsigned amounts with a separate `Dr`/`Cr` column are not supported yet.
- **Optional columns.** Account (without it, every row goes to one account), payee, category, category group, note, cleared status, currency and transfer account.
- **Cleared values.** `Yes`/`No`, `True`/`False`, `1`/`0`, or `Cleared`, `Uncleared` and `Reconciled` (counts as cleared). Without this column, entries import as cleared.
- **Bank statement payees.** Payment lines like `UPI-SWIGGY-swiggy@icici-…` are cleaned to the shop name, with the bank's original line moved to notes.

## Move from Actual

In Actual, open **Settings**, choose **Export data**, and give Worthnook the zip file directly. Exports from versions 25.12 and 26.12 matched Actual's account balances, cleared balances, monthly category activity and assigned amounts to the cent.

- **Accounts.** Actual does not mark credit cards, so verify each account type. Opening balances come over as cleared; closed accounts come in archived.
- **Assigned amounts.** Imported only on an empty ledger whose month starts on the 1st and for non-tracking budgets. Otherwise only entries import.
- **Transfers and splits.** Transfers stay transfers (using the outgoing date if dates differ; asking if amounts differ). Splits become one entry per part, with any remainder uncategorised.
- **Off-budget accounts.** Left out; transfers to them become ordinary entries in their Actual category.
- **Skipped.** Schedules, rules, goals and category notes stay in Actual.

The preview places Actual's **To Budget** beside **Ready to Assign** and breaks down each difference:

- Actual deducts credit card debt from To Budget; Worthnook leaves cash in Ready to Assign until you assign it to the card's payment category.
- Overspending resets to zero next month here and comes out of Ready to Assign, rather than carrying over.
- Uncategorised entries stay out of Actual's To Budget.
- Money held for next month stays in Ready to Assign here.

If entries begin before your first assigned amount, Worthnook adds a 0 assignment in the first entry's month so earlier category balances carry forward. The preview notes this, and undo removes it.

## Bring entries from YNAB

> This was not tested with a real YNAB export, only with made-up files. Compare every balance in the preview with YNAB before importing.

In YNAB's web app, choose **Export Plan**. YNAB [exports two files](https://support.ynab.com/en_us/how-to-export-plan-data-Sy_CouWA9): plan and transactions. Give Worthnook the transactions CSV, not a zip.

- **Included.** Category groups (when present), transfers paired by payee (such as “Transfer : Savings”), **Reconciled** as cleared, and splits as one entry per part.
- **Tracking accounts.** Choose **Skip**; money moved there stays an entry in its category.
- **Starting balances.** Rows with the payee “Starting Balance” are used as starting balances in the **Accounts** step (not income or spending). Turn that off to import them as ordinary entries. A row stays ordinary if the account already has older entries or a starting balance.
- **Balance adjustments.** Imported as ordinary entries; check them in **Activity** afterwards and recategorise or undo if needed.
- **Not imported.** Assigned amounts and targets. On a new plan, leftover category money from earlier months still carries forward.

### If you know YNAB

Plan, **Ready to Assign** and targets work similarly, with two differences:

| In YNAB | In Worthnook |
| --- | --- |
| Split a transaction | Each entry has one category. Log one entry per part of the receipt with the same payee and date. |
| Typed entries start uncleared | Entries start cleared. Untick **Cleared** if your bank has not posted it. |

## Import a newer file later

You can export a wider date range later and import it into the same account. Rows already imported are skipped, so only new entries come in. Re-importing into a different account does not skip duplicates, because two accounts can have identical entries. Changes made in Actual after an earlier import do not carry over.

- A manually typed entry with the same account, date and amount shows as a likely duplicate and is skipped unless you keep it.
- An entry deleted by hand since an earlier import shows under **Deleted since the last import** and stays out unless you restore it.

## Undo and backups

Each import saves as one change. Choose **Undo import** right away, or later under **Settings > General > Import** (which lists past imports with file name, date and entry count).

If a later edit, bill, plan amount or newer import touches an imported account or category, undo refuses and links to what to undo first. Entries you deleted do not block undo.

Before every import, Worthnook writes a backup in `backups/imports` on the server (even when scheduled backups are off) and keeps the newest three separately from scheduled backups.

## What doesn't come over

From a CSV, only entries, accounts, categories and payee category memories come over. Plan amounts, targets, bills, schedules, tags, attachments, closed accounts and hidden categories are not imported.
