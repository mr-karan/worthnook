# Worthnook agent guide

Read [README.md](README.md) for component roles and
[CONTRIBUTING.md](CONTRIBUTING.md) for checks and release procedure.
`CLAUDE.md` is a symlink to this file. Edit this file only.

## Architecture

The server owns the database. Every write is a REST call against the Hono
server's SQLite file. There is no sync, no CRDT, no merge, no offline mutation
queue and no outbox. A client that cannot reach the server fails the write
loudly and saves nothing.

The one exception is bank SMS capture: a raw message is evidence, not a ledger
write. When the server is unreachable it may wait on the capturing iPhone until
the server accepts it. Nothing else may queue on a device.

Worthnook trusts what it captures: a bank message or a statement line books
straight into the ledger, and a person fixes a wrong row by editing it. There
is no review step, no reviewed state and no duplicate verdict.

On the server, `POST /api/v1/sms/ingest` stores the message in `sms_captures`
before calling the model, so an outage leaves it `pending` and a re-ingest
retries it. Both phones share one set of captures, a deliberate privacy trade
for a self-hosted household server. Messages that are not transactions are
discarded, never stored: the bank filter rejects OTP and verification-code
wording deterministically before the insert, whether or not AI is enabled. It
also rejects wording that proves no money moved yet (a scheduled debit, a
payment request, a decline, an AutoPay activation, reward points, a refund
only initiated) unless a posted-money verb remains outside that phrase. The
model's `not_a_txn` deletes the capture.

Two identities, on purpose. A capture's unique `source_ref` is the CONTENT
hash of sender and body, so the same message from two phones or a retry is one
capture. The bank reference (`sms:ref:<ref>`) is only the transaction's
`originRef`, which is account-scoped, so the debit and credit messages of one
own-account transfer that print the same UTR stay two captures. Never merge
captures by bank reference. Their two rows are linked as one transfer pair
automatically when the evidence is unambiguous
(`server/src/transactions/own_transfers.ts`): exactly one opposite row on
another on-budget, non-tracking account within 3 days shares the bank
reference, or, without one, exactly one opposite row within 1 day where both
sides name a household member, or, for a card payment, exactly one opposite
debit on a cash account within 3 days when the card side's own text reads as
a payment received (the shared card-payment classifier, strong tier). An
issuer's second message about a paired card payment links to that card leg.
Otherwise each books as its own row.

A parsed message books itself (`server/src/routes/sms.ts`). A row on the
account that holds its `originRef`, or one with the same payee and amount
within two days, is the same payment: the capture links to it (`linked`) and
the row is filled in and cleared. So is the one same-amount SMS row a day
apart of the other kind when a bank sends a debit alert and an "AutoPay
success" or "standing instruction executed" message for one debit; two
alerts, or two confirmations, stay two payments. Otherwise the server books a cleared row with
`origin: "sms"` through `createTransaction`, so rules, category resolution and
the card-payment auto-convert all run (`confirmed`). A message with no unique
account, or whose amount or direction the text contradicts, is `unreadable`
and keeps its draft; it and `pending` are the one notice clients show, and
`POST /captures/{id}/confirm` books it from the fields a person sends.
Deleting a booked row keeps its capture's status, so the same message from
the second phone never books again.

The server may read a statement document. `POST /api/v1/import/statements`
takes one PDF, CSV or XLSX file for one account and returns rows. Bank files
have no common layout, so the server writes no per-bank parser, column
mapping or header detection: the file becomes raw text or a raw cell grid,
and the model finds the rows. Code then grounds every row against that raw
extraction: a row whose amount, balance or date is not written on the line it
cites, or whose sign the running balance contradicts, is refused, never
repaired. A PDF with no text layer is rendered to page images for the vision
model; those rows cannot be grounded, so they come back unverified and start
unselected. The file, its text, its images and any PDF password live only for
the request: nothing is stored or logged. The rows
then go through the same reconciliation as an agent's rows:
`/api/v1/import/reconcile` and `/confirm` classify them against the ledger, and
`/confirm` writes only the rows its caller selects. The web Import page selects
every verified `new` and `card_payment` row right after upload and lists the
unverified and `possible_duplicate` rows for a person to add. A matched row is
filled in and cleared, because the statement line is bank evidence.
Extraction alone never books.
Karan lifted the old "no server-side document parser" rule on 2026-10-16.

Do not add replication, an offline write path, or a second client that needs
its own copy of a domain rule.

## Components

