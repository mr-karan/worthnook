# Import a CSV

Bring past entries in from your bank or another budget app without typing them by hand. In **Settings**, open **Ledger** and choose **Import CSV**. On an empty ledger, you can also start from the first screen.

Only the household owner signed in on the web app can import. This also applies when login is turned off on your server: sign in first. Import is off in the demo.

## What a file needs

- A CSV file up to 16 MB, with at most 25,000 entries and 200 columns. Split a longer history into smaller files and import them one at a time.
- Every amount in your ledger's currency. Nothing is converted. On an empty ledger, choose your currency before you start.
- A date column, and either one signed amount column or separate money-out and money-in columns.
- Plus or minus signs, brackets or Dr/Cr inside the amount to tell money out from money in. A file with unsigned amounts and a separate Dr/Cr column isn’t supported yet.
- Optional columns: account, payee, category, note, cleared status, currency and transfer account. Without an account column, every row goes into one account.
- Names up to 200 characters, notes up to 2,000, and dates or amounts up to 64.

## Check the file and choices

1. **File.** Drop or choose your CSV. Worthnook works out the text encoding, separator, header row, columns, date order, decimal mark and number grouping. Change a column on the page, or open **How the file is written** for the rest. If every date can be read both day-first and month-first, Worthnook asks instead of guessing. Check the first five entries as they will be saved, with the month as a word, before you continue.
2. **Accounts.** For each account in the file, choose **New account** (with its type and the balance before the first entry), **Add to existing**, or **Skip**. An existing account with the same name is suggested automatically. If an earlier import made the account and you archived it since, you can bring it back from here. When adding to an existing account, choose **Keep today’s balance** (for older history, adjusting the starting balance) or **Add on top** (for missing entries).
3. **Decisions.** Shown only when something needs a choice, with matching rows grouped together:
   - **Categories.** An existing category with the same name is chosen by default; if two share a name, Worthnook asks. Card payment categories are never suggested. A category with only money in asks whether it is income or refunds.
   - **Money in without a category.** Mark as income or refund and choose a category for all rows at once, by payee, or one row at a time.
   - **Possible transfers.** Opposite amounts on the same day across two accounts can be paired as a transfer or kept as separate entries.
   - **Rows that can’t be read.** Shown with their row number, their text and the reason. Leaving them out is always your choice.
   - **Likely duplicates and deleted entries.** Left out unless you choose to keep them or bring them back.
4. **Preview and save.** Check each account's balance before and after, how many entries come in, and what is left out and why. Choose **Import** to save. Worthnook makes a backup first, then saves everything as one change. A large file can take several seconds on a slow disk. If the ledger changes while you review the preview, the preview renews before anything is saved.

## Import a newer file later

You can export a wider date range later and import it into the same account. Rows already imported are recognised and skipped, so only new entries come in.

The same file imported into a different account is not recognised as already imported, because two accounts can really have identical entries.

- An entry you already typed by hand with the same account, date and amount is listed as a likely duplicate and left out unless you keep it.
- An entry you deleted by hand after an earlier import is listed as **Deleted since the last import** and left out unless you bring it back.

## Undo and backups

One import is saved as one change. Choose **Undo import** right after saving, or later in **Settings → Ledger → Import**, to put accounts, categories and balances back as they were. That list shows every import you can still undo something from, with its date and number of entries.

If you later edit an imported entry, or add an entry, bill or plan amount that uses an imported account or category, undo refuses without changing anything and links to what is in the way. Put it back as it was, then undo the import from the list. If a newer import added to the same account, undo that one first. Entries you deleted since don’t get in the way.

Before every import, Worthnook saves a backup in `backups/imports` on the server, even when scheduled backups are off. It keeps the newest three import backups apart from your scheduled backups.

## What doesn’t come over

Only entries, accounts, categories and payee category memories come over from a CSV. Plan amounts, targets, bills, schedules, tags, attachments, closed accounts and hidden categories are not imported.
