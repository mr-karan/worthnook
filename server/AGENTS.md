# Server agent guide

Read [root AGENTS.md](../AGENTS.md) and [README.md](README.md) before editing.

## Implementation boundaries

- `src/app.ts` mounts all Hono routers and error handlers. Validate external inputs strictly with Zod in the route, then call domain functions in `src/transactions/`, `src/bills/`, `src/repos/`, or `src/reports/`.
- `bun:sqlite` and its Drizzle driver are synchronous. Do not add `await` to synchronous Drizzle queries.
- `drizzle/` holds generated SQLite migrations and snapshots. Generate migrations via `bun run db:generate`; never hand-number them.
- Every financial write runs inside `recordCommand` (`src/repos/command.ts`), which validates the full projected state with `validateProjectedState` (`src/db/integrity.ts`) before committing.

## Model calls

- `src/llm/client.ts` wraps OpenAI-compatible chat completions for `src/ai/quick_entry_parser.ts`.
- `src/ai/ask.ts` streams read-only Vercel AI SDK tool calls directly over repo functions and emits SSE JSON events (`tool`, `delta`, `done`, `error`).
- `WORTHNOOK_PARSE_MODEL` and `WORTHNOOK_ASK_MODEL` optionally override `WORTHNOOK_MODEL_ID` per feature.
- Never log raw prompts, transaction text, or model answers in `ai_call` logs.
- Payee memory (`src/transactions/payee_memory.ts`) and the static dictionary always outrank model category hints.

## Verification

Run `cd server && bun run typecheck && bun run test` before finishing any server change.
