# Changelog

## [0.18.2] - 2027-01-02

Updating from 0.18.1 changes nothing in the database.

### Added

- Amazon Now has its own logo and counts as groceries. Before, it was taken for Amazon and filed under shopping.
- 83 more businesses with their logos, among them DigitalOcean, Cloudflare, OpenRouter, AWS, Vercel, Figma, Slack, DeepSeek, Dyson, Meatigo, Atomberg, Razorpay and Grab.

## [0.18.1] - 2027-01-02

Updating from 0.18.0 changes nothing in the database.

### Added

- 75 more logos, among them Croma, Zudio, Amul, Popeyes, BSNL, Bharatgas, Apollo Hospitals, EPFO and DigiLocker. Of the 512 shops, banks and services that Worthnook knows, 511 now have one.
- The phone app shows a sample notification when you turn on the first reminder, so you see at once that they arrive.

### Changed

- In the phone app, **Log** is now in the middle of the bottom bar, as in the web app.

### Fixed

- The phone app's **Log** button no longer covers amounts in **Overview**, **Plan**, **Activity** and **Bills**.
- Dates and long account names in the phone app's lists are shown in full.
- The phone app's evening check-in works with an older server that has no other reminders.

## [0.18.0] - 2027-01-02

Updating adds a column to the database. Make a backup first: 0.17.0 refuses to open an updated ledger, so to go back, restore a backup made before the update and start 0.17.0 from the old image address.