| Component | Path | Role |
| --- | --- | --- |
| Server | `server/` | Hono + SQLite. Owns the ledger, every rule, every total. |
| Web client | `server/webapp/` | React. The full surface: overview, activity, plan, accounts, rules. |
| iPhone app | `ios/` (Xcode install only, not on the App Store) | SwiftUI. Capture, judge, read. |
| CLI | `cli/` | Scripting and quick checks against the same API. |
| MCP adapter | `mcp/` | Thin agent adapter; rules under Boundaries. |

`just check` typechecks and tests every TypeScript package, the same as CI.

## Where to look

| Work | Entry points |
| --- | --- |
| HTTP routes and auth | `server/src/app.ts`, `server/src/routes/transactions.ts` |
| OAuth for the built-in MCP | `server/src/auth/oauth.ts`, `server/src/routes/oauth.ts`, `server/src/mcp/oauth.test.ts` |
| Schema and command boundary | `server/src/db/schema.ts`, `server/src/repos/command.ts` |
| Write-time integrity | `server/src/db/integrity.ts` |
| Server configuration | `server/src/config.ts`, `server/.env.example` |
| SMS capture and parsing | `server/src/routes/sms.ts`, `server/src/routes/captures.ts`, `server/src/ai/sms_parser.ts`, `server/src/ai/payee_normalizer.ts` |
| Card payments | `server/src/transactions/card_payments.ts` and `card_payments/` fixtures |
| Card EMI and fee narration | `server/src/transactions/card_charges.ts` and its fixtures |
| Frozen cards | `server/src/reports/frozen_cards.ts`, `server/src/routes/frozen_cards.test.ts`, `server/webapp/src/pages/overview/FrozenCardWarning.tsx` |
| Cost of credit | `server/src/reports/card_costs.ts`, `server/src/routes/reports_card_costs.ts`, `server/webapp/src/pages/insights/CardCosts.tsx` |
| Statement reconciliation | `server/src/routes/import_reconciliation.ts`, `server/src/statements/reconciliation.ts` |
| Statement upload | `server/src/routes/import_statements.ts`, `server/src/statements/extract/`, `server/webapp/src/pages/ImportPage.tsx` |
| Quick Entry | `server/src/ai/quick_entry_parser.ts`, `server/webapp/src/components/shell/QuickAddDialog.tsx` |
| Assistant panel | `server/src/routes/assistant.ts`, `server/src/assistant/`, `server/webapp/src/components/assistant/` |
| Transaction search and totals | `server/src/transactions/search.ts` |
| Insights reports | `server/src/reports/insights.ts`, `server/src/routes/reports_insights.ts`, `server/src/reports/insights.test.ts`, `server/webapp/src/pages/InsightsPage.tsx` |
| Dates and household today | `server/src/time.ts` |
| Net position and tracking accounts | `server/src/reports/net_position.ts`, `server/src/accounts/tracking.ts` |

The generated OpenAPI document is the endpoint inventory. See
[server authentication](server/README.md#authentication) for public paths.
Do not add a manual route catalog here.

## Financial invariants

- Money uses integer minor units. An account's currency determines the decimal
  scale of its `amountCents` and balance; the plan currency (the household
  currency, `WORTHNOOK_DEFAULT_CURRENCY`, locked in `settings`) determines
  the scale of every plan figure: `planAmountCents`, envelopes, totals and
  reports. Never assume two digits for either. The server freezes the scale of
  each currency in `currencies` the first time the ledger meets it and publishes
  the list in `GET /api/v1/users`; clients take digits from there, never from
  `Intl`. Dates use `YYYY-MM-DD`, timestamps epoch ms, and domain entity IDs UUID
  text. User IDs are the exception below.
- Server financial commands run inside `recordCommand`. It opens one SQLite
  transaction, and a nested call joins the outer one instead of opening a
  savepoint, so a command commits or rolls back whole. Before committing it
  runs `validateProjectedState` (`server/src/db/integrity.ts`), which refuses
  dangling references and illegal transfer or money shapes.
- EVERY AGGREGATE READS THE PLAN AMOUNT. `transactions.plan_amount_cents` is a
  generated column: the row's plan-currency override when it holds one (only a
  row on a foreign account does), else `amount_cents`. A total, envelope, Ready
  to Assign figure or report that reads `amount_cents` adds yen to rupees and
  nothing crashes, so read `planAmountCents`, and `openingBalancePlanCents` for
  an opening balance. `server/src/transactions/multi_currency_totals.test.ts`
  seeds a yen account and requires every total to carry the rupee value.
