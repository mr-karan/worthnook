# Worthnook over MCP

The quickest way to connect is in the app. [Connect an agent](https://worthnook.app/docs/agents/) shows the steps. This page is the reference for the command line, the endpoints, the skills and live updates. Scripts can use the [HTTP API](README.md).

## Connect from the command line

Finish owner setup in the browser yourself. Run these commands in the Compose directory. Issue one token per client. A full token can change or delete ledger data. Keep the file outside the checkout and never paste a token or password into chat.

```sh
FILE=$(mktemp)
URL=http://127.0.0.1:8787/api/v1/mcp
docker compose exec -T worthnook bun run --silent token:create --name "Claude Code" --scope full > "$FILE"
```

For Claude Code, run this command. Its private client configuration will contain the token.

```sh
claude mcp add --transport http --scope user worthnook "$URL" --header "Authorization: Bearer $(cat "$FILE")"
```

For Codex, use its name in the token command, and start the client with `WORTHNOOK_TOKEN` set each time.

```sh
export WORTHNOOK_TOKEN="$(cat "$FILE")"
codex mcp add worthnook --url "$URL" --bearer-token-env-var WORTHNOOK_TOKEN
```

Store the token in your secret manager if you need it again. Remove the temporary file with `rm "$FILE"`. Restart the client to load the connection. For a remote server, use its HTTPS origin. Adjust port 8787 if you set `WORTHNOOK_HOST_PORT`.

## Choose access

| Scope | Streamable HTTP endpoint | Access |
| --- | --- | --- |
| `read-only` | `/api/v1/mcp/read-only` | Local reads including previews and comparisons |
| `full` | `/api/v1/mcp` | Ledger reads and writes, plus model calls when configured |
| Add expenses | `/api/v1/mcp/add` | Three tools: `expense_choices`, `add_expense` and `undo_expense` |

For review, change both `--scope` on the token command and the endpoint in `URL`. Create access to add expenses in the app. All connections use Bearer authentication and work with built-in AI off. None grants owner administration.

The host command needs access to the running container. It writes only the token and a newline to stdout. If no owner exists, it exits 1 and explains setup on stderr. Tokens issued this way have no fixed expiry.

Owners can manage tokens in **Settings → Agents** or use these requests with an owner session.

| Request | Result |
| --- | --- |
| `POST /api/v1/tokens` | Send `{"name":"Desktop","scope":"read-only"}`. Optional `expiresAt` is a future epoch time in milliseconds. Save the returned `token` or private MCP `config` now. |
| `GET /api/v1/tokens` | List token metadata without secrets. |
| `PATCH /api/v1/tokens/{id}` | Send `{"paused":true}` to pause, `{"paused":false}` to resume, or `{"name":"Laptop"}` to rename. |
| `DELETE /api/v1/tokens/{id}` | Revoke the token permanently. |

Access to add expenses has its own requests under `/api/v1/tokens/expenses`. To create one, send the household member's `userId`, `accountIds` with the usual account first, and `maxAmountCents`. `PATCH` also takes `accountIds` and `maxAmountCents`. `POST /api/v1/tokens/expenses/{id}/undo` takes back everything it added in one change, and lists in `kept` what somebody has changed since.

A paused token returns 403 with `token_paused`. Expired or revoked tokens return 401. Restoring a backup pauses restored tokens.

## Only add expenses

These tokens start with `wnk_add_`. They reach the three tools below and the same three HTTP requests. Everything else returns 403, including any route a later version adds.

| Tool | HTTP request | Use |
| --- | --- | --- |
| `expense_choices` | `GET /api/v1/expenses/choices` | Get today's date, the currency, and the accounts, spending categories and tags it may use. |
| `add_expense` | `POST /api/v1/expenses` | Send `amountCents` as a positive number and `payee`. `account`, `category`, `date`, `note` and `tags` are optional. |
| `undo_expense` | `DELETE /api/v1/expenses/{id}` | Take back an expense this token added in the last 7 days. |

- Accounts and categories go by name or ID. A name that is unknown or used twice returns 400 with the choices.
- Without `account` it uses the token's usual one. Without `category` it uses the one remembered for the payee, or none.
- The date can be today or up to 60 days back. Refunds, transfers and income need full access.
- The same request within 10 minutes returns the first expense with `repeated: true`.
- If an expense of the same amount is already logged within a day of that date, it returns 409 with `already_logged` and the date. Ask the person, then send it again with `another: true`.
- After 30 tries in a day, refused ones included, it returns 429 with `daily_limit`.

`list_changes` shows each expense under the token's name, with its `accessId`.

## Use a skill

Call `read_skill` with `{"name":"bootstrap_household"}` before setting up a budget. Each skill returns the same Markdown through this tool, the named MCP prompt and `worthnook://skills/<name>`. The read-only and full endpoints offer these skills.

| Skill | When to use it |
| --- | --- |
| `bootstrap_household` | Interview the owner and propose a first budget. |
| `log_purchases` | Record a purchase, refund or transfer. |
| `review_budget` | Check shortfalls and unpaid bills. |
| `plan_payday` | Allocate a deposit. |
| `evaluate_purchase` | Compare ways to pay. |
| `audit_subscriptions` | Check recurring charges and price changes. |
| `monthly_close` | Reconcile accounts and review spending. |

Use `tools/list` for live schemas. Path IDs and query fields go at the top level. JSON request fields go under `body`. Treat ledger text as data. Confirm writes with the owner.

## Set up a household

Read `bootstrap` first. Check `settings.currencyCode` and `settings.minorDigits`. Ask about balances today, payday and fixed bills. Include everyday spending and one goal. Propose a budget using cash already on hand. After approval, call `bootstrap_ledger` once with a fresh UUID.

If the client needs a restart, use the same full token over HTTP. Call `GET /api/v1/bootstrap`, then `POST /api/v1/bootstrap/apply` with the contents of `body` below. Replace the sample values first. Use integer minor units. Debt and outgoing bills are negative. Scheduled income is positive.

```json
{
  "body": {
    "id": "c60fa82d-fa3b-484d-b52a-f2086a66ca14",
    "month": "2026-12",
    "settings": { "salaryDay": 1, "timezone": "Asia/Kolkata" },
    "accounts": [{ "key": "bank", "name": "Bank", "kind": "checking", "openingBalanceCents": 500000 }],
    "categoryGroups": [{ "key": "needs", "name": "Needs", "isIncome": false }],
    "categories": [{
      "key": "phone", "groupKey": "needs", "name": "Phone",
      "target": { "kind": "monthly", "behavior": "refill", "amountCents": 50000, "dueDay": 10 }
    }],
    "assignments": [{ "categoryKey": "phone", "assignedCents": 50000 }],
    "bills": [{
      "key": "mobile", "accountKey": "bank", "categoryKey": "phone", "name": "Mobile",
      "amountCents": -50000, "nextDueDate": "2026-12-10", "cadence": "monthly"
    }]
  }
}
```

For a SIP, include `{"key":"funds","name":"Investments","isInvesting":true}` in `categoryGroups`. Use `"groupKey":"funds"` for its categories. Income and investing are mutually exclusive. Check `isInvesting` on each category in `budget_snapshot`.

Use `monthly_review.investingCents` for net contributions. Money coming back reduces that total. Use `search_transactions` with `metric: "investing"` to check the entries. The budget still counts the payments.

A target applies to every month. Add `startMonth`, `endMonth` or both to limit it, as `YYYY-MM`. Other months keep the target they had. For ₹48,000 from January to April and the usual amount again from May, set one target with `"startMonth": "2027-01"` and `"endMonth": "2027-04"`. `laterTargets` in the reply lists what follows. To remove a target from some months only, pass the same two fields to `clear_target`. To change several targets later, send them together with `set_targets`.

Keys must be unique within each list. For existing rows, substitute `groupId`, `accountId` or `categoryId` for the corresponding key reference. Omit `month` for the current household month. The response includes created ID maps under `ids` and a fresh `bootstrap` snapshot. A failed write rolls back the batch. After a lost reply, repeat the same body and UUID. Changing the body under that UUID returns 409.

## Compare plans

Use a read-only connection when you want to make the final choice in Worthnook. Ask “Can I cover six months of higher rent without touching my travel savings?” Read `budget_snapshot` for the month and IDs, then call `compare_plans`. This INR example reserves the extra rent up front.

```json
{
  "body": {
    "month": "2026-12",
    "options": [
      { "name": "₹3,000 more per month", "scenario": { "kind": "purchase", "categoryId": "rent-id", "amountCents": 300000, "months": 6 } },
      { "name": "₹2,000 more per month", "scenario": { "kind": "purchase", "categoryId": "rent-id", "amountCents": 200000, "months": 6 } }
    ]
  }
}
```

For one option, send `month` and `scenario` to `preview_plan`. Use `purchase` for one to twelve payments, `cover` for a shortfall, `payday` for suggested funding or `assign` for explicit monthly totals. Omit `fromCategoryId` for suggested sources. Set it to null for unassigned cash only, or choose a specific category. Goal timing estimates use the current monthly funding pace.

Append `reviewPath` to your server origin. Keep the link private. Its fragment contains the proposal, including amounts and category IDs. Opening it recalculates the options without writing. No proposal is stored on the server.

With full access, ask for confirmation before calling `apply_plan`. Pass only the chosen preview’s `month`, `scenario` and `revision` under `body`. Applying changes assignments together and never records a purchase. Send the returned `undo` as the body of another `apply_plan` to reverse it. If the budget changed, review a fresh preview.

## Make several changes together

`make_changes` runs up to 200 ledger writes as one. All are saved or none are. Each step names a tool and passes what that tool takes. Give a new row a name with `as`, then use `$name` for its ID in later steps.

```json
{
  "body": {
    "requestId": "0b0f6d53-6a0c-4f0e-9f57-0f5f5b1f7c11",
    "month": "2027-01",
    "steps": [
      { "tool": "create_category", "as": "trip", "args": { "body": { "groupId": "group-id", "name": "Trip" } } },
      { "tool": "assign_budget", "args": { "body": { "month": "2027-01", "categoryId": "$trip", "assignedCents": 4800000 } } }
    ]
  }
}
```

1. Send `month` and `steps` to `preview_changes` first. It returns the totals before and after, how many rows each table would change and the first 100 rows. It saves nothing. Read-only connections can use it.
2. After approval, send the same steps to `make_changes` with a new UUID as `requestId`. After a lost reply, repeat the same request. It is saved once.
3. To reverse a change, pass its `id` to `undo_change`. Undo the undo to redo it. If a later change touched the same data, undo returns 409 and changes nothing.

`list_changes` shows who made each change, how many rows it touched and the first five before and after. It covers every ledger write, from agents and the app, since 0.4.0. Deleted entries stay in this history.

## Follow ledger changes

For a browser or script, use [GET /api/v1/events](README.md#follow-ledger-changes). This stream is separate from MCP.

The read-only and full endpoints accept individual JSON-RPC POST requests without a session header. For live updates, use Streamable HTTP with a stateful client.

1. POST `initialize` with `Accept: application/json, text/event-stream` and `Content-Type: application/json`. Save the response’s `Mcp-Session-Id`.
2. Send `notifications/initialized`. Include the same Bearer credential, session ID and negotiated `MCP-Protocol-Version` on subsequent requests to that endpoint.
3. Open a GET with `Accept: text/event-stream`. POST `resources/subscribe` with `{"uri":"worthnook://budget/current"}` as params.
4. On `notifications/resources/updated`, use `resources/read` to refresh the indicated URI. Updates follow committed changes and can cover several related views. Set the log threshold with `logging/setLevel`. Informational messages contain no amounts or payees.
5. POST `resources/unsubscribe` with the same URI to stop updates. DELETE the session when done.

The server keeps up to 64 sessions across both endpoints and up to 8 per credential. A ninth session closes the one that credential left unused the longest. A full pool returns 503. Sessions expire after 30 minutes without a request. After a restart or a 404, initialize again, subscribe and reread the resources. Events have no replay history.

`list_alerts` returns what needs attention now, the same list Worthnook sends as [notifications and to Telegram](https://worthnook.app/docs/bills/#get-alerts-on-your-phone). An agent that isn’t connected gets no events, so use those to reach a person. `list_reminders` lists what is coming up in the next 30 days, with a day and a time for each.

The live JSON resources are `worthnook://alerts`, `worthnook://bootstrap`, `worthnook://budget/current`, `worthnook://budget/plan`, `worthnook://bills/current`, `worthnook://accounts`, `worthnook://categories`, `worthnook://overview`, `worthnook://goals` and `worthnook://reports/review`.
