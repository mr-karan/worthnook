<p align="center"><img src="brand/worthnook-mark.svg" width="64" alt=""></p>

# Worthnook

Worthnook is a self-hosted budgeting app for deciding what you can afford **before you spend**. Plan your paycheck, try a purchase and see what it changes for your bills and savings. The web app, native iPhone app, HTTP API and built-in MCP server share one SQLite ledger.

[Try the demo](https://demo.worthnook.app/app/login) · [User guide](https://worthnook.app/docs/) · [Self-host](#run-it-yourself) · [MCP](server/MCP.md) · [HTTP API](server/README.md) · [Contribute](CONTRIBUTING.md)

## Would you book the table?

<img align="right" src="website/site/assets/compare.png" width="230" alt="Worthnook comparing three ways to pay for a birthday dinner">

You’ve set aside ₹5,832 for eating out. A birthday dinner will cost ₹9,000. Where would the other ₹3,168 come from?

1. **Use unassigned cash.** Your ₹60,000 vacation fund stays intact.
2. **Take it from Vacation.** You’d have ₹56,832 left. At ₹7,000 a month, replacing the difference takes about 15 days.
3. **Choose the ₹5,000 menu.** You’d have ₹832 for another meal.

Try a price in **Plan → What if?** or ask a [read-only agent](server/MCP.md#compare-plans) to compare up to three options. Applying a plan sets money aside. Log the purchase when you pay.

## Your first month

1. **Start with money you have.** Add your balances, bills and goals. On payday, review the suggested amounts and adjust them. When Ready to Assign reaches zero, you can still spend what’s available in each category.
2. **Check the dates.** Friday’s rent can overdraw an account even if Monday’s paycheck covers it. Use [Cash flow](https://worthnook.app/docs/#cash-flow) to check each account over 30 or 90 days, with or without expected income.
3. **Adapt as you go.** Overview points out the next bill or shortfall. When a category runs short, Worthnook looks for unassigned money before suggesting a move from another category.
4. **Check your numbers.** Log purchases manually, then [reconcile](https://worthnook.app/docs/#reconcile) cleared entries against your statement. There’s no automatic bank feed. Both apps need a server connection to save.

<br clear="right">

![The Plan screen with What if, Plan payday, upcoming bills and available balances](website/site/assets/plan.png)

## Run it yourself

You need Docker with Compose and a checkout of this repository. Before the first start, choose your currency and time zone in [docker-compose.yml](docker-compose.yml). The defaults are INR and Asia/Kolkata. Currency locks when the ledger is created.

```sh
docker compose up -d --build
```

Open [localhost:8787](http://localhost:8787) on the host and create the owner login. The first person to finish setup owns the instance. Compose binds to loopback. Keep it private and use HTTPS to reach it from your phone.

One container serves the app and API. The `worthnook-data` volume holds your ledger and automatic backups. [Keep an off-host copy](server/README.md#backups) before upgrading. The current schema is for fresh installations. Keep older release databases separate.

Build the [iOS 26 app in Xcode](ios/RELEASE.md). Search Spotlight for a category, keep its balance on the Lock Screen while shopping, then share a receipt screenshot or dictate the expense for review.

## Agents and scripts

Ask “Can I cover a rent increase of ₹2,000 or ₹3,000 a month for six months without touching my travel savings?” A [read-only MCP connection](server/MCP.md) can return a private review link. An owner connection can make changes directly. The [HTTP API](server/README.md) exposes the same budget to scripts.

Budgeting and MCP work with built-in AI off. With a model configured, Quick Log drafts an expense and Ask answers read-only questions. Relevant financial details go to the configured provider.

## Development and license

Run `just setup`, then `just dev` for a throwaway ledger. See [development and tests](CONTRIBUTING.md), [security reporting](SECURITY.md) and [release notes](CHANGELOG.md).

[AGPL-3.0-only](LICENSE). Bundled fonts retain their own licenses for [Bricolage Grotesque](server/webapp/src/assets/fonts/bricolage-grotesque-OFL.txt), [Figtree](server/webapp/src/assets/fonts/figtree-OFL.txt), [Geist](website/site/assets/fonts/geist-OFL.txt) and [Geist Mono](website/site/assets/fonts/geist-mono-OFL.txt).