- SPENDING IS GROSS MINUS REFUNDS, and a refund is never income. A positive
  amount in an expense category is a refund: it reduces spending and stays out
  of `incomeCents`. Report `refundsCents` alongside so the netting is visible.
  `periodFlows()` in `server/src/repos/overview.ts` is the one implementation;
  `/api/v1/overview` and `/api/v1/reports/*` read it and must agree to the cent
  for the same window. Do not write a second definition;
  `server/src/routes/reports.test.ts` pins the arithmetic.
- Every row counts. There is no duplicate link: a payment booked twice is
  fixed by deleting one row, and migration `0001` deleted the rows the old
  duplicate verdict had already excluded.
- Card payments are transfers. Extend the shared classifier named above and its
  fixtures instead of adding wording rules elsewhere. Auto-conversion requires
  a strong signal and one unambiguous card. A synthetic card leg is uncleared
  with `origin: 'transfer'`; later card evidence confirms it instead of adding
  another payment.
- Plan rollover follows envelope budgeting, in one implementation:
  `server/src/budget/rollover.ts`. Only a positive Available carries into the
  next month. Cash overspending resets and leaves Ready to Assign next month;
  card overspending resets and stays card debt, so a card's payment envelope
  holds only spending a category had money for. Ready to Assign is cash in
  on-budget non-card accounts minus every Available minus this month's card
  overspending minus money assigned to later months (from the current month
  on; a past month ignores later money); card debt is never subtracted twice.
  `budget.test.ts` pins these rules. "Month ahead" is the plan's own answer to
  "is next month funded before it starts": every target met, nothing
  overspent, Ready to Assign not negative (`server/src/repos/month_ahead.ts`).
  Age of Money is not that figure: it ignores opening balances and cannot see
  card float.
- Reconciliation adjustments are not ordinary cash flow. There are no splits
  and no transaction groups: a transaction is one row, and the only structural
  linkage left is the transfer pair. A person turns a row into one leg with
  `POST /transactions/{id}/convert-to-transfer`; `GET /transactions/{id}`
  carries `cardPayment` when the row reads like a card payment.
- Booking and document references, reward points and the original price are
  annotations in `ANNOTATION_FIELDS`, alongside `notes`. Reconciled rows accept
  these fields; totals never add points or an original price. The original
  price (`originalAmountCents` in `originalCurrency`) is what a merchant showed
  abroad: `amountCents` stays what the bank billed, and the two fields travel
  together and name a currency other than the account's. Keep every enforcement
  point on the same field set.
- AI extraction returns drafts. A draft books only through `recordCommand`,
  like any other write: SMS ingest books a draft that names one account and
  agrees with its text, and everything else waits for a person.
