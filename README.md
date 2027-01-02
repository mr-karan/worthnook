# <img src="brand/worthnook-mark.svg" width="38" align="middle" alt=""> Worthnook

Worthnook is a self-hosted YNAB alternative for households. Set aside money for bills and savings on payday. Log a purchase yourself or let your AI agent do it. Everyone sees what’s left in each category.

Each person gets their own login. Your shared budget lives in one SQLite file on your server. Worthnook works with AI off and never connects to your bank.

[Try the demo](https://demo.worthnook.app/app/login) · [Docs](https://worthnook.app/docs/) · [Release notes](CHANGELOG.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="website/readme/hero-dark.webp">
  <img src="website/readme/hero.webp" width="100%" alt="Worthnook on a laptop and phone. Both show ₹17,071 left for everyday spending until 1 January.">
</picture>

## Install with Docker Compose

```sh
mkdir worthnook && cd worthnook
curl -fsSLO https://github.com/worthnook/worthnook/releases/latest/download/docker-compose.yml
docker compose up -d --wait
```

Open [localhost:8787](http://localhost:8787), create your login and choose your currency, such as rupees, dollars or euros. Everything else is in **Settings**. [Run your own server](https://worthnook.app/docs/self-hosting/) covers `docker run`, HTTPS, backups and updates.

### Install with your coding agent

For help with setup, paste this into Claude Code, Codex or another agent on your Docker host.

```text
Install Worthnook on this machine and set up my budget with me. Follow https://worthnook.app/install.md
```

You create your login in the browser. The agent never sees your password.

## Plan your month

When your salary arrives, **Plan this money** suggests how to divide it among categories. It covers bills, card payments and targets first. Adjust the amounts before you apply the plan.

![Plan on a laptop with ₹12,500 ready to assign and the amounts set aside for rent, electricity and internet](website/readme/plan.webp)

- **Bills** shows what’s unpaid. **Cash flow** shows whether each account can cover its upcoming payments.
- **Goals** shows when you’ll reach a target. Use **What if?** to see how far buying a new phone would push back your holiday.
- **Reports** compares months and totals spending by category or tag, even for a trip that spans two months.
- [Import a budget from Actual or entries from CSV](https://worthnook.app/docs/import/). Check every balance before you save. You can undo the import.

## On your phone

Install the web app on a phone or computer from your browser. Turn on **Offline figures** to keep an encrypted copy on that device. Expenses logged offline count only once the server saves them.

There is also an iPhone and Android app. It isn't in the app stores and there is no download yet, so you build it on your own computer. Follow [the phone guide](https://worthnook.app/docs/phone/), plug in your phone and run `just install-phone`.

In the app, scan a receipt or payment screenshot and check the draft before saving. The photo stays on your phone. You can also turn on bill reminders and save where you spend to see your purchases on a map.

![A ₹599 receipt from Third Wave Coffee in Bengaluru beside the phone app’s draft with the same amount and payee](website/readme/receipt.webp)

## Agents and apps

[Connect Claude, Codex or another agent over MCP](https://worthnook.app/docs/agents/). Choose **Read-only**, **Add expenses** or **Full access**. With full access, ask it to tag the hotel, train tickets and taxis for your Goa trip.

**Activity → History** shows who made each change and lets you undo it.

[Apps and scripts](https://worthnook.app/docs/apps/) use the [HTTP API](server/README.md). Give each its own token and choose what it can access. Try the example kitchen display that shows what’s left for groceries.

## Development and license

Run `just setup`, then `just dev` for a throwaway ledger with sample data. `docker compose up -d --build --wait` builds the image from a clone.

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [README pictures](website/readme/README.md) · [AGPL-3.0-only](LICENSE)

Shop and bank logos appear in the wide web layout and the phone app. They belong to their owners and are excluded from the license. [Logo sources](server/webapp/public/brands/NOTICE.md)

Bundled fonts keep their own licenses. See [Bricolage Grotesque](server/webapp/src/assets/fonts/bricolage-grotesque-OFL.txt), [Figtree](server/webapp/src/assets/fonts/figtree-OFL.txt), [Geist](website/site/assets/fonts/geist-OFL.txt) and [Geist Mono](website/site/assets/fonts/geist-mono-OFL.txt).
