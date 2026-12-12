# Server agent guide

Read [the project rules](../AGENTS.md) and [server README](README.md) before editing.

- Mount routes in `src/app.ts` using `operation` in the route file. Keep financial calculations in the domain code.
- Drizzle calls against `bun:sqlite` are synchronous.
- Generate migrations and snapshots with `bun run db:generate`. Never hand-number them.
- Keep raw prompts, transaction text and model answers out of `ai_call` logs.

Run `cd server && bun run typecheck && bun run test` before finishing a server change.