- A row has ONE source identity, `originRef`: the stable id its producer knows
  it by (an SMS `stableSmsId`, a statement line's content hash, a CSV FITID),
  NULL when a person typed it. `idx_tx_origin_ref` is unique per
  `(origin_ref, account_id)`, so one account cannot hold that id twice under two
  origins, while the two legs of a transfer may share the bank reference that
  names them both. Keep one identity column: a second one drifts from the
  first, and rows the write API half-fills look unclaimed to the matcher. Do not
  add a global `(origin, origin_ref)` constraint either: the value comes from an
  external agent or a bank, so global uniqueness is a promise this server
  cannot keep, and enforcing it makes a real second row unwritable. A second claim on one account is a 409
  `source_identity_conflict` naming the row that already holds the ref, so a
  retried write reads that row instead of booking a second spend.
- `cleared` is the bank's timing: an SMS or statement line clears the row it
  books or matches. `reconciled` is a statement match that locks the row.
  Neither is a person's opinion, and no column holds one.
- An illegal projected state is a 422 `projection_invalid` naming the rule that
  failed, not a 500: the caller sent a shape this ledger does not allow and can
  correct it. A stored-state assertion or a programming bug stays a plain
  `Error` and a generic 500.
- Rules are server-owned configuration. Diagnostics are log lines, not rows:
  the server keeps no feedback, event, notification, job or heartbeat table.
  `sms_captures` is not one of those: it holds the bank evidence behind a row,
  or a message a person still has to add.
- Every JSON request body parses STRICTLY, and so does the query of every
  route that accepts query parameters: an unknown key is a 400 naming it. A
  body that is not valid JSON is a 400 `invalid_json`, never an implied empty
  body. On `/transactions`, `force` is stripped first because it is a command
  flag. A column this server dropped must fail loudly on a stale client rather
  than look like a saved write. Request and response schemas are registered
  beside their routes and published at `/api/v1/openapi.json`;
  `server/src/routes/contract.test.ts` checks that every route has them and
  that seeded responses match.
- Clients render server figures. A client may add up a COMPLETE set of
  server-provided plan figures with no classification (`balancePlanCents` from
  `/accounts`, category rows from `/budget/plan`). A client never adds native
  amounts or balances across accounts and never multiplies by a rate. A client never decides what a
  row IS (spending, income, refund, transfer, card payment, adjustment) and never
  totals a partial page or a capped scan. A number that needs either comes from
  a server endpoint; add one instead of writing the rule twice.

The regression guards are `card_payment_exclusion.test.ts`,
`booking_metadata.test.ts`, `multi_currency_totals.test.ts`,
`original_price.test.ts`, `server/src/routes/sms.test.ts` and
`server/src/routes/captures.test.ts` for SMS booking,
`server/src/db/integrity.test.ts`, and, for the MCP adapter,
`server/src/mcp/integration.test.ts`. Run the guards relevant to your change.

## Users

A user has a username, a display name, a password and an admin/member role,
and lives only in better-auth's user table. Both roles have the same ledger
and own API-key rights. Only admins manage household logins. There may
be any number of users. Server code reads them through
`server/src/auth/users.ts`; clients read `GET /api/v1/users`. Every user has
a username; a login also needs a password.

An empty install opens directly on the first-admin registration form at
`/app/setup`. The first completed registration claims the instance atomically.
Keep a fresh instance private until setup is complete. Any stored user closes
setup. Admins add people, rename them and reset passwords in **Settings >
People** through session-only admin routes. The first user and every user
`user:add` creates are admins; **Settings > People** adds a member unless the
admin picks admin. Roles cannot change and users cannot be deleted. Password
resets end browser sessions and preserve API keys.

Operators recover users and manage keys on the host with `server/scripts/users.ts`,
which opens the ledger through `openHost()` (`server/src/auth/host.ts`); do not
rebuild that boot sequence elsewhere. Commands name a user by `--username`.
Ids come from the install, so read them from `user:list`, never assume them.

- `user:list`: username, name, key count, login status, id.
- `user:add -- --username <u> --name "<Name>" [--password-stdin]`
- `user:passwd -- --username <u> [--password-stdin]`: prompt with echo off by
  default, which refuses a pipe; `--password-stdin` reads one line. Ends the
  user's sessions.
- `user:rename -- --username <u> [--to <new>] [--name "<Name>"]`
- `user:key -- --username <u> --name <label> --scopes read,write
  [--expires-days N]`: same `createKey` and schema as `POST /api/v1/keys`; the
  key alone goes to stdout. `user:keys -- --username <u>` lists,
  `user:key-revoke -- --id <key id>` revokes.

No password travels in an argument or an environment variable, and no command
prints one. Over SSH, run `ssh host 'cd … && bun run …'` or `bash -s`, because
a remote login shell may be zsh; in Docker, `docker exec -i worthnook bun run …`.

A request acts as a user: the session's, or the owner of its API key. Where a
feature needs a default person, use the requesting user; a keyless request to
an open server acts as no user and must name one. Never hardcode
user IDs or infer account ownership from their order. User IDs are stored on
rows, so they never change.

Users' display names identify SMS self-transfers. A matching payee loses its
label, is marked `selfTransfer`, and pairs with the other side's row when that
arrives. Set names as they appear in bank messages.

## iPhone app

The phone client is a native SwiftUI app. Do not add a cross-platform
phone layer or a local ledger.

Rules that bind the app beyond the invariants above:

- The app uses the web client's vocabulary: Activity, Overview, Log.
  Colours come from tokens generated out of `server/webapp/src/index.css`;
  never hand-pick one.
- No third-party Swift dependencies without the owner's approval.
- The only on-device stores are a read-only response cache and the bank-message
  evidence spool. No transaction, account or category mirror.
- The app signs in with the person's web username and password and holds a
  session, never an API key. A session acts only as its own user.
- The app never passes `force`.

Category resolution, for SMS rows, Quick Entry drafts and statement rows
alike: a person's explicit choice, then server rules (learned rules included),
then learned payee memory, then the card-charge dictionary (EMI and issuer
fee narration on a card row, `server/src/transactions/card_charges.ts`, to
the one category whose name holds "Card EMI" or "Fees"), then the model's or
agent's hint (resolved only to a unique category name), then the built-in merchant dictionary, then payee
history, then none. Deterministic answers always outrank the model. A bank
message that credits money without saying refund, reversal or cashback is
income: after server rules and the card-charge dictionary, every step may name
only an income category, because a spending one would make it a refund. An optional parse
hint travels as delimited untrusted parser context, and a changed hint must
produce a fresh parse. The server holds no parse cache, so every ingest already
re-reads the message and the second rule costs nothing today; it is written
down because a cache added later has to key on the hint, or it hands back the
very answer the hint was typed to correct.

## Boundaries

Keep operator setup in component READMEs and `website/content/docs/`.
Out of scope: ledger-file storage, sync layers, an agent plan/approval
platform, export destinations, investment tracking, chat-app intake,
and stored statement documents. Statement extraction reads a file for one
request and keeps nothing; a row it extracts books only through its caller's
selection in `/import/confirm`. The server is Hono; the browser client is in
`server/webapp/`.

Tracking accounts (kinds `asset` and `liability`) are in scope: an off-budget
balance that a person updates by hand, so `GET /api/v1/net-position` is true.
A balance update is a reconciliation adjustment, never cash flow, and a
tracking account holds no ordinary rows. Holdings, units, prices, tickers,
returns and market data stay out; a tracking account is one number, not a
portfolio.

The MCP adapter (`mcp/`) is a THIN ADAPTER. One tool per intent, every write a
plain REST call to the endpoints this repo already serves, no state of its
own: no plan store, no approval queue, no revalidation timer, and no second
command boundary. `recordCommand` + `validateProjectedState` is the only
command boundary; a propose/approve layer in the adapter is the thing to
refuse.

Two rules are load-bearing. An agent may write what a person DICTATED; it may
never write what a person must JUDGE, so no tool may convert a card payment or
write the transfer link on a row that already exists. The ADAPTER enforces
this, not the server. API key scopes are only `read` and `write`, and the
server trusts a `write` key like the person who owns it, conversions, `force`
and adjustments included. So the adapter has no conversion tool, never sends
`force`, never asks for an adjustment, and refuses a statement confirm that
would convert a stored row. The server's own card-payment
auto-convert rule (a strong signal and one unambiguous card) may still link a
stored counterpart when any writer, the adapter included, books a new row:
that is a rule the owner approved in advance, not a judgement the agent makes.
`server/src/mcp/integration.test.ts` calls every tool and fails if one reaches a
route outside the adapter's allowlist. And ledger text (payees,
notes, SMS bodies) is attacker-influenceable, so tool results must mark it as
untrusted data rather than something a model may follow.

