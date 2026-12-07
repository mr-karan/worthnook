# Changelog

## [Unreleased]

### Added

- Upload a statement. The web app (`/app/import`) and the iPhone app read one
  PDF, CSV or XLSX file for one account with the configured model. The server
  checks every row against the file's text, refuses a row it cannot find
  there, and keeps nothing. A person selects the rows to book.
- Voice notes in iPhone **Log**. The server sends the recording to a
  speech-to-text provider (`WORTHNOOK_TRANSCRIBE_API_KEY`) and keeps neither
  the audio nor the text.
- The web assistant panel (Cmd+J or Ctrl+J). It answers from the ledger and
  asks for approval before each write. The server stores no conversation.
- Category targets, **Auto-Assign** and envelope overspending rules in **Plan**,
  and **Where you stand** on **Overview**.
- Tracking accounts for assets and debts, updated by hand, and
  `GET /api/v1/net-position`.
- The price a merchant showed abroad (`originalAmountCents` and
  `originalCurrency`) as an annotation on an entry.
- The iPhone app opens on **Home**, with **Plan** and **Activity** tabs. **Log**
  stays above the tabs, and **Review** opens as a sheet. The receipt scanner
  reads a paper receipt with the camera.

### Changed

- **Log expense** in the web app opens on one line of text when AI is on.
- One `docker-compose.yml` runs the published image. The image no longer
  serves documentation.
- Worthnook is licensed under AGPL-3.0-only as a whole: server, web client,
  iPhone app, CLI, MCP adapter and website.

- **Breaking:** the database schema starts again from one baseline
  migration. A database from an earlier release cannot be upgraded; install
  fresh. The `WORTHNOOK_PROFILES` import, users without a username and
  `db:check-sms-refs` are gone. There is no payee
  record: a payee is the name an entry uses, and `payeeId` is gone from the
  API. Tags have no archive and categories no parent. The account owner field
  is `ownerUserId`. Every user has a username.
- Create the first admin directly in the browser on a fresh install. No private
  setup link, claim file, or terminal command is needed. Registration closes
  as soon as any user exists.
- Open a household instance directly into setup, login, or Overview. The web
  app no longer shows a marketing homepage or documentation footer. Login
  explains household accounts and keeps host recovery commands in the guide.

### Removed

- **Breaking:** `WORTHNOOK_HTTP_API_KEY`, the deprecated owner key. The server
  no longer reads it, so a client that sends it gets 401. Give each client its
  own API key under **Settings > API keys** or with `bun run user:key`. A
  leftover variable in an env file is ignored. `just dev` now makes a
  read-write key for the `dev` user in `data/dev/api-key`.

## [0.2.0] - 2026-10-12

### Added

- First-run setup in the browser. While no user exists, the server writes a
  private setup link to `setup/claim.html` in its data directory. The person
  who opens it creates the first admin, then logs in normally.
- **Settings > People**. An admin adds people as admins or members, renames
  them and resets their passwords. A reset ends that person's browser sessions
  and keeps their API keys. Both roles have the same ledger and Review rights.
- Built-in remote MCP at `/mcp`, authenticated with a user-owned API key or
  an OAuth sign-in. An assistant that supports MCP OAuth registers itself,
  sends the person to log in and approve read, write and staying connected,
  and gets a token for `/mcp` only. **Settings > Connected assistants** lists
  and disconnects them. A new password disconnects every assistant; API keys
  stay. OAuth is on whenever browser login is on (`WORTHNOOK_PUBLIC_URL`).
- Agent setup instructions at `/agent-setup/prompt.md`, bundled self-hosting
  guides, and CLI deployment commands.
- `GET /api/v1/month` returns the dates of a household month and the keys of
  the months before and after it. `startDay` previews another start day
  without saving it.

### Changed

- One household month replaces the salary-cycle and calendar-month choice.
  Overview, Insights, Activity, Accounts, Review, Plan, carryover, monthly
  reports and the CLI use the same dates, and screens show the full range. A
  month runs from the 1st by default. **Settings > Advanced > Month starts
  on** sets another day from 1 to 28 for the whole household. The month ends
  on the day before the next start and takes the name of the month in which it
  starts. Changing the day keeps planned amounts under their month names and
  edits no transaction. Credit card billing cycles and schedule dates keep
  their own dates. `period=cycle` and `period=month` on `/api/v1/overview`
  both select the household month.
