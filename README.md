# <img src="brand/worthnook-mark.svg" width="38" align="middle" alt=""> Worthnook

Worthnook is a self-hosted budgeting PWA for desktop and mobile. Plan your paycheck, check upcoming bills and see **what you can afford before you spend**.

[Try the demo](https://demo.worthnook.app/app/login) · [User guide](https://worthnook.app/docs/) · [Self-host](#run-it-yourself) · [MCP](server/MCP.md) · [HTTP API](server/README.md)

## Would you book the table?

You have ₹5,832 set aside for eating out. A birthday dinner costs ₹9,000. Where would the other **₹3,168** come from?

| Your choice | What changes |
| --- | --- |
| Use unassigned cash | ₹3,168 less to assign. Vacation stays at ₹60,000. |
| Take ₹3,168 from Vacation | Vacation drops to ₹56,832. At ₹7,000 a month, that’s about **15 more days** of saving. |
| Pick the ₹5,000 menu | ₹832 left for eating out. Vacation stays at ₹60,000. |

[Try the three choices](https://worthnook.app/) · [See the comparison on a phone](website/site/assets/compare.png)

In **Plan → What if?**, enter a price and pick a category. Pin it, then try another price. Applying a plan sets money aside. You log the expense when you pay.

![Worthnook’s December plan showing money assigned, spent and available in each category alongside monthly savings targets](website/site/assets/plan.png)

## How the budget works

- **[Plan payday](https://worthnook.app/docs/#payday)** suggests amounts for bills, card payments, goals and everyday spending. When *Ready to Assign* reaches zero, you can still spend what’s *Available* in each category.
- **[Cash flow](https://worthnook.app/docs/#cash-flow)** shows each account over the next 30 or 90 days. Will Friday’s rent clear if payday is Monday? Try skipping a paycheck to see what changes.
- In **[Bills](https://worthnook.app/docs/#bills)**, see what’s left to pay. Mark a bill paid to record the expense or link an existing payment. [Reconcile](https://worthnook.app/docs/#reconcile) cleared entries against your statement.

## Look ahead on the web

- **Overview** shows what’s available for everyday spending until the next deposit or the end of the budget month. Open the calculation to check each account’s lowest projected balance.
- **[Goals](https://worthnook.app/docs/#goals)** lets you try a monthly contribution and see the finish date. Pay for flights from Vacation and the tickets can count toward the trip. Spend from an emergency fund and you’ll see what it takes to refill it.
- **Bills** flags changes in recurring charges and suggests possible monthly bills. Review the purchases before saving a schedule.
- **[Reports](https://worthnook.app/docs/#reports)** opens a monthly review. Follow a category or merchant to its transactions, or compare three future balances over 3, 6 or 12 months.

Everything saves to one SQLite ledger on your server. There’s no automatic bank feed or offline saving. AI is optional.

## Run it yourself

For a fresh installation, you’ll need Git and Docker with Compose.

```sh
git clone https://github.com/mr-karan/worthnook.git
cd worthnook
```

Choose your currency and time zone in [docker-compose.yml](docker-compose.yml), then start the server. The defaults are INR and Asia/Kolkata. **Currency locks on first start.**

```sh
docker compose up -d --build
```

Open [localhost:8787](http://localhost:8787) on the host. The first person to finish setup owns the instance. Compose listens on localhost only.

- Install the PWA on your phone from Safari or Chrome over HTTPS.
- [Back up your data](server/README.md#backups) off the host before upgrading. The ledger and automatic backups share the `worthnook-data` volume. Keep databases from older releases separate.

## Agents and scripts

> Could I cover a rent increase of ₹2,000 or ₹3,000 a month for six months without touching my travel savings?

A [read-only MCP connection](server/MCP.md#compare-plans) can compare up to three plans and return a private review link. You choose whether to apply one. An owner connection can make changes directly. Scripts can use the [HTTP API](server/README.md).

MCP works independently of the built-in AI. If you enable AI, Quick Log drafts expenses and Ask answers read-only questions. Relevant financial details go to your configured provider.

## Development and license

Run `just setup`, then `just dev` for a disposable ledger with sample data.

[Contributing and tests](CONTRIBUTING.md) · [Security](SECURITY.md) · [Release notes](CHANGELOG.md) · [AGPL-3.0-only](LICENSE)

Bundled fonts retain their own licenses for [Bricolage Grotesque](server/webapp/src/assets/fonts/bricolage-grotesque-OFL.txt), [Figtree](server/webapp/src/assets/fonts/figtree-OFL.txt), [Geist](website/site/assets/fonts/geist-OFL.txt) and [Geist Mono](website/site/assets/fonts/geist-mono-OFL.txt).
