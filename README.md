<p align="center">
  <img src="brand/worthnook-mark.svg" width="84" alt="Worthnook">
</p>

<h1 align="center">Worthnook</h1>

<p align="center">
  <strong>Give every rupee a job, on your own server.</strong><br>
  Single-user self-hosted zero-based envelope budgeting, subscription and bill tracking, focused LLM Quick Log and Q&A, a web app, and a standalone native iOS 26 app.
</p>

## Quickstart (Docker + Tailscale)

```bash
docker compose up -d --build
```

Open `http://localhost:8787` (or expose port `8787` to your tailnet with `tailscale serve --bg 8787`) and create the single owner login.

For local development:

```bash
just setup
just dev
```

## Core workflows

- **Plan (YNAB-style envelopes).** Assign money from Ready to Assign, set monthly/weekly/by-date targets, move money between categories, and let credit card payment envelopes track covered card spend automatically.
- **Activity and Quick Log.** Log expenses manually or type a one-line note (`swiggy 340 yesterday hdfc`) parsed into a structured draft. Learned payee memory outranks the model whenever you recategorize a payee.
- **Bills and reminders.** Track weekly, monthly, quarterly, and yearly subscriptions and bills, see what is due soon vs. paid this month, mark bills paid in one tap, and receive local iOS reminders before due dates.
- **Ask.** Ask natural-language questions about your spending, budget, and upcoming bills. The assistant runs read-only queries against deterministic SQLite totals and streams grounded answers.
- **Native iOS 26 app and Web app.** Both clients share the same single-user server and visual language. Every write goes directly to one SQLite database.

## Components

| Component | Path | Role |
| --- | --- | --- |
| Server | `server/` | Bun + Hono + Drizzle + SQLite (11 tables). Owns the ledger, envelope math, bills, auth, and AI endpoints. |
| Web client | `server/webapp/` | React SPA served at `/app/`. Overview, Plan, Activity, Bills, Accounts, Settings, Assistant drawer, and Quick Log. |
| iOS 26 app | `ios/` | Standalone SwiftUI app + `WorthnookKit` + Widgets + Share extension. Plan, Activity, Bills, Ask, Quick Log, local reminders, and full on-device CRUD. |
| Landing site | `website/site/` | Zero-dependency static site for `worthnook.app` (self-hosted fonts, strict CSP, no build step). |

## Verification

```bash
just check         # server + webapp typecheck, tests, and design-token export check
just ios-test      # WorthnookKit Swift tests
just ios-build     # Xcode iOS Simulator build for all targets
```

## License

[AGPL-3.0-only](LICENSE).
