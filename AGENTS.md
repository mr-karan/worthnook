# Worthnook agent guide

Read [README.md](README.md) for component roles. `CLAUDE.md` is a symlink to this file; edit this file only.

## Architecture

The server owns the database. Every write is a REST call against the Hono server's SQLite file (`bun:sqlite` + Drizzle). There is no sync engine, no CRDT, and no offline write queue. A client that cannot reach the server fails the write loudly and saves nothing. Clients may keep a read-only response cache for fast launch.

Worthnook is single-user. The first completed `/api/v1/auth/setup` claims the singleton `owner` row (`id = 'owner'`) atomically. Sessions store only the SHA-256 hash of a 32-byte random token in `sessions` and authenticate either via an HttpOnly cookie (`worthnook_session`, same-origin checked on writes) or `Authorization: Bearer <token>` (for the iOS app).

## Components

| Component | Path | Role |
| --- | --- | --- |
| Server | `server/` | Bun + Hono + Drizzle + SQLite (11 tables). Owns the ledger, envelope math, bills, auth, and AI endpoints. |
| Web client | `server/webapp/` | React SPA served at `/app/`. Overview, Plan, Activity, Bills, Accounts, Settings, Assistant drawer, and Quick Log. |
| iOS 26 app | `ios/` | Standalone SwiftUI app + `WorthnookKit` + Widgets + Share extension. |
| Landing site | `website/site/` | Static marketing landing page served at `worthnook.app`. |

`just check` typechecks and tests `server/`, `server/webapp/`, and the design-token exporter (`tools/export-design-tokens.ts`).

## Where to look

| Work | Entry points |
| --- | --- |
| HTTP routes and middleware | `server/src/app.ts` |
| Schema and integrity | `server/src/db/schema.ts`, `server/src/db/integrity.ts`, `server/src/repos/command.ts` |
| Single-user auth and sessions | `server/src/auth/owner.ts`, `server/src/auth/sessions.ts`, `server/src/routes/auth.ts` |
| YNAB envelope math and targets | `server/src/budget/rollover.ts`, `server/src/budget/targets.ts`, `server/src/repos/budget.ts` |
| Transactions, transfers, payee memory | `server/src/transactions/mutations.ts`, `server/src/transactions/transfers.ts`, `server/src/transactions/payee_memory.ts` |
| Bills and reminders | `server/src/bills/schedule.ts`, `server/src/bills/bills.ts`, `server/src/bills/summary.ts`, `server/src/routes/bills.ts` |
| Bootstrap payload | `server/src/routes/bootstrap.ts` |
| Quick Log parse and SSE Ask | `server/src/ai/quick_entry_parser.ts`, `server/src/ai/ask.ts`, `server/src/routes/ai.ts` |
| Period flows and reports | `server/src/repos/overview.ts`, `server/src/reports/insights.ts`, `server/src/routes/reports.ts` |

## Financial invariants

- Money uses signed integer minor units (`amountCents`). Negative is money out (spending, outgoing bill); positive is money in (income, refund). Dates are `YYYY-MM-DD`, timestamps epoch ms, entity IDs UUID text.
- Every financial write runs inside `recordCommand` (`server/src/repos/command.ts`), which opens one SQLite transaction and runs `validateProjectedState` (`server/src/db/integrity.ts`) before committing. An illegal projected state returns 422 `projection_invalid`.
- Spending is gross minus refunds, and a refund is never income. `periodFlows()` in `server/src/repos/overview.ts` is the single implementation shared by `/api/v1/overview` and `/api/v1/reports/*`.
- Card payments are two-leg transfers. `server/src/transactions/card_payments/` holds the shared classifier and fixtures.
- Envelope rollover lives in `server/src/budget/rollover.ts`. Only positive Available carries forward. Cash overspending reduces next month's Ready to Assign; credit card overspending remains card debt and never moves into the card payment envelope.
- Marking a bill paid (`POST /api/v1/bills/:id/mark-paid`) books or links the transaction (`recurrenceId`) and advances `nextDueDate` (clamping `anchorDay`) inside one `recordCommand` transaction. Retrying with the same `id` is idempotent.
- Every JSON request body and query string parses strictly with Zod (`z.strictObject`). Unknown keys return 400.
- Clients render server figures. Do not duplicate rollover, spending, or bill-coverage math in React or Swift.

## AI boundaries

- The LLM has exactly two jobs: parsing a quick-entry line (`POST /api/v1/ai/parse`) into an unsaved draft, and answering read-only financial questions (`POST /api/v1/ai/ask`, streaming SSE `tool`, `delta`, `done`, `error` frames).
- Deterministic payee memory (`payee_categories`, updated whenever a non-transfer transaction saves a payee and category) and the static merchant dictionary always outrank the model's category hint.
- Ask calls deterministic repo aggregates directly (`budget_plan`, `bills_summary`, `accounts`, `spending_breakdown`, `spending_trends`, `income_expense`, `search_transactions`) and wraps ledger text as untrusted data. Ask never performs writes.

## Design tokens and iOS app

- `server/webapp/src/index.css` is the single source of truth for Worthnook's palette. `bun tools/export-design-tokens.ts` exports it to `ios/WorthnookKit/Sources/WorthnookKit/DesignTokens/Tokens.swift`; `just check` verifies they stay in sync.
- The iOS app is native SwiftUI targeting iOS 26 with Liquid Glass on system chrome, Keychain Bearer session storage, read-only `ResponseCache`, local `BillReminderScheduler` notifications driven by `bootstrap.bills.reminders`, and zero third-party Swift dependencies.

## Out of scope

Sync engines, CRDTs, multi-user households, OAuth/MCP servers, bank SMS Shortcuts capture, PDF/CSV/XLSX statement extraction, multi-stage rules engines, tags, investment tracking, and a separate CLI.
