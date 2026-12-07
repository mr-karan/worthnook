# Worthnook web app

The React and Vite client talks to the Worthnook API. Production serves its build
at `/app/`; it needs a server for every write and every total. One owner logs in;
there are no other users.

Five pages share one shell: Overview, Plan, Activity, Bills and Accounts, plus
Settings. `GET /api/v1/bootstrap` paints the shell and seeds the current month's
plan and bills. Every ledger query key starts with `ledger`, so one invalidation
after a write refreshes them all. Totals, Ready to Assign, bill coverage and
account spending are server figures; the client never adds amounts across
accounts or decides what a row is. Writes never queue offline.

Activity edits a row inline or in its detail dialog. Picking a category saves
it at once, and the server remembers it for the payee. Bills books a payment
with Mark paid; a retry key makes a resent click return the same payment.

When the server enables AI, Log expense opens on one line of text. The server
returns a draft with editable fields and names where the payee and category came
from (Payee memory, Dictionary or Model). The assistant panel (Cmd+J or Ctrl+J)
streams read-only answers from `POST /api/v1/ai/ask` and shows each lookup it
made. With AI off, Log expense opens on the form and the assistant says it is
off.

## Develop

Use Bun 1.4.3. Run the [server](../README.md) alongside this command from
`server/webapp/`:

```bash
bun install --frozen-lockfile
bun run dev
```

Open `http://localhost:5173/app/`. Vite proxies `/api` to port 8787.
`bun run build` produces `dist/`; the server Dockerfile builds and copies it
into the production image. [Contributing](../../CONTRIBUTING.md) lists checks.

The browser logs in with the owner's username and password (see
[server authentication](../README.md#authentication)). The session is an
HttpOnly cookie that script cannot read, so the web app holds no API key.
`just dev-seed` sets the dev login `dev` with `worthnook-dev`.

## UI changes

The UI is shadcn (style `base-rhea`, base `base`) on Tailwind v4. Add a
component with `npx shadcn@latest add <name>` and read
`npx shadcn@latest docs <name>` before using one for the first time; reach for
an existing component in `src/components/ui/` before writing markup.
Render model and ledger text as text, never through `dangerouslySetInnerHTML`.
