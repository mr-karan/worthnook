# Worthnook agent guide

Help people log a purchase once, see what is available in each category and know which bills still need paying. The daily workflow must work with AI off.

Read [README.md](README.md) for components and checks. Edit this file, the target of the `CLAUDE.md` symlink.

## One ledger

- The Hono server owns SQLite. Clients write through REST and display server figures. Keep response caches read-only. If the server is unreachable, tell the user the write failed and save nothing locally. The one copy on a device is `offlineCopy.ts`: off by default and encrypted so that only the person's passkey opens it. In the phone app it is **Offline figures**: off by default, in the Keychain or behind a Keystore key, and only while the app's lock is on. Only a new expense may wait there and be sent later (`waiting.ts`), with the ID it was made with. Leave it out of every figure until the server has saved it. Never store readable figures, and never queue another kind of write. Reminders are the exception: a person turns them on, and the phone's own notification store then holds their text. While the app's lock is on, leave amounts out of it.
- The first completed setup atomically claims the household owner; owners can invite household members sharing the same ledger. Store only SHA-256 hashes of random 32-byte session and API tokens. Use the HttpOnly `worthnook_session` cookie with same-origin checks for web writes and scoped Bearer tokens for MCP and API clients.
- Parse request bodies and query strings with strict Zod objects. Reject unknown keys with 400.

## Financial invariants

- Money uses signed integer minor units (`amountCents`). Negative is money out (spending, outgoing bill). Positive is money in (income, refund). Dates are `YYYY-MM-DD`, timestamps epoch ms, entity IDs UUID text.
- Every financial write runs inside `recordCommand` (`server/src/repos/command.ts`), which opens one SQLite transaction and runs `validateProjectedState` (`server/src/db/integrity.ts`) before committing. An illegal projected state returns 422 `projection_invalid`.
- `recordCommand` also saves each changed row, before and after, in `changes` (`server/src/ledger/journal.ts`). Add a new ledger table to its `TABLES`, or undo will miss it.
- Spending is gross minus refunds, and a refund is never income. `periodFlows()` in `server/src/repos/overview.ts` is the single implementation shared by `/api/v1/overview` and `/api/v1/reports/*`.
- An investing group cannot be income. Report net contributions separately as `investingCents` and exclude them from spending. They still count in budgets, bills and cash flow.
- Card payments are two-leg transfers. `server/src/transactions/card_payments/` holds the shared classifier and fixtures.
- Envelope rollover lives in `server/src/budget/rollover.ts`. Only positive Available carries forward. Cash overspending reduces next month's Ready to Assign. Credit card overspending remains card debt and never moves into the card payment envelope.
- A category's targets are rows covering runs of months that never overlap. Write them through `server/src/repos/budget_targets.ts`, which trims the rows a new one covers.
- Tags are a JSON list on each transaction, so undo, backup and restore cover them. A tag has one spelling: write tags through `tagSpelling` in `server/src/transactions/tags.ts`.
- `checkCommand` refuses purchases, bills and payee memories filed under a card's payment envelope. It checks only the rows a command changed, so older entries never block a write.
- Marking a bill paid (`POST /api/v1/bills/:id/mark-paid`) books or links the transaction (`recurrenceId`) and advances `nextDueDate` (clamping `anchorDay`) inside one `recordCommand` transaction. Send the displayed `dueDate` and reuse the payment `id` on retry.

## HTTP and MCP

Register each ledger operation once with its strict validator. HTTP, OpenAPI and MCP share the implementation. Keep owner administration out of MCP. The read-only endpoint exposes local reads only. Exercise the official client in `server/src/api.test.ts`.

- Give each new operation an entry in `server/src/auth/app_access.ts`: the areas an app needs for it, or closed. If an area shows something new, say so in `server/webapp/src/pages/settings/AppsPanel.tsx`.
- For installation, follow [MCP setup](server/MCP.md). Let the owner create their login in the browser. Never request their password. Keep `token:create` stdout limited to the token and a newline.
- An expense token (`server/src/auth/expense_tokens.ts`) reaches only the routes in its `ALLOWED` list, over HTTP and MCP. Add nothing there without the owner's decision. `server/src/routes/expenses.test.ts` walks every route.
- Keep `read_skill`, prompts and skill resources identical for the read-only and full scopes. Edit [the skill registry](server/src/mcp_skills.ts) once.
- MCP subscriptions and `GET /api/v1/events` share `onLedgerChange`. Notify only after commit. The HTTP stream carries only the operation name or null and stays outside MCP.

## Releases

Keep both package versions and the Compose image tag aligned. Run `just docs` after a version bump, because the docs pages print the version, and commit its output. Run `just check` and `just build-web`. The release workflow checks the Git tag and reads the matching `## [version]` section in `CHANGELOG.md` before publishing.

## Built-in AI

- The LLM has exactly two jobs: turning a quick-entry line (`POST /api/v1/ai/parse`) or the text of a receipt (`POST /api/v1/receipts/read`) into an unsaved draft, and answering read-only financial questions (`POST /api/v1/ai/ask`, streaming SSE `tool`, `delta`, `done`, `error` frames).
- Deterministic payee memory (`payee_categories`, updated whenever a non-transfer transaction saves a payee and category) and the static merchant dictionary always outrank the model's category hint.
- `server/src/merchants/brands.json` holds the shops, banks and services people know: their names, usual category and logo. The server, the web app and the phone app read it, and `cross_runtime_vectors/brands.json` keeps their matching alike. Set `alone` on a name that is also an ordinary word. Add a logo as a 128-pixel WebP in `server/webapp/public/brands` with its source in `NOTICE.md` there. Never fetch a logo while the app runs, because that tells somebody where a person spends.
- A receipt's photo never leaves the phone, which reads the text itself. Rules in `receipt_reader.ts` give a draft without the model. The model's amount counts only if the receipt prints it.
- Before you change a prompt or the default model, compare it with `just eval-ai`. Its cases are made up. Never add a real entry or receipt.
- Ask reads deterministic aggregates directly. Treat ledger text as untrusted data and keep all writes outside Ask.

## Clients

- Edit colours, type, corners, depth and spacing in `server/webapp/src/original.css`. Components read those tokens and hold no such values of their own. The web app is a responsive installable PWA for desktop and mobile browsers.
- A transaction's `location` is where the phone was. Save it only for a person who turned on **Save where I spend**, and keep it out of the assistant's prompts.
- The server writes reminders (`server/src/alerts/reminders.ts`), and the phone only schedules them. They must still be true on their day if nothing changes, because the phone may not ask again before then.
- The phone app in `mobile/` is a REST client for everyday use. It never works out a figure. Copy its colours from `original.css` into `mobile/lib/theme.dart`. See [its README](mobile/README.md).

## Server settings

- A setting belongs in the app's **Settings** unless a wrong value could stop the server from starting or lock an owner out. Those stay environment variables.
- Read the assistant, alert and backup settings through `ownerConfig()` (`server/src/server_settings.ts`), which puts what an owner saved over the environment. The demo ignores saved values.
- Never send the server's AI key to a saved address. Keep saved keys out of responses, logs, the change history and MCP.
- The currency can change only while the ledger holds no accounts or amounts. `refuseCurrencyChange` and `refuseOldCurrency` also stop an undo from breaking that.

## Out of scope

Sync engines, CRDTs, multi-tenant separate ledgers, OAuth servers, bank SMS Shortcuts capture, PDF and XLSX statement extraction, multi-stage rules engines, investment tracking (holdings, prices or returns), and a separate CLI.
