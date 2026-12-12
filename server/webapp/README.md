# Worthnook web app

Use Plan to check what you can spend, Activity to review purchases and Bills
to see what still needs paying. The app runs at `/app/` on the [Worthnook
server](../README.md). One owner signs in with a browser session. Every write
needs a server response. Nothing queues offline.

## Run locally

From the repository root, run `just setup` and `just dev`. The development
server seeds a local ledger on first launch. Open `http://localhost:5173/app/`
and sign in with the credentials printed by `just dev`.

If the server is already running, use Bun from this directory.

```sh
bun install --frozen-lockfile
bun run dev
```

Vite proxies `/api` to `http://localhost:8787`. Set `WORTHNOOK_API_URL` to use a
different development server. The production image serves the contents of `dist/`.

## Everyday use

- **Plan** → **Add** creates a group or a category. Search by either name,
  select an assigned amount to edit it, or select an available amount to
  move money. Auto-Assign acts on the whole month, including filtered rows.
- **Bills** shows one payment action per bill, on its oldest unpaid date.
  When an existing expense might pay the bill, choose **Mark paid** to link
  it or record a new payment. A link keeps the amount already in Activity.
- **Log expense** opens a form. With AI enabled, a short description such
  as `coffee 150 yesterday` becomes a draft to review before saving. The
  optional Assistant answers questions without writing to the ledger.

Press **N** to log an expense or **?** to see shortcuts. Use the keyboard
button beside your name to change the shortcuts. When AI is enabled,
**⌘J** or **Ctrl+J** opens the Assistant.

## Development checks

```sh
bun run typecheck
bun run test
bun run build
```

The [design guide](design.md) covers responsive layouts and money displays.
For the complete project checks, see [Contributing](../../CONTRIBUTING.md).