- A `YYYY-MM` month in the API is a household month. Responses that name a
  month also give its inclusive `startDate` and `endDate`: `/reports/history`
  rows, `/reviews/queue`, `/reviews/duplicates`, `/reviews/monthly` and
  `/import/coverage` months. Register totals add `monthNets`, and every
  `groupNets` bucket has its dates. The Overview `period` adds `month`.
- An install that never saved a salary day now starts its month on the 1st.
  Earlier releases used the 26th for it. To keep those dates, set
  **Month starts on** to 26. A saved day stays saved.
- Native iPhone design uses glass controls, readable solid content, larger
  financial figures, a next-decision Review preview, compact Activity totals,
  and a bottom Save area in Log. Review stays the default tab. Ledger rules
  and human verdicts stay on the server.
- iPhone Focus is a card deck with a count of cards left. Swipe left skips a
  card and writes nothing. Swipe right confirms a complete bank-message draft
  or takes the suggested category of an uncategorised row. A swiped category
  does not teach a payee rule. Every other decision stays a tap. Undo sits in
  the navigation bar until the next decision and puts the card back on top; a
  confirm that became a card payment has no Undo.
- iPhone Share says when reading is off on the server without showing it as
  an error.

### Upgrade notes

- The stdio MCP adapter accepts only a server of its own version. Update the
  adapter with the server.
- An install that never stored a salary day starts its month on the 1st. See
  the [upgrade guide](website/docs/docs/upgrades.md).

## [0.1.0] - 2026-10-07

First public release of Worthnook, a self-hosted household expense tracker.

### Server

- Hono API and SQLite ledger with household logins, user-owned API keys,
  strict request validation and a published OpenAPI contract.
- Server-calculated spending, income, refunds, account balances and budgets.
  Financial commands validate the whole ledger change before committing.
- Bank SMS capture stores eligible evidence for a person's review. Optional
  AI prepares drafts. OTP messages are discarded and captures never auto-book.
- Structured statement reconciliation previews matches and writes selected
  missing rows. An external assistant reads the document. The server has no
  document parser.
- Source identity conflicts return a recoverable 409 naming the existing row.
  Repeated statement line IDs fail before any write.
- Category rules and learned payee choices take priority over model hints.
  AI category and rule proposals require a person's decision.
- Salary-cycle Overview, review queue, reports and scheduled verified backups.
  Health identifies the version, build revision and database status.

### Web client

- Overview, Activity, Review, Plan, accounts, categories, rules and settings.
- Manual Log and optional sentence parsing. Late parser responses cannot
  overwrite a changed or reopened draft. Ordinary edits retain its category
  hint, while changing the payee clears stale hints.
- Reconciliation consent applies to the displayed balance comparison.
- Card-payment choices show the date, payee, account, amount and Activity link.
  Ordinary refusals retain the server's error message.
- A capture conflict links to the exact existing transaction. Failed account
  loads offer a retry, and Plan uses the server's complete entry count.
- Transfer labels identify the counterpart account. Transaction details use a
  centred dialog with persistent Save and Delete controls.
- Fake-data demo with a pre-filled login and a persistent demo banner.

### iPhone app

- Native SwiftUI app for bank SMS capture, Review, Activity, Overview and Log.
- Read-only cached views work during network loss. Only unsubmitted bank SMS
  evidence may wait on the phone. Financial writes require the server.
- Install with Xcode. No TestFlight or App Store distribution yet.

### CLI and MCP

- CLI reads and direct entries use the same REST API and server figures.
- Stateless stdio MCP tools support context, ledger reads, dictated writes,
  budgets and structured statement reconciliation.
- MCP-created transactions remain unreviewed. Tools cannot make human review
  decisions, force locked writes or create reconciliation adjustments.
- Tool results mark ledger text as untrusted. Oversized reads fail as a whole.
  Write replies distinguish committed, refused and unknown outcomes and provide
  recovery information.
- Statement prompts, coverage and account reconciliation support an assistant
  workflow without a second ledger or an adapter approval queue.

### Documentation and deployment

- Shorter landing page and task-based guides for installation, first entry,
  SMS capture, statements, MCP, backups and upgrades.
- Theme-aware screenshots work in public and bundled documentation. Keyboard
  controls and documentation navigation have build checks.
- Contributor CI checks all TypeScript packages, docs, assets and the web build.
- Manual image publishing verifies the full source revision and linux/amd64
  platform. Deployment instructions require an exact-image backup rehearsal.
- Compose now publishes port 8787 on loopback only. Existing LAN phones and
  remote proxies need a private-interface override before upgrading. See the
  [upgrade guide](website/docs/docs/upgrades.md).
- Removed unused screenshot crops, iPhone image assets and the obsolete Node
  version file.
