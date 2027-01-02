# Build an app

An app is a program that uses your Worthnook server with its own token. You choose what it may read and change. It runs outside Worthnook, on a computer you trust.

1. In **Settings**, open **Apps** and choose **Add app**.
2. Name it and choose its access. Leave everything it does not need on **No access**.
3. Choose **Create token** and copy it into the app. The token is shown once.

## Keep the token safe

The token is a password for the areas you chose. Whoever has it can use them, from anywhere that reaches your server.

- Run the app where you would keep a password. Use HTTPS if the server is on another computer.
- Give it to the app through its environment or a prompt. Keep it out of code, links and Git.
- A web page can be an app too. The token is then in the browser, where every script on that page can read it. Ask for the token when the page opens and don't save it. Never put it in the page's own code, because everyone who opens the page gets that.

If a token may have leaked, choose **Pause** or **Remove** in **Settings**.

## What each area shows

| Area | An app that may read it sees |
| --- | --- |
| Transactions | Each one with its date, amount, payee, notes, tags and place, and which account, category and bill it belongs to |
| Accounts | Names, balances, last four digits, and the statement and due days of cards |
| Plan | Categories, targets and the money in each. Also all your bank and cash money added up, what you spend in each category, the names of your cards, and what bills and cards you are paying off still need |
| Bills | Each one with its name, payee, amount, dates, notes, account and category |
| Payees | Their names and how often you use them |
| Reports | Income, investing, and spending by day, category, payee and place, with their names. A total can be a single purchase. Also your saved reports |

**Read and change** includes reading. Payees and reports are read-only. A change in one area moves figures in others: a new transaction also changes balances, your plan and reports.

Every app can read the currency, the timezone and the budget month, and can tell that something changed. No app can reach sign-in, people, tokens, backups, the assistant or the server's settings.

## Start from an example

Each is a small folder. Copy one and change it.

| Example | What it does | Access |
| --- | --- | --- |
| [Left to spend](https://github.com/worthnook/worthnook/blob/main/examples/left-to-spend/README.md) | A web page for a screen at home. Shows what each category has left, and changes when somebody logs a purchase | Plan: read |
| [Round-up](https://github.com/worthnook/worthnook/blob/main/examples/round-up/README.md) | Rounds up each new purchase and moves the difference to a savings category | Transactions: read. Plan: read and change |
| [Weekly note](https://github.com/worthnook/worthnook/blob/main/examples/weekly-note/README.md) | Sends what you spent in the last seven days to your phone | Reports: read |
| [Bill calendar](https://github.com/worthnook/worthnook/blob/main/examples/bill-calendar/README.md) | Puts your bills in a calendar file | Bills: read |

[![Left to spend, with what is left for groceries, eating out, transport and fuel](https://worthnook.app/media/apps.webp)](https://github.com/worthnook/worthnook/blob/main/examples/left-to-spend/README.md)

The first three are one file each with nothing to install. Bill calendar uses TypeScript and makes its types from your server, so your editor knows every request:

```sh
bunx openapi-typescript https://budget.example.com/api/v1/openapi.json -o worthnook.d.ts
```

In that file `x-app-access` says which areas a request needs. A request without it is closed to apps.

## Know the basics

- Send the token as `Authorization: Bearer`, to addresses under `/api/v1`.
- `GET /app` returns the app's own name, access and expiry.
- Amounts are whole minor units, such as paise or cents. Money out is negative. `GET /settings` gives the currency and its number of decimals.
- Dates are `YYYY-MM-DD`.
- A refusal has an `error` to show people and a `code` for the program. With the code `app_access`, `needs` lists the access that is missing.
- `GET /events` stays open and sends `ledger` after each saved change. It doesn't say what changed, so read again what you show.

The [HTTP API guide](https://github.com/worthnook/worthnook/blob/main/server/README.md) has common requests and how to retry a write safely.

## See and undo what an app did

In **Settings**, open **Apps** and choose **What it changed**. You can undo one change, or choose **Pause and undo everything**. What others changed since stays, and the page says why.

Do this before you remove an app. Afterwards its changes can only be undone one by one, by an [agent](agents.md) with full access.
