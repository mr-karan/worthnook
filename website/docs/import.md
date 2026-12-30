# Import a CSV or an Actual budget

Bring past entries in from your bank or another budget app without typing them by hand. A CSV brings entries. A budget exported from [Actual](https://actualbudget.org) also brings its accounts, category groups, transfers and assigned amounts. In **Settings**, open **General** and choose **Import**. On an empty ledger, you can also start from the first screen.

Only the household owner signed in on the web app can import. This also applies when login is turned off on your server: sign in first. Import is off in the demo.

## What a CSV needs

- A CSV file up to 16 MB, with at most 25,000 entries and 200 columns. Split a longer history into smaller files and import them one at a time.
- Every amount in your ledger's currency. Nothing is converted. On an empty ledger, choose your currency before you start.
- A date column, and either one signed amount column or separate money-out and money-in columns.
- Plus or minus signs, brackets or Dr/Cr inside the amount to tell money out from money in. A file with unsigned amounts and a separate Dr/Cr column isn’t supported yet.
- Optional columns: account, payee, category, category group, note, cleared status, currency and transfer account. Without an account column, every row goes into one account.
- A cleared column with Yes/No, True/False, 1/0, or Cleared, Uncleared and Reconciled. Reconciled counts as cleared. Without this column, every entry counts as cleared.
- Names up to 200 characters, notes up to 2,000, and dates or amounts up to 64.

## Check the file and choices

1. **File.** Drop or choose your file. For a CSV, Worthnook works out the text encoding, separator, header row, columns, date order, decimal mark and number grouping. Change a column on the page, or open **How the file is written** for the rest. If every date can be read both day-first and month-first, Worthnook asks instead of guessing. Check the first five entries as they will be saved, with the month as a word, before you continue.
2. **Accounts.** For each account in the file, choose **New account** (with its type and the balance before the first entry; the type is guessed from the name, so check which are credit cards), **Add to existing**, or **Skip**. An existing account with the same name is suggested automatically. If an earlier import made the account and you archived it since, you can bring it back from here. When adding to an existing account, choose **Keep today’s balance** (for older history, adjusting the starting balance) or **Add on top** (for missing entries).
3. **Decisions.** Shown only when something needs a choice, with matching rows grouped together:
   - **Categories.** An existing category with the same name is chosen by default; if two share a name, Worthnook asks. Card payment categories are never suggested. A new category with money in asks whether it is income, or spending with refunds. If money also went out, Worthnook shows both totals and suggests the likelier answer when the file makes one clear.
   - **Money in without a category.** Mark as income or refund and choose a category, from the file or your ledger, for all rows at once, by payee, or one row at a time.
   - **Possible transfers.** Opposite amounts on the same day across two accounts can be paired as a transfer or kept as separate entries. If both sides name each other in the payee, as in “Transfer : Savings”, and neither has a category, they are paired for you.
   - **Rows that can’t be read.** Shown with their row number, their text and the reason. Leaving them out is always your choice.
   - **Likely duplicates and deleted entries.** Left out unless you choose to keep them or bring them back.
4. **Preview and save.** Check each account's balance before and after, how many entries come in, and what is left out and why. Choose **Import** to save. Worthnook makes a backup first, then saves everything as one change. A large file can take several seconds on a slow disk. If the ledger changes while you review the preview, the preview renews before anything is saved.

## Move from Actual

In Actual, open **Settings**, choose **Export data**, and give Worthnook the zip file as it is. Exports from versions 25.12 and 26.12 were compared with Actual's own figures: account balances, cleared balances, activity by category and month, and assigned amounts are the same to the cent.

- **Accounts.** Actual doesn't say which accounts are credit cards, so check each account's type. Opening balances come over and always count as cleared. Closed accounts come in archived.
- **Assigned amounts.** They come in only when your ledger has no accounts or amounts yet, your month starts on the 1st, and the budget isn't a tracking budget. Otherwise only the entries come in.
- **Transfers** stay transfers. If the two sides have different dates, both take the date the money left. If the amounts differ, you decide.
- **Splits** become one entry for each part. If the parts don't add up to the total, the rest comes in as an entry without a category.
- **Off-budget accounts** stay out. Money moved there comes in as an ordinary entry, in the category it has in Actual.

The preview puts Actual's **To Budget** next to **Ready to Assign** and gives an amount for each cause of the difference:

- Actual takes money owed on cards out of To Budget. Here it stays in Ready to Assign until you assign it to the card's payment category.
- Overspending starts the next month at zero here, and Ready to Assign covers it. In Actual you can carry it over.
- Actual leaves entries without a category out of To Budget.
- Money held for next month stays in Ready to Assign here.

If your entries start before your first assigned amount, the import adds an assigned amount of 0 in the month of the first entry. Without it, what those months left in a category would be lost. The preview mentions it, and undo takes it back.

Schedules, rules, goals and notes on categories stay in Actual.

## Bring entries from YNAB

**This was not tested with a real YNAB export**, only with made-up files. Compare every balance in the preview with YNAB before you import.

In YNAB's web app, choose **Export Plan**. YNAB [exports two files](https://support.ynab.com/en_us/how-to-export-plan-data-Sy_CouWA9): your plan and your transactions. Give Worthnook the one with your transactions, not a zip.

- **Category groups** come over if the file has a column for them.
- **Transfers** between accounts in your plan are paired by YNAB's payee, such as “Transfer : Savings”.
- **Reconciled** entries count as cleared.
- **Tracking accounts.** Choose **Skip**. Money you sent there stays an entry in its category.
- **Starting balances.** YNAB keeps an account's starting balance as an entry with the payee “Starting Balance”. The **Accounts** step uses these rows as starting balances, so they don't count as income or spending. Turn that off to bring them in as ordinary entries. A row stays an ordinary entry when the account has older entries or already has a starting balance, and the step tells you why.
- **Balance adjustments** come in as ordinary entries, so they can count as income or spending. Look at them in **Activity** after the import and change the category if it is wrong, or undo the import.
- **Splits** come in as one entry for each part.
- **Assigned amounts and targets** don't come over. If you have no plan yet, money left in a category in an earlier month still carries forward.

### If you know YNAB

Plan, **Ready to Assign** and targets work much as you know them. These things differ:

| In YNAB | In Worthnook |
| --- | --- |
| Split a transaction | Each entry has one category. Log one entry for each part of the receipt, with the same payee and date. |
| An entry you type starts uncleared | It starts cleared. Untick **Cleared** if your bank hasn't posted it. |

## Import a newer file later

You can export a wider date range later and import it into the same account. Rows already imported are recognised and skipped, so only new entries come in.

The same file imported into a different account is not recognised as already imported, because two accounts can really have identical entries.

A newer export of the same Actual budget works the same way: entries already imported are recognised by Actual's own IDs. If you changed one in Actual since, the change doesn't come over.

- An entry you already typed by hand with the same account, date and amount is listed as a likely duplicate and left out unless you keep it.
- An entry you deleted by hand after an earlier import is listed as **Deleted since the last import** and left out unless you bring it back.

## Undo and backups

One import is saved as one change. Choose **Undo import** right after saving, or later in **Settings → General → Import**, to put accounts, categories and balances back as they were. That list shows every import you can still undo something from, with its file name, date and number of entries.

If you later edit an imported entry, or add an entry, bill or plan amount that uses an imported account or category, undo refuses without changing anything and links to what is in the way. Put it back as it was, then undo the import from the list. If a newer import added to the same account, undo that one first. Entries you deleted since don’t get in the way.

Before every import, Worthnook saves a backup in `backups/imports` on the server, even when scheduled backups are off. It keeps the newest three import backups apart from your scheduled backups.

## What doesn’t come over

Only entries, accounts, categories and payee category memories come over from a CSV. From a CSV, plan amounts, targets, bills, schedules, tags, attachments, closed accounts and hidden categories are not imported.
