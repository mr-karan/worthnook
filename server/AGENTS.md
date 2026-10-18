# Server agent guide

[Root rules](../AGENTS.md) own money, users, and financial command invariants.
[README.md](README.md) owns setup and authentication. Read both before editing.

The server is the only writer of the ledger. There is no sync, no CRDT, no
offline write path and no second copy of a domain rule. A client that cannot
reach this process fails its write and saves nothing.

## Implementation boundaries

`src/app.ts` mounts Hono routes and generates the OpenAPI path inventory, which
is the endpoint list. Register new routers there. Validate external input in the
route, then call the existing domain command in `src/transactions/`,
`src/repos/` or `src/statements/`. A route does not open its own write path.

`bun:sqlite` and its Drizzle driver are synchronous. Do not add `await` to
`db.select().get()` calls. `drizzle/` holds numbered generated migrations and
their snapshots. Every migration that has run on a kept database is append-only.
Generate a new migration for schema changes and verify it against a copy of an
existing database. The Migrations section of the [root rules](../AGENTS.md) owns
that procedure. Never hand-write or hand-number a migration.

Every financial write goes through `recordCommand` in `src/repos/command.ts`,
which opens one SQLite transaction and runs `validateProjectedState`
(`src/db/integrity.ts`) before committing. A nested call joins the outer
transaction, so a command commits or rolls back whole.

## Model calls

`src/llm/client.ts` is the model path for drafts and extraction.
`src/ai/transcribe.ts` sends voice notes to the speech-to-text provider, and
the assistant panel streams through the AI SDK in `src/routes/assistant.ts`.
Every provider call goes through `src/llm/observed.ts` or writes the same
`ai_call` log line, which never holds a prompt, a body or a transcript. Every
caller validates the model's output before it leaves the module. The
extraction pipelines are `src/ai/sms_parser.ts`, `src/ai/quick_entry_parser.ts`
and `src/statements/extract/` (statement rows, grounded against the file's own
text). `src/ai/name_matching.ts` grounds free-text hints against real
category ids rather than trusting a returned name.

`POST /api/v1/ai/quick-entry/parse`, `POST /api/v1/ai/transcribe` and
`POST /api/v1/import/statements` return drafts and never write.
`/import/confirm` books only the statement rows its caller selects.
`POST /api/v1/sms/ingest` stores the message as a capture, parses it, and books
it through `createTransaction` when it names one account and its amount and
direction agree with the text. A row with the same `originRef`, or the same
payee and amount within two days, is linked and cleared instead. Anything else
stays `unreadable` for `POST /api/v1/captures/{id}/confirm`. Parser output, a
message body or a hint never picks a category over the resolution order. Keep
prompt edits scoped: every connected device shares them.

## Aggregates

`periodFlows()` in `src/repos/overview.ts` is the one definition of a window's
spending, refunds and income; `/api/v1/overview` and `/api/v1/reports/*` both
read it. Do not add a second. `src/transactions/predicates.ts` holds the
transfer and reconciliation guards. There are no duplicate, split or group
guards: a transaction is one row, and a row booked twice is deleted.

## Tests

Use [contributing](../CONTRIBUTING.md) for checks. Add a route behaviour test
when changing HTTP validation or authorization, and run the financial guards the
root guide lists: `card_payment_exclusion.test.ts`, `booking_metadata.test.ts`,
`src/routes/sms.test.ts`, `src/db/integrity.test.ts`, and
`src/routes/reports.test.ts` for cross-endpoint agreement.