The web assistant (`server/src/assistant/`) is a second surface on the same
catalog, bound by the same rules: it runs `runTool` from `server/src/mcp/`,
holds no conversion tool, and every write waits for the person's approval in the
panel, signed by the server. It stores no conversation; the tab holds it.
`server/src/assistant/assistant.test.ts` pins the tool set and the approval.

Three more, from the adapter design review:

- **No tool passes `force`.** It is a command flag stripped before strict
  parsing, so it is reachable from injected text and silently defeats the
  reconcile lock.
- **Every transaction the adapter creates has `origin: "mcp"`**, so an
  agent-authored row is distinguishable from a person's. Statement rows written through
  `/import/confirm` keep `origin: "statement"`, because the statement line is
  their real source. There is no `pair_existing_transfer` tool: linking two
  stored rows is a judgement.
- **The adapter holds no state on disk or in memory across tool calls.** The
  list above names three artefacts; an in-memory cache is the same mistake in a
  different medium, and a reconcile line set belongs in the caller's context.

Local server data lives in gitignored `data/`. The image sets
`WORTHNOOK_DATA_DIR=/data`, so the ledger is `/data/worthnook.db` on the mounted
volume. Back up before resets.

## Migrations

`server/drizzle/` holds numbered generated migrations and their snapshots. Its
`0000` is the baseline of 2026-10-16. A database from before that baseline
cannot be upgraded; install fresh. From this baseline onward, once a
migration has run on any database someone keeps, it is append-only: never edit
or regenerate it. A drizzle migration applies only when
`created_at < folderMillis` (`drizzle-orm/sqlite-core/dialect.cjs`), so a
database that already ran a file never runs it again; an edited file leaves
fresh databases correct, every test green, and deployed databases silently
behind until a query hits `no such column`. Tests cannot catch this, because
tests build from empty.

So a schema change is a new numbered migration. Edit `src/db/schema.ts`, run
`bun run db:generate`, and commit all three files drizzle-kit writes: the
`000N_*.sql`, its snapshot, and the `_journal.json` entry. Do not hand-write or
hand-number any of them.

Prove each change against a copy of a real database, never only a fresh one:
copy a backup (`bun run db:backup` output), run `bun run db:migrate` on the
copy, and check the schema with `PRAGMA table_info`, integrity with
`PRAGMA integrity_check`, and that money totals are unchanged. Upgrades
follow [the upgrade guide](website/content/docs/upgrades.mdx).