Worthnook has moved to [github.com/worthnook/worthnook](https://github.com/worthnook/worthnook). Old GitHub links still work, but new images are only at `ghcr.io/worthnook/worthnook`.

- If you update with the [Compose steps](https://worthnook.app/docs/self-hosting/#update), you don't need to change anything else. The new Compose file has the new address.
- If you use `docker run`, `latest`, or your own Compose file, change `ghcr.io/mr-karan/worthnook` to `ghcr.io/worthnook/worthnook`. Until then you stay on 0.17.0.

### Added

- The source of a phone app for iPhone and Android, in `mobile/`. You can't download it ready-made yet. To try it, [build it yourself](https://github.com/worthnook/worthnook/blob/main/mobile/README.md).
- The phone app scans a receipt or a payment screenshot and fills in the amount, payee, date and category. The photo stays on the phone.
- The phone app can save where you spend and shows your places on a map. It is off until you turn it on.
- The phone app reminds you before a bill is due, on the day, and the day after if it is still unpaid. It also warns before an account runs short, and can ask in the evening if you logged nothing. All of it is off until you turn it on.
- More of Worthnook is on the phone: add, edit, skip or delete a bill, set a target, follow your goals, edit an account, add and arrange categories, tag an expense and filter by tag, see what you spent by month and category, and ask about your money.
- Logos of more than 400 Indian shops, banks, apps and bills in transactions, **Bills** and **Accounts**. They come with the app, so showing one asks nobody else.
- An imported bank statement shows who was paid: `UPI-SWIGGY-swiggy@icici-…` becomes Swiggy, and the bank's own line moves to the notes.
- In the API, `POST /receipts/read`, `GET /reports/places` and `GET /reminders`, and `location` on a transaction.

### Changed

- A line such as `340 swiggy hdfc yesterday` is read at once, without the assistant's model.
- If you chose no model, the assistant now uses DeepSeek V4.1 Flash, which answers in under half the time. To keep Claude Haiku 5.5, enter `anthropic/claude-haiku-5.5` in **Settings**, under **Assistant**.
- The assistant understands more ways to write an expense, including Hindi in English letters, and sends the provider only payees that look like the one you typed.
- **Ask** gives the answer first, in a sentence or two, and in the language of your question.

### Fixed

- An agent that never closes its MCP sessions no longer gets a 503 after eight of them. The ninth closes the one it left unused the longest.

## [0.17.0] - 2026-12-30

Updating adds a column to the database. Make a backup first: 0.16.0 refuses to open an updated ledger, so to go back, restore a backup made before the update.

### Added

- **Past imports** shows the name of the file. Imports made before this version show only their date.

### Changed

- An invite link now has its token after `#`, so it stays out of server and proxy logs. Links you already sent keep working. In the API, `POST /auth/invites/check` and `POST /auth/invites/accept` take the token in the body and replace the addresses that had it in the path.
- After a password reset by link, the member's passkeys and old recovery codes stop working. The page shows new recovery codes.
- Currencies with three decimals, such as KWD, accept decimal commas. An amount such as `1,500`, which could mean 1500 or 1.500, is refused with both ways to type it.

### Fixed

- On a phone, **Plan** no longer jumps to the middle of the page when Enter opens the next amount.

## [0.16.0] - 2026-12-30

Updating changes the database's structure. Make a backup first: to go back to 0.15.0, restore a backup made before the update. Do not start 0.15.0 on an updated ledger. It opens without a warning, but does not know the new bill schedules, end dates and locks, and could change your figures.

### Added

- **Undo** is offered after you mark a bill paid, log a transaction, delete a category or group, or archive an account. It stays for 10 seconds.
- **Bills** suggests charges that repeat every month, and shows what is due next across the end of a month.
- **Log income** remembers the category of a payee and starts from your recent income.
- Amounts can be typed with a currency mark, dates as `5/1/27`, and a timezone as a city. Search finds amounts.
- **Auto-Assign** says what it adds and removes, and asks before it removes money.
- **Settings** says when a backup failed.
- **Bills** can repeat every 2 weeks or every 6 months, or be due once. They can have an end date, and you can skip one payment.
- **Check balance** can record a difference you cannot explain as one adjustment. Entries it counted get a lock, and changing one asks first.
- **Plan** can change the order of groups and categories and hide a category that holds no money.
- A credit card can have a payoff target, by month or by date. **Goals** lists it under **Paying off debt**.
- **Activity** says who logged an entry and can filter by person. You can clear, move, rename and delete several entries together.
- An owner can make a link that lets a member set a new password. It works once, for one hour.
- **Settings** lists the devices where you are logged in and can log them out.
- Amounts accept sums such as `200+50`, and decimal commas in currencies with 2 decimals.
- If two people change the same entry or planned amount, Worthnook asks which to keep.
- **Reports** shows the age of money.
- A YNAB import can use **Starting Balance** rows as the starting balances of accounts.

### Changed

- **Reconcile** is now **Check balance**, **Uncleared** is **Pending**, and **Plan payday** is **Plan this money**.
- Overdue bills count in the unpaid bills on **Plan**, as they do on **Bills**.
- The monthly cost of repeating bills in **Reports** includes bills without a payee.
- Closing a form with something typed in it asks first. On a phone, Back closes the open form.
- Copying last month in **Auto-Assign** leaves the plan alone if there is nothing to copy.
- The assistant cannot be turned on without an API key.
- Deleting a bill's latest payment makes the bill due again.
- An account must be at zero before you archive it. Worthnook can add the entry that brings it there.
- Account balances stop at today. Later entries are shown beside them.
- An account below zero lowers the everyday spending figure on **Overview** by what it lacks, instead of setting it to zero.
- When a category is overspent on two credit cards, the latest purchases are the debt. Money set aside for each card, also in past months, can differ from before. If a card's payment category had gone below zero, **Ready to Assign** can differ too.
- Both sides of a transfer start with the same cleared state.
- Only an owner can change the month start, timezone and currency.
- Suggestions in **Log expense** leave out what other people logged.

### Fixed

- Pressing **Mark paid** or **Add account** twice records it once.
- A restore refuses to run while the server is running, and from this version on, Worthnook refuses to start on a ledger that a newer version has updated.
- **Plan** shows empty groups and income groups.
- With a keyboard or a screen reader, focus stays where you were after you save, delete or undo. Buttons say which row they belong to, page changes are announced, and high contrast mode shows what is selected.
- At high zoom and in short windows, lists stay on the screen and the bars no longer fill it.

### API

- `POST /api/v1/transactions`, `mark-paid`, and the category, group and account changes return `changeId`, which **Undo** takes.
- `GET /api/v1/payees/suggestions` accepts `direction=in`.
- `DELETE /api/v1/transactions/:id` and edits of an entry in a checked balance return 409 `entry_reconciled` unless `changeReconciled` is true.
- `PATCH /api/v1/accounts/:id` refuses to archive an account that is not at zero, unless `adjustmentCents` brings it there.
- Transaction edits accept `expectedUpdatedAt`, and plan amounts accept `expectedAssignedCents`. A stale value returns 409.
- New: bulk delete, skip a bill, move a category or group, and a preview of what deleting a transaction does.
- The invite check returns `invitedBy`, or `reason` and `message`, instead of `label`.

## [0.15.0] - 2026-12-29

Updating does not change the database's structure. To go back to 0.14.0, start the old version again. You do not need to restore a backup.

### Added

- **Log expense** fills in the category you last used for a payee, marked **Remembered**, without the assistant. You can change it before you save. The form also starts from your recent payees.
- After you log an expense, Worthnook says what its category has left this month. If the category is overspent, choose **Cover** to move money to it.
- **History**, linked from **Activity**, lists every change to the ledger with who made it, when, and what it was before and after. You can undo each one there. If something newer touched the same data, Worthnook links to what to undo first.
- **Undo** is offered right after you delete a transaction, or categorise or tag several together.

### Changed

- Grey text is easier to read in dark mode, and large amounts have the same size on every page.

### Fixed

- With a keyboard or a screen reader, you can see where you are in more places, and rows with the same payee are told apart by date and amount.

## [0.14.0] - 2026-12-28

Updating does not change the database's structure. To go back to 0.13.0, start the old version again. You do not need to restore a backup.

### Added

- A CSV can name the group of each category. Two categories with the same name in different groups stay apart.
- Transfers whose two sides name each other, such as "Transfer : Savings" in a YNAB register, are paired for you. "Reconciled" counts as cleared. This was not tested with a real YNAB export, so compare the balances before you import. The [import guide](https://worthnook.app/docs/import/) says what to check.

### Fixed

- Importing a CSV no longer turns income into spending because of a single entry the other way. If a new category has money both in and out, Worthnook asks whether it is income or spending, and suggests the likelier answer.

## [0.13.0] - 2026-12-27

Updating does not change the database's structure. To go back to 0.12.1, start the old version again. You do not need to restore a backup. Undo an import before you go back if you don't want to keep it, because 0.12.1 has no import page.

### Added

- Import entries from a CSV file in **Settings → Ledger → Import** (or from an empty ledger). Worthnook detects the file format, asks when dates or accounts need a choice, previews every balance before saving, backs up first, and saves the whole import as one change. **Settings** lists past imports, so you can undo one later. See the [import guide](https://worthnook.app/docs/import/).
- Import a whole budget from Actual: choose the zip it exports on the same page. Accounts, category groups, entries, transfers, splits and assigned amounts come in as one change. The preview puts Actual's To Budget next to Ready to Assign and says what makes them differ.

### Changed

- Undo tells you which entries, bills or other changes are in the way, with the date, payee and amount of each entry. It keeps a payee's newer category when it can.

## [0.12.1] - 2026-12-27

Updating does not change the database's structure. To go back to 0.12.0, start the old version again. You do not need to restore a backup.

### Added

- Three more example apps: a page for a screen at home that shows what each category has left, a script that rounds up each purchase into savings, and a weekly note of what you spent. The [apps guide](https://worthnook.app/docs/apps/) lists them with the access each one needs.

### Fixed

- Figures stay on screen if a refresh fails. If the server answers with an error, the page says the figures may be out of date and offers **Try again**.

## [0.12.0] - 2026-12-27

Updating from 0.11.0 adds one empty table, for apps. It changes no entries. To go back to 0.11.0, start the old version on the same database. It refuses the apps' tokens and leaves the table alone. If you restore a backup there, it does not pause apps, so pause or remove them after you update again.

### Added

- Connect apps that you or others built. In **Settings**, open **Apps** and choose **Add app**. Each app gets its own token, and may read or change only the areas you choose: transactions, accounts, plan, bills, payees and reports. The page says what each area shows. Sign-in, backups, the assistant and the server's settings stay closed to every app.
- **What it changed** lists every change an app made. Undo one of them, or all at once. What others changed since stays, and the page says why.
- Build your own app from an example that puts your bills in a calendar file. The [apps guide](https://worthnook.app/docs/apps/) says what each area shows and how to keep a token safe. The OpenAPI file lists the access each request needs.

### Changed

- A new version reaches your phone much sooner. Before, it could stay on the old one for many visits if you only opened the app for a few seconds on a slow connection. This was measured in Chrome and not tested on an iPhone.
- The app opens faster the first time you use it in a browser.

## [0.11.0] - 2026-12-27

Updating does not change the database's structure. To go back to 0.10.0, start the old version again. You do not need to restore a backup. After you update again, everything below is back.

- Themes: 0.10.0 ignores the theme you chose and shows its own look, in the light or dark you chose.
- Notifications: 0.10.0 sends none to phones and computers, and keeps the list of devices. Signing out there still ends them on that device. If you restore a backup there, the list stays in it. This version clears it, so that a restored copy does not notify people.
- Offline figures: 0.10.0 cannot open the encrypted copy in a browser, and does not delete it when you sign out. To delete it, turn **Offline figures** off before you go back. It cannot send expenses that are waiting on a device either, so send those first.

### Added

- **Themes** change the type, shapes, spacing and colours of the whole app. In **Settings**, open **Appearance** and choose one from its preview. **Ledger** has ruled lines, small rows and typewriter amounts. **Soft** has large round type and shapes, with no lines. **Plain** is black, white and yellow with thick frames, and is the easiest to read. **Original** is the look you have now, and stays until you choose another.
- Every theme has light and dark. **Appearance** can also set the app back to the same as your device. Your choice is saved in the browser you make it in.
- Look at your figures when the server can't be reached. In **Settings**, open **Security** and turn on **Offline figures**. The browser then keeps an encrypted copy that only your passkey opens. You can read every page the app had loaded. Signing out deletes the figures. It is off until you turn it on.
- Log an expense when the server can't be reached. With **Offline figures** on, it waits on the device, encrypted, and is sent once when the server is back. Your figures don't include it until then. Everything else still needs the server.
- Get notifications on your phone or computer without Telegram. In **Settings**, open **Alerts** and choose **Turn on** under **Notifications on this device**. You get the same alerts, a tap opens the page that deals with them, and the app's icon shows how many are open. Every household member can turn them on. On an iPhone or iPad, add Worthnook to the Home Screen first.
- Pull the top of a page down on a phone to refresh it.
- Browsers that can install the app offer it in the phone's menu. On an iPhone or iPad the menu says how.
- A bar says when the server can't be reached and how old the figures are. The app keeps trying, and the bar goes when the server answers.

### Changed

- On a phone, **Log expense** is now in the bottom bar, where a thumb reaches it. Dialogs are sheets at the bottom of the screen. They stay above the keyboard. Pull the top down to close one, unless you have changed something in it.
- Fields on an iPad and other tablets no longer make the page zoom in.
- A read that gets no answer in 20 seconds now fails with a message. Before, it could load for minutes on a phone that had lost its connection.
- The browser bar and the installed app's title bar take the colour of the page.

## [0.10.0] - 2026-12-27

Updating from 0.9.0 adds one empty table, for access that only adds expenses, and one empty column in the change history. It changes no entries. To go back to 0.9.0, start the old version on the same database. It refuses these tokens, and keeps the expenses they added. If you restore a backup there, it does not pause these tokens, so pause or revoke them after you update again.

### Added

- Give an agent access that only adds expenses. In **Settings**, open **Agents**, choose **Add agent** and set **Access** to **Add expenses**. You choose who it is for, the accounts it may use and the largest expense. It sees no balances and no other transactions, asks before it logs a likely duplicate, and can undo only what it added itself.
- A purchase an agent added this way shows its name under **Details**. **Undo everything it added** in **Settings** takes all of them back at once, and keeps those somebody has changed since.
- Tag everything that matches your filters at once, including what Activity has not loaded yet. Tick **Select all**, then choose **Select all … matching**. The buttons show how many transactions will change, and one **Undo** takes it all back.
- Over HTTP and MCP, `POST /transactions/tag-matching` (`tag_matching_transactions`) does the same. It needs the number you expect, and saves nothing if another number matches.

### Changed

- A saved report shows its months as one chart, in time order. Hover, focus or tap a column for its figure, then open its transactions. If one month is far larger than the rest, its column is cut and its value written out, so the others stay readable.
- Each category in a saved report shows its share of the total, and each merchant how many transactions it has. The largest payments are listed only when the report has one merchant.
- Saved reports with thousands in them show whole units. Exact amounts are in the total, in Activity and when you hover.
- The list of saved reports shows what each one includes and its last transaction. Over HTTP and MCP, `GET /reports/saved` also returns `startDate` and `endDate`.

### Fixed

- After an update, an open page moves to the new version by itself. If you have clicked or typed something, it waits until you open another page, so nothing you typed is lost. The page you have open during the update to this version still needs one reload.
- If you go back a version, a token whose access level the older version does not know is refused. Before, it got full access. This protects going back to this version and later ones.
- A list of changes with a wrong value in one step (`make_changes`, `preview_changes`) now says which step and field is wrong. Before, it answered "Internal server error".

## [0.9.0] - 2026-12-27

Updating from 0.8.0 adds one empty table, for saved reports, and one column, for tags. To go back to 0.8.0 or 0.7.0, start the old version again. You do not need to restore a backup. The old version ignores saved reports and tags, and keeps them, with these limits:

- `GET /changes` (`list_changes`) fails on a page that includes a change to a saved report. The app does not use it.
- If you delete a tagged transaction in the old version and undo that, in either version, it comes back without its tags.
- Undoing a tag change in the old version reports success but changes nothing.

### Added

- **Saved reports** total a trip or a project. Filter Activity, choose **Save as report** and give it a name. In **Reports**, **Saved** shows what you spent, less refunds, by category, day or month, and merchant. Choose a figure to see its transactions. Without an end date, the report keeps growing. A payee filter matches the exact name, so a transaction whose payee you rename leaves the report without a warning.
- **Tags** group transactions across categories, such as a trip or a new kitchen. Add them to a transaction, or select several in Activity and choose **Tag**. Activity and saved reports can filter by tag, or leave a tag out.
- A tag keeps one spelling, whatever case you type it in. In **Settings**, under **Tags**, you can rename, merge or delete a tag everywhere, then undo it.
- If you delete a category, account or tag that a report uses, the report names it and shows no total until you edit its filters.
- In Activity, a custom period can have only a start or only an end.
- Over HTTP and MCP, agents can list, read, create, change and delete saved reports, and tag transactions. The built-in assistant does not send tags or report names to the model provider.
- In Activity, the **Except category** filter leaves out the categories you choose.
- Activity's account filter now lists archived accounts, after the others.
- Over HTTP and MCP, a transaction search accepts `totals=spending`. It returns the total spent, less refunds, split by category, payee and day or month, and the largest purchases.

### Fixed

- Average spending and average assigned, in **Auto-Assign** and **Plan payday**, now start after the last empty month. Before, importing old transactions counted the empty months in between and made every average too low. If a month in between has no spending and nothing assigned, these averages now ignore everything before it.

## [0.8.0] - 2026-12-27

Updating from 0.7.0 adds one empty table. To go back to 0.7.0, start the old version again. You do not need to restore a backup. If your currency is not `WORTHNOOK_DEFAULT_CURRENCY` (INR if unset), set that to your currency first, or 0.7.0 will not start. Version 0.7.0 ignores what you saved under **Assistant**, **Alerts** and **Backups**.

### Added

- You no longer need a settings file to install Worthnook. Choose your currency when you create your login. Your time zone comes from your browser, and everything else is in **Settings**.
- **Settings** has three new parts for owners:
  - **Assistant** turns it on or off and sets the provider's address and key, the models and the limits. **Save and test** checks that both models answer.
  - **Alerts** connects Telegram. Paste your bot's token, and Worthnook finds the chat and sends a test message.
  - **Backups**, under **Ledger**, sets how often to back up and how many to keep, and shows when the last one ran.
- You can change the currency until the ledger holds an account or an amount.

### Changed

- What an owner saves in the app replaces the matching server setting. If you save nothing, your server settings work as before. Keys stay on the server and out of the change history and logs, and agents cannot read them. They are in your backups.
- `WORTHNOOK_DEFAULT_CURRENCY` counts only on the first start. A different value later is ignored. Before, the server refused to start.
- An answer from the assistant uses at most 8,000 tokens. You can change this in **Settings**.

### Fixed

- Questions no longer fail on OpenRouter when your credit is low but enough for the answer. OpenRouter sets credit aside for the longest possible answer, and Worthnook gave no limit.
- If you connect to OpenAI directly, the length limit goes under the name its newer models accept.
- When a model provider refuses a request, the app shows its message instead of raw data.

## [0.7.0] - 2026-12-27

Updating from 0.6.0 does not change the database, and there is nothing new to set. To go back to 0.6.0, start the old version again. You do not need to restore a backup.

This release makes the app faster. On a slow connection with 20,000 transactions, the first figures show in 0.4 seconds instead of 1.0, another page opens in 0.03 instead of 0.2, and a logged expense is in every total after 0.5 instead of 0.8.

### Changed

- The app asks for your figures while it checks that you are signed in, so they show sooner.
- Other pages, and the months beside the one you are looking at, load before you open them. If your browser is set to save data, only the link you point at does.
- When you edit a transaction, the editor closes as soon as the server has saved the change. Totals follow a moment later.
- **Log expense** opens without a delay the first time, and Activity searches sooner after you stop typing.
- In **Log expense**, a payee Worthnook remembers followed by an amount, such as `Swiggy 340`, no longer goes to the AI model. You can add the account's full name. Anything else on the line goes to the model as before, and nothing is saved until you press **Log**.
- Questions about spending over time send the AI model 5 to 17 times less data.
- Over HTTP, replies to ledger reads carry an `ETag`. Send it back in `If-None-Match` to get `304` when nothing has changed.

### Fixed

- Saving a transaction you had open no longer undoes a change made to it on another device in the meantime. If both changed the same field, the last save wins.
- A save no longer fails with "database is locked" when another program writes to the database for a moment.

## [0.6.0] - 2026-12-26

Updating from 0.5.0 rebuilds the table of targets and keeps every target as it was. To go back to an older version afterwards, restore the backup you took before updating.

### Added

- Targets can last for a range of months. Set `startMonth` and `endMonth` on a target, or **Starts** and **Last month** in **Plan**. After the last month, the earlier target resumes.
- `clear_target` takes the same two fields, to remove a target from some months only.
- `laterTargets` lists the targets that follow the current one.

### Changed

- A target with a start month leaves the earlier target in place until then. Before, earlier months lost theirs.

### Fixed

- Purchases and bills can no longer be filed under a card's payment category, which made unassigned money too low. Entries already there stay until you move them.
- Quick entry no longer suggests those categories.

## [0.5.0] - 2026-12-26

Updating from 0.4.0 adds one empty table, which remembers the alerts already sent. Download the new `docker-compose.yml` to use alerts.

### Added

- Telegram alerts for bills and card payments due or late, accounts about to run short, overspent categories, and more money assigned than you have. Set `WORTHNOOK_TELEGRAM_BOT_TOKEN` and `WORTHNOOK_TELEGRAM_CHAT_ID`. Without them, nothing is sent.
- `list_alerts` and the `worthnook://alerts` resource give agents the same list.

### Fixed

- **Remind days before** on a bill now sends a reminder, once Telegram is set up.

## [0.4.0] - 2026-12-26

Updating from 0.3.2 adds one table, for the change history. The history starts with the update.

### Added

- `preview_changes` shows the rows and totals a list of ledger writes would change, and saves nothing. Read-only agents can use it.
- `make_changes` saves up to 200 ledger writes together. All are saved or none are, and a retry is saved once.
- `list_changes` shows who made each change and what it touched, for agents and the app.
- `undo_change` reverses any saved change, including a deleted account. It refuses if a later change touched the same data.

### Fixed

- A payment to Amazon Prime is suggested as Entertainment, not Shopping.

## [0.3.2] - 2026-12-26

Updating from 0.3.1 adds one empty column to the ledger. Existing targets keep working.

### Added

- A target can start in a later month, and earlier months ignore it. Choose **Starts** when you edit a target, or set `target.startMonth` over HTTP or MCP. Existing targets still apply to every month.
- `set_targets` sets up to 200 targets in one step. All are saved or none are.

### Changed

- Over MCP, `assign_budget`, `move_budget`, `set_target` and `clear_target` reply with the changed categories and the month's totals instead of the whole plan. HTTP replies are unchanged.
- Categorising a selection in Activity saves it in one request.

### Fixed

- `set_target` says that `month` only picks which month's figures come back. Use `startMonth` to delay a target.

## [0.3.1] - 2026-12-26

Updating from 0.3.0 keeps your ledger. Download the new `docker-compose.yml`, because it also tightens what the container may do.

### Added

- Image tags `latest`, for the newest release, and `0.3`, for the newest 0.3 release. The Compose file still pins the exact version.
- Release images carry a software bill of materials and a signed record of the workflow that built them. Each release's notes include the image digest, a command to verify it and the update steps.
- Docs in eight short pages at [worthnook.app/docs](https://worthnook.app/docs/), each also available as Markdown. [Run your own server](https://worthnook.app/docs/self-hosting/) covers `docker run`, HTTPS, backups, restores, updates and every setting.

### Changed

- The image is half the size, about 123 MB instead of 246 MB on arm64.
- The Compose file drops every Linux capability and blocks privilege escalation.
- The landing page shows each feature with a recording or screenshot of the app.
- The demo household has a believable salary, a monthly SIP and a small amount left to assign.

### Fixed

- `bun run user:passwd` works in a terminal again. It stopped at "Type it again" and kept the old password.
- The sample data command refuses to run on anything but a demo server or a throwaway database. With `--force` it could wipe a real ledger.
- Closing a dialog returns keyboard focus to the button that opened it.
- Picking a category you searched for no longer flashes "No category found" as the menu closes.

## [0.3.0] - 2026-12-26

Start with a fresh installation. This release replaces the database baseline, so a 0.2.0 database cannot be upgraded. Back up an older installation and keep it separate.

### Added

- Install with one prompt. Paste `Install Worthnook on this machine and set up my budget with me. Follow https://worthnook.app/install.md` into a coding agent. It starts the container, waits while you create your login in the browser, makes its own token and builds your first budget with you. It never sees your password.
- A public image, `ghcr.io/mr-karan/worthnook`, for amd64 and arm64. Each release attaches a `docker-compose.yml` that pins its version and reads the currency, time zone and port from `.env`. `docker compose up -d --wait` waits until the server is healthy.
- Household access. Owners invite people with links that work once and expire after 1 to 30 days. Everyone works in the same budget.
- Passkeys. Sign in with a fingerprint, face or device PIN, with a password and one-time recovery codes as fallbacks.
- Scoped API tokens. Each agent or script gets its own `read-only` or `full` token. Owners pause, resume or revoke tokens in **Settings → Agents**. `token:create` makes a token from the host without a browser. Restoring a backup pauses every token.
- MCP over HTTP at `/api/v1/mcp` and `/api/v1/mcp/read-only`, with live resource updates and seven skills: `bootstrap_household`, `log_purchases`, `review_budget`, `plan_payday`, `evaluate_purchase`, `audit_subscriptions` and `monthly_close`. `read_skill` returns a skill's text. `bootstrap_ledger` creates accounts, categories, targets, assignments and bills in one request.
- Live updates. Every open tab refreshes when the ledger changes, including changes an agent makes. `GET /api/v1/events` sends the same signal to scripts, with no amounts or names.
- **Overview** shows what you can spend each day until the next deposit and what needs action next.
- **Goals** lets you try a monthly amount and see the finish date. Purchases for a trip can count toward its goal.
- **Reports** has a monthly review that follows a category or merchant to its transactions, and a forecast that compares future balances over 3, 6 or 12 months.
- Investing groups. Mark a category group as **Investing** and its net contributions, such as a monthly SIP, show as Invested on Overview and Reports instead of as spending. Your budget and cash flow stay the same.
- Subscriptions and other recurring charges. **Bills** flags a charge more than 5% above or below its usual price or two missed charges, and suggests a bill after three matching monthly purchases.
- **What if?** previews a purchase and compares up to three ways to pay for it. A read-only agent can send the comparison as a review link. Undo reverses an applied plan as a group.
- **Cash flow** projects each account over 30 or 90 days, with or without expected income. **Reconcile** checks cleared entries against a statement.
- OpenAPI 3.1 at `/api/v1/openapi.json`. Scripts can send a transaction UUID so a retry never books twice.

### Changed

- The first completed setup claims the owner in one transaction, so two people cannot both become owner. Setup happens in the browser. The private setup link file is gone.
- MCP moved from `/mcp` to `/api/v1/mcp` and uses scoped API tokens.
- Reports, plan comparisons and ledger writes are faster. A comparison reads its planning inputs once per request, recurring charge review batches its lookups, and the integrity check before each write is scoped to what changed.
- Plan, Bills, reminders and the recurring report share one payment schedule. Only an unambiguous exact charge counts as paid automatically. Link a variable charge under **Mark paid** and settle missed dates oldest first. The transaction endpoint no longer accepts a raw recurrence ID.

### Removed

- The iPhone app. Install the web app from the browser on a phone instead.
- The CLI and the stdio MCP adapter. Use the HTTP API or MCP over HTTP.
- Bank SMS capture, statement imports and OAuth sign-in for assistants.

## [0.2.0] - 2026-10-12

### Added

- First-run setup in the browser. While no user exists, the server writes a
  private setup link to `setup/claim.html` in its data directory. The person
  who opens it creates the first admin, then logs in normally.
- **Settings > People**. An admin adds people as admins or members, renames
  them and resets their passwords. A reset ends that person's browser sessions
  and keeps their API keys. Both roles have the same ledger and Review rights.
- Built-in remote MCP at `/mcp`, authenticated with a user-owned API key or
  an OAuth sign-in. An assistant that supports MCP OAuth registers itself,
  sends the person to log in and approve read, write and staying connected,
  and gets a token for `/mcp` only. **Settings > Connected assistants** lists
  and disconnects them. A new password disconnects every assistant; API keys
  stay. OAuth is on whenever browser login is on (`WORTHNOOK_PUBLIC_URL`).
- Agent setup instructions at `/agent-setup/prompt.md`, bundled self-hosting
  guides, and CLI deployment commands.
- `GET /api/v1/month` returns the dates of a household month and the keys of
  the months before and after it. `startDay` previews another start day
  without saving it.

### Changed

- One household month replaces the salary-cycle and calendar-month choice.
  Overview, Insights, Activity, Accounts, Review, Plan, carryover, monthly
  reports and the CLI use the same dates, and screens show the full range. A
  month runs from the 1st by default. **Settings > Advanced > Month starts
  on** sets another day from 1 to 28 for the whole household. The month ends
  on the day before the next start and takes the name of the month in which it
  starts. Changing the day keeps planned amounts under their month names and
  edits no transaction. Credit card billing cycles and schedule dates keep
  their own dates. `period=cycle` and `period=month` on `/api/v1/overview`
  both select the household month.
- A `YYYY-MM` month in the API is a household month. Responses that name a
  month also give its inclusive `startDate` and `endDate`: `/reports/history`
  rows, `/reviews/queue`, `/reviews/duplicates`, `/reviews/monthly` and
  `/import/coverage` months. Register totals add `monthNets`, and every
  `groupNets` bucket has its dates. The Overview `period` adds `month`.
- An install that never saved a salary day now starts its month on the 1st.
  Earlier releases used the 26th for it. To keep those dates, set
  **Month starts on** to 26. A saved day stays saved.
- Native iPhone design uses glass controls, readable solid content, larger
  financial figures, a next-decision Review preview, compact Activity totals,
  and a bottom Save area in Log. Review stays the default tab. Ledger rules
  and human verdicts stay on the server.
- iPhone Focus is a card deck with a count of cards left. Swipe left skips a
  card and writes nothing. Swipe right confirms a complete bank-message draft
  or takes the suggested category of an uncategorised row. A swiped category
  does not teach a payee rule. Every other decision stays a tap. Undo sits in
  the navigation bar until the next decision and puts the card back on top; a
  confirm that became a card payment has no Undo.
- iPhone Share says when reading is off on the server without showing it as
  an error.

### Upgrade notes

- The stdio MCP adapter accepts only a server of its own version. Update the
  adapter with the server.
- An install that never stored a salary day starts its month on the 1st. See
  the upgrade guide shipped with that release.

## [0.1.0] - 2026-10-07

First public release of Worthnook, a self-hosted household expense tracker.

### Server

- Hono API and SQLite ledger with household logins, user-owned API keys,
  strict request validation and a published OpenAPI contract.
- Server-calculated spending, income, refunds, account balances and budgets.
  Financial commands validate the whole ledger change before committing.
- Bank SMS capture stores eligible evidence for a person's review. Optional
  AI prepares drafts. OTP messages are discarded and captures never auto-book.
- Structured statement reconciliation previews matches and writes selected
  missing rows. An external assistant reads the document. The server has no
  document parser.
- Source identity conflicts return a recoverable 409 naming the existing row.
  Repeated statement line IDs fail before any write.
- Category rules and learned payee choices take priority over model hints.
  AI category and rule proposals require a person's decision.
- Salary-cycle Overview, review queue, reports and scheduled verified backups.
  Health identifies the version, build revision and database status.

### Web client

- Overview, Activity, Review, Plan, accounts, categories, rules and settings.
- Manual Log and optional sentence parsing. Late parser responses cannot
  overwrite a changed or reopened draft. Ordinary edits retain its category
  hint, while changing the payee clears stale hints.
- Reconciliation consent applies to the displayed balance comparison.
- Card-payment choices show the date, payee, account, amount and Activity link.
  Ordinary refusals retain the server's error message.
- A capture conflict links to the exact existing transaction. Failed account
  loads offer a retry, and Plan uses the server's complete entry count.
- Transfer labels identify the counterpart account. Transaction details use a
  centred dialog with persistent Save and Delete controls.
- Fake-data demo with a pre-filled login and a persistent demo banner.

### iPhone app

- Native SwiftUI app for bank SMS capture, Review, Activity, Overview and Log.
- Read-only cached views work during network loss. Only unsubmitted bank SMS
  evidence may wait on the phone. Financial writes require the server.
- Install with Xcode. No TestFlight or App Store distribution yet.

### CLI and MCP

- CLI reads and direct entries use the same REST API and server figures.
- Stateless stdio MCP tools support context, ledger reads, dictated writes,
  budgets and structured statement reconciliation.
- MCP-created transactions remain unreviewed. Tools cannot make human review
  decisions, force locked writes or create reconciliation adjustments.
- Tool results mark ledger text as untrusted. Oversized reads fail as a whole.
  Write replies distinguish committed, refused and unknown outcomes and provide
  recovery information.
- Statement prompts, coverage and account reconciliation support an assistant
  workflow without a second ledger or an adapter approval queue.

### Documentation and deployment

- Shorter landing page and task-based guides for installation, first entry,
  SMS capture, statements, MCP, backups and upgrades.
- Theme-aware screenshots work in public and bundled documentation. Keyboard
  controls and documentation navigation have build checks.
- Contributor CI checks all TypeScript packages, docs, assets and the web build.
- Manual image publishing verifies the full source revision and linux/amd64
  platform. Deployment instructions require an exact-image backup rehearsal.
- Compose now publishes port 8787 on loopback only. Existing LAN phones and
  remote proxies need a private-interface override before upgrading. See the
  upgrade guide shipped with that release.
- Removed unused screenshot crops, iPhone image assets and the obsolete Node
  version file.
