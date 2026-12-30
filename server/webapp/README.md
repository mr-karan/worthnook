# Worthnook web app

Start in **Overview** to see what needs attention. In **Plan → What if?**,
try a purchase and check its effect on your savings before you buy.
The [user guide](https://worthnook.app/docs/) starts with your first payday.
The app runs at `/app/` on the [Worthnook
server](../README.md). Sign in with a browser session. Every write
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

## Start a budget

On an empty **Overview**, choose **Add account** to enter your balance.
To set up with an agent, open **Settings → Agents** as the owner and choose
**Add agent**. Read-only access lets an agent review the ledger and suggest
changes. Choose **Full** if you want it to set up the budget. You can set an
expiry before creating the token.

Save the token while it is visible. Choose Claude Code, Codex or the JSON
configuration for another client. Follow the instructions for that client,
then return to **Overview** and copy the setup prompt. Send the prompt to the
connected agent. Keep the token out of chat.

Leave the tab open to see changes as the agent or another household member
saves them. The app catches up when you return to a hidden tab. In
**Settings → Agents** you can pause access, resume it or revoke it permanently.

## Everyday use

- **Plan** → **Add** creates a group or a category. Search by either name,
  select an assigned amount to edit it, or select an available amount to
  move money. Auto-Assign acts on the whole month, including filtered rows.
- **Plan this money** suggests amounts you can change before applying. **What if?**
  lets you pin a price and try another. Only funding changes when you apply.
- **Goals** previews a finish date as you type a monthly contribution.
  Change the actual target in **Plan**.
- **Accounts → Cash flow** shows upcoming payments over 30 or 90 days. Add
  expected income in **Bills** and try skipping a payday in the calendar.
  Log income when it arrives. **Check balance** matches cleared transactions to
  your statement. The weekly reminder remembers the last check date in this browser.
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
