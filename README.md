<p align="center"><img src="brand/worthnook-mark.svg" width="64" alt=""></p>

# Worthnook

Worthnook is a self-hosted envelope budgeting app. Set aside rent and bills, log a purchase, and see what’s left in each category. Use the web app, native iPhone app, HTTP API or an MCP client against the same SQLite ledger.

[Try the demo with sample data](https://demo.worthnook.app/app/login) · [Run it yourself](#run-it-yourself) · [HTTP API](server/README.md) · [MCP](server/MCP.md) · [Contribute](CONTRIBUTING.md)

![Worthnook Plan showing assigned money, activity and available balances by category](website/site/assets/plan.png)

## Run it yourself

You need Docker with Compose and a checkout of this repository. Before the first start, choose your currency and time zone in [docker-compose.yml](docker-compose.yml). The defaults are INR and Asia/Kolkata. Currency locks when the ledger is created.

```sh
docker compose up -d --build
```

Open [localhost:8787](http://localhost:8787) on the host and create the owner login. The first person to finish setup owns the instance. Compose binds to loopback. Keep it private and use HTTPS to reach it from your phone.

One container serves the app and API. The `worthnook-data` volume holds your ledger and automatic backups. [Keep an off-host copy](server/README.md#backups) before upgrading. The current schema is for fresh installations. Keep older release databases separate.

## Your first month

<img align="right" src="website/site/assets/log.png" width="220" alt="An editable ₹340 expense on iPhone">

1. **Accounts.** Add your real balances. Record a card payment as a transfer so it doesn’t count as spending twice.
2. **Plan.** Assign money you already have. If you put ₹2,160 in Eating out and spend ₹340, you have ₹1,820 left there. You can still spend it when Ready to Assign reaches zero.
3. **Activity.** Log expenses and refunds. Search or correct them here. There’s no bank feed, and both apps need the server to save.
4. **Bills.** Covered means you have the money. Paid means a payment was recorded. One clear match on account, merchant and exact amount counts automatically. For a different amount or a tie, choose the existing charge under **Mark paid**. Settle missed dates oldest first.

Build the [iOS 26 app in Xcode](ios/RELEASE.md). A receipt photo, dictation or a nearby merchant can fill in an editable draft. Receipt recognition and supported dictation run on device. Nearby uses Apple Maps on request.

<br clear="right">

## Automation

Ask a trusted agent “Which bills are short before payday?” Give your agent a read-only token to check balances and upcoming bills. With an owner token it can also move money between categories or log a purchase. [Connect an MCP client](server/MCP.md).

[Use the HTTP API](server/README.md) to read your plan or log a purchase from a script.

Budgeting and MCP work with AI off. With a model configured, Quick Log drafts an expense and Ask answers read-only questions. Relevant financial details go to the configured provider.

## Development and license

Run `just setup`, then `just dev` for a throwaway ledger. See [development and tests](CONTRIBUTING.md), [security reporting](SECURITY.md) and [release notes](CHANGELOG.md).

[AGPL-3.0-only](LICENSE). Bundled fonts retain their own licenses for [Bricolage Grotesque](server/webapp/src/assets/fonts/bricolage-grotesque-OFL.txt), [Figtree](server/webapp/src/assets/fonts/figtree-OFL.txt), [Geist](website/site/assets/fonts/geist-OFL.txt) and [Geist Mono](website/site/assets/fonts/geist-mono-OFL.txt).
