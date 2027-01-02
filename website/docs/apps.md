# Build an app

An app is a script or web page that talks to your Worthnook server with its own scoped token. It runs outside Worthnook on a computer you trust.

1. Open **Settings > Apps** and choose **Add app**.
2. Name it and pick the areas it needs. Leave everything else on **No access**.
3. Choose **Create token** and copy it into the app. The token is shown once.

## Keep the token safe

A token acts as a password for the areas you granted, from anywhere that can reach your server.

- Run the app on a machine you trust, and use HTTPS over any network.
- Pass the token through an environment variable or prompt. Never put it in code, links, chat or Git.
- In a browser app, every script on the page can read the token. Ask for it when the page opens, do not store it, and never embed it in the page source.

If a token may have leaked, choose **Pause** or **Remove** in **Settings > Apps**.

## Start from an example

Each example is a small folder you can copy and adapt.

| Example | What it does | Access |
| --- | --- | --- |
| [Left to spend](https://github.com/worthnook/worthnook/blob/main/examples/left-to-spend/README.md) | Web page for a screen at home showing what each category has left, updated live | Plan: read |
| [Round-up](https://github.com/worthnook/worthnook/blob/main/examples/round-up/README.md) | Rounds up each new purchase and moves the difference to savings | Transactions: read. Plan: read and change |
| [Weekly note](https://github.com/worthnook/worthnook/blob/main/examples/weekly-note/README.md) | Sends your last seven days of spending to your phone | Reports: read |
| [Bill calendar](https://github.com/worthnook/worthnook/blob/main/examples/bill-calendar/README.md) | Exports your bills to a calendar file | Bills: read |

[![Left to spend, with what is left for groceries, eating out, transport and fuel](https://worthnook.app/media/apps.webp)](https://github.com/worthnook/worthnook/blob/main/examples/left-to-spend/README.md)

The first three are single files with nothing to install. Bill calendar uses TypeScript and generates its types from your server's OpenAPI schema:

```sh
bunx openapi-typescript https://budget.example.com/api/v1/openapi.json -o worthnook.d.ts
```

In the OpenAPI file, `x-app-access` lists the areas each route requires; routes without it are closed to apps.

## What each area shows

| Area | An app that may read it sees |
| --- | --- |
| Transactions | Each one with its date, amount, payee, notes, tags and place, and which account, category and bill it belongs to |
| Accounts | Names, balances, last four digits, and the statement and due days of cards |
| Plan | Categories, targets and the money in each. Also all your bank and cash money added up, what you spend in each category, the names of your cards, and what bills and cards you are paying off still need |
| Bills | Each one with its name, payee, amount, dates, notes, account and category |
| Payees | Their names and how often you use them |
| Reports | Income, investing, and spending by day, category, payee and place, with their names. A total can be a single purchase. Also your saved reports |

**Read and change** includes reading. Payees and reports are read-only. Changes in one area affect others (a new transaction updates balances, your plan and reports).

Every app can read currency, timezone and budget month, and receive live change notifications. No app can reach sign-in, people, tokens, backups, the assistant or server settings.

## Know the basics

- Send the token as `Authorization: Bearer` to routes under `/api/v1`.
- `GET /app` returns the app's name, access and expiry.
- Amounts are signed integer minor units (such as paise or cents); money out is negative. `GET /settings` returns currency and decimal digits.
- Dates use `YYYY-MM-DD`.
- Errors include `error` (human-readable) and `code` (machine-readable). With `app_access`, `needs` lists the missing access.
- `GET /events` streams `ledger` events after each committed change without details; refresh your reads when one arrives.

See the [HTTP API guide](https://github.com/worthnook/worthnook/blob/main/server/README.md) for common requests and safe write retries.

## See and undo what an app did

Open **Settings > Apps** and choose **What it changed**. Undo a single change, or choose **Pause and undo everything** (changes edited by others since stay, and the page says why).

Do this before removing an app. Afterwards its changes can only be undone one by one by an [agent](agents.md) with full access.
