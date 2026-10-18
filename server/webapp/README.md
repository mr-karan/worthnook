# Worthnook web app

The React and Vite client talks to the Worthnook API. Production serves its build
at `/app/`; it needs a server for financial writes and totals. Activity register
totals and account monthly spending come from the server, including its refund,
transfer and reconciliation adjustment rules.

The register keeps every matching cursor page and mounts one row layout for
its measured width. Encrypted read-only browser snapshots cover selected
offline views and evict least-recently-used entries after 24 records. Writes
never queue offline.

When the server enables AI, Activity can request up to 50 category
suggestions for server-identified uncategorised entries. Suggestions show their source and, for model suggestions, a confidence label
and a hover explanation. They never categorise a row until a person applies
one, or explicitly chooses to apply all high-confidence suggestions.
Rules can request
suggested rules with server evidence; Accept creates a rule, while Dismiss
hides it for this browser session only. Log expense opens on one line of
text; the server returns a draft with editable fields, and a low-confidence
draft shows a Low confidence badge. Parser categories remain hints: server
rules and payee history outrank them on save, while a person's explicit
category choice wins. The assistant panel (Cmd+J or Ctrl+J) reads the ledger
and asks for approval before each write. Upload a statement (`/app/import`)
reads one PDF, CSV or XLSX file and books the rows the server checked against
the file; rows it could not check wait under Add these. Bank messages the
server could not read show as one line above Activity; Add it opens a form
filled from the message. When the server
reports AI disabled, the suggestion controls are hidden, Log expense opens on
the form, and the assistant says that AI is off. Upload shows the server's
refusal.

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

The browser logs in with a username and password (see
[server authentication](../README.md#authentication)). The session is an
HttpOnly cookie that script cannot read, so the web app holds no API key. The
dev server's placeholder logins are `dev` and `dev2` with `devpassword`, set
by `just dev-seed`.

## UI changes

The UI is shadcn (style `base-rhea`, base `base`) on Tailwind v4. Add a
component with `npx shadcn@latest add <name>` and read
`npx shadcn@latest docs <name>` before using one for the first time; reach for
an existing component in `src/components/ui/` before writing markup.
Render model and ledger text as text, never through `dangerouslySetInnerHTML`.
