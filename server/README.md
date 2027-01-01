# Worthnook HTTP API and MCP

[Run a server](https://worthnook.app/docs/self-hosting/) and finish owner setup first. For a disposable ledger, `just dev` prints a sample login. The server hosts the browser app at `/app/` and the API at `/api/v1`. The [docs](https://worthnook.app/docs/) cover the app itself.

## Read your plan

Run this in the Compose directory after setup. Choose a different name for each integration. For a remote server, use HTTPS.

```sh
API=http://127.0.0.1:8787/api/v1
WORTHNOOK_TOKEN=$(docker compose exec -T worthnook bun run --silent token:create --name "Budget review" --scope read-only)
worthnook() {
  printf 'Authorization: Bearer %s\n' "$WORTHNOOK_TOKEN" | curl -sS --fail-with-body -H @- "$@"
}
worthnook "$API/budget/plan" | jq '{month, readyToAssign}'
```

The token also works with the [read-only MCP endpoint](MCP.md). To make changes, issue a separate token with `--scope full`. Owners can pause or revoke tokens in **Settings → Agents**. Clearing a shell variable leaves the token active.

For a program that needs only some areas, such as bills, [add an app](https://worthnook.app/docs/apps/) and use its token.

## Follow ledger changes

Use a signed-in browser session or either Bearer scope. For a script, use the helper above.

```sh
worthnook -N "$API/events"
```

`GET /api/v1/events` streams Server-Sent Events. Each connection starts with `ready`. Each committed change sends a `ledger` event.

```text
event: ready
data: {}

event: ledger
data: {"operation":"create_transaction"}
```

The operation is null if unknown. Events contain no amounts, names or IDs. Refresh the relevant reads on each event, including after reconnecting. There is no replay. Keepalive comments arrive every 15 seconds. Disable proxy buffering.

A paused, expired or revoked credential closes the stream on the next event or keepalive. The server accepts 8 streams per credential and 64 overall. A full pool returns 503.

## Try a purchase before you log it

Use the read-only token above. This is [What if?](https://worthnook.app/docs/plan/#try-a-purchase) over HTTP. The command previews ₹9,000 on an INR ledger with an Eating out category. It asks Worthnook to suggest funding. Change the name and amount for your own budget.

```sh
request=$(worthnook "$API/budget/snapshot" | jq -e '
  [.categories[] | select(.name == "Eating out")] as $matches
  | if ($matches | length) == 1 then
      {month, scenario: {kind: "purchase", categoryId: $matches[0].id, amountCents: 900000}}
    else error("Choose one spending category") end') &&
worthnook "$API/budget/preview" --json "$request" |
  jq '{shortCents, changes, warnings, reviewPath}'
```

The price is positive. The response shows available amounts after the hypothetical purchase. The preview writes nothing. Applying funding and recording the expense are separate operations.

## Log a purchase

Use a full token. Get an account ID with `worthnook "$API/accounts" | jq '.accounts[] | {id, name}'`. The following example writes a ₹340 expense on an INR ledger. Replace the account ID first.

```sh
ACCOUNT_ID=replace-me
TODAY=$(worthnook "$API/bootstrap" | jq -r .today)
ID=$(uuidgen)
worthnook "$API/transactions" --json "$(jq -n --arg id "$ID" --arg accountId "$ACCOUNT_ID" --arg date "$TODAY" \
  '{id:$id, accountId:$accountId, date:$date, payeeName:"Swiggy", amountCents:-34000}')"
worthnook "$API/transactions/$ID" | jq .transaction
```

- Use integer minor units. Read `GET /settings` for currency and minor digits. Expenses are negative, refunds and income are positive. Dates use `YYYY-MM-DD`. A budget month uses `YYYY-MM`.
- Pass a fresh UUID for each new transaction. If the reply is lost, fetch that ID. Reusing it returns 409 without making a second purchase or transfer. Other create operations may duplicate if retried blindly, so send those through [`POST /changes`](MCP.md#make-several-changes-together).
- Errors carry `code` and `error`. Check `issues` on validation failures. Unknown fields return 400, stale payments return 409 and an invalid ledger change rolls back with 422.

## Find an operation

For a SIP or another investment contribution, set `isInvesting` to `true` on `POST /category-groups`, `PATCH /category-groups/:id` or a group in `POST /bootstrap/apply`. The default is `false`. A group cannot also have `isIncome: true`. The change applies to past entries too. Check the category flags in `GET /budget/snapshot`.

Overview flows, period reports, monthly history, monthly review and register totals report `investingCents` separately. An outgoing contribution increases it. Money coming back reduces it. Net income remains income less spending. Filter `GET /transactions/search` by `metric=investing` for both directions. Assignments and cash flow still include these payments.

Import [the OpenAPI 3.1 document](http://127.0.0.1:8787/api/v1/openapi.json) from your instance. It describes the routes, authentication, request fields and status codes. The budget snapshot, preview and comparison include response schemas. See [route tests](src/routes/) for other responses.

| Task | Request relative to `/api/v1` |
| --- | --- |
| Find accounts, category balances and unpaid bills | `GET /budget/snapshot`. Match each bill’s `categoryId` to the category’s `id`. The amount due is positive. |
| Search a register | `GET /transactions/search?query=Swiggy&limit=20`. Repeat `accountId` for multiple accounts and pass `nextCursor` as `cursor` for the next page. |
| Total the spending in a search | Add `totals=spending` to a search, with or without dates. It returns only purchases and refunds. `totals` splits them by category, payee and day or budget month, and lists the largest purchases. Send `metric=spending` with each later `cursor` to stay on the same rows. |
| Keep a spending report | `POST /reports/saved` with a `name` and `filters`, which take a search’s own filter names. Without `endDate` it keeps growing. `GET /reports/saved` lists every report with its total and `GET /reports/saved/{id}` returns the same `totals` as a search. If a filtered account, category, payee or tag is gone, `gone` names it and there is no total. |
| Tag transactions | Send `tags` when you create or change one, which replaces the whole list. For up to 200 together, `POST /transactions/bulk-update` with `addTags` or `removeTags` in `patch`. For everything a search matches, `POST /transactions/tag-matching` with the search’s `filters`, `addTags` or `removeTags`, and the `count` you expect, from `totals.entryCount`. If another number matches, it answers 409 and saves nothing. Send its `changeId` to `POST /changes/undo` to reverse it. Search with `tag` or `excludeTag`. |
| Rename or delete a tag | `GET /tags` lists each tag with its count. `PATCH /tags` with `tag` and `name` renames it everywhere, and merges the two if `name` is another tag. `DELETE /tags?tag=Goa%20trip` removes it everywhere. Send the returned `changeId` as `id` to `POST /changes/undo` to reverse either. |
| Read a receipt | `POST /receipts/read` with its `text`, one printed row per line. It returns a draft and saves nothing. It works with the assistant off, but then finds less. |
| Save and total places | Send `location` with `lat`, `lng` and an optional `name` on `POST /transactions`. `GET /reports/places` with `startDate` and `endDate` totals spending by place, and `unplaced` is the rest. |
| Schedule reminders | `GET /reminders` lists what to say on which day in the next 30 days. Replace the whole list each time you read it. |
| Transfer money | `POST /transactions` with a negative amount on the source account and a destination `transferAccountId`. Both legs save together. |
| Set an assignment | `POST /budget/assign` with `month`, `categoryId` and the **total** `assignedCents` |
| Set targets | `PUT /budget/targets` with `month` and up to 200 `targets`, each a `categoryId` and `target`. All are saved or none are. `target.startMonth` makes earlier months ignore it. `month` only picks which month’s figures come back. |
| Make several changes together | `POST /changes/preview` with `steps`, then `POST /changes` with the same `steps` and a new UUID as `requestId`. All are saved or none are. See [the format](MCP.md#make-several-changes-together). |
| See or undo changes | `GET /changes`, then `POST /changes/undo` with an `id`. A 409 means later changes touched the same data. |
| Plan payday | `POST /budget/preview` with `{"month":"2026-12","scenario":{"kind":"payday"}}`. Cover bills, overspending, card payments and targets first. Remaining cash can top up other categories to their average monthly spending over up to 12 prior months. The average starts after the last empty month. |
| Compare alternatives | `POST /budget/compare` with two or three [named scenarios](MCP.md#compare-plans). Both preview routes accept read-only tokens. |
| Apply or undo a plan | `POST /budget/apply` with the selected `month`, `scenario` and `revision`. Submit the returned `undo` to the same route to reverse the batch. A 409 means review again. |
| Project cash flow | `GET /cash-flow?through=2027-01-31`, optionally with `accountId`. Compare `projectedBalanceCents` with `withoutIncomeCents` or pass a deposit’s `incomeKey` as `skipIncome` to miss just that one. Same-day payments come first. Unscheduled spending is excluded. |
| Reconcile | `GET /accounts/{id}/reconcile`, then POST to the same path with `revision`, `statementBalanceCents` and `transactionIds` to toggle. Only an exact match saves. To record a difference you cannot explain, send it as `adjustmentCents`, and one entry dated today is added. Card debt is negative. Entries counted get `reconciledAt`. Changing their amount, date, account or cleared flag, or deleting them, then returns 409 `entry_reconciled` until you send `changeReconciled`. |
| Preview a funding strategy | `GET /budget/auto-assign?month=2026-12` before `POST /budget/auto-assign` |
| Settle a bill | `GET /bills/summary`, then `POST /bills/{id}/mark-paid` for the row with `canMarkPaid`. Send its `dueDate` with an existing `paymentOptions` ID as `transactionId`, or a new UUID as `id` to book a payment. Repeat the same body after a lost reply. To pass over a payment, send only the `dueDate` to `POST /bills/{id}/skip`. |
| Check everyday spending room | `GET /reports/spending-room` |
| Preview dated goals | `GET /reports/goals?monthlyCents=700000` |
| Review a budget month | `GET /reports/review?month=2026-12` |
| Compare monthly changes | `GET /reports/forecast?months=12&everydayCents=3000000&extraCents=1000000&cutCents=500000` |
| Review recurring charges | `GET /reports/recurring` |
| Check a period | `GET /reports/period?startDate=2026-12-01&endDate=2026-12-12` |

## Backups

[Back up](https://worthnook.app/docs/self-hosting/#back-up) and [restore](https://worthnook.app/docs/self-hosting/#restore) cover a Docker server. Without Docker, run these from the repository root. A restore refuses to replace an existing file.

```sh
just db-backup /absolute/path/to/backups
just db-restore /absolute/path/to/backups/generations/BACKUP /absolute/path/to/new.db
```

## Configuration

The docs list [every setting and its default](https://worthnook.app/docs/self-hosting/#settings). For direct Bun runs, copy [the environment template](.env.example) to `server/.env`. The server applies its database migrations on startup.
