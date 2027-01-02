# <img src="brand/worthnook-mark.svg" width="38" align="middle" alt=""> Worthnook

A self-hosted YNAB alternative that works with your AI agent. Give every rupee, dollar or euro a job, log what you spend and always see what is left. Everything is in one SQLite file on your own server, and it works with AI off.

[Try the demo](https://demo.worthnook.app/app/login) · [Docs](https://worthnook.app/docs/) · [Release notes](CHANGELOG.md)

<img src="website/site/media/hero.webp" width="76%" alt="Overview, with the money left to spend, unpaid bills, spending and income"> <img src="website/site/media/phone-log.webp" width="22%" alt="The same Overview on a phone">

## Why Worthnook

- **Your agent can do the work, and you can undo it.** Connect Claude, Codex or another agent over MCP. Choose whether it may read, only add expenses, or change everything in your budget. Each change is in a history that says who made it.
- **Try a price before you pay.** **What if?** shows what a purchase does to your other plans, such as how much later you reach a savings goal.
- **Build what you miss.** A script or a page gets its own token and only the access you choose. Start from an [example app](https://worthnook.app/docs/apps/), such as a screen for the kitchen wall that shows what is left for groceries.

It suits you if you plan money by category, log purchases yourself or let an agent do it, and can run a Docker container. It doesn't connect to your bank.

## Install with your coding agent

Paste this into Claude Code, Codex or another agent on the machine where Worthnook should live. It needs Docker.

```text
Install Worthnook on this machine and set up my budget with me. Follow https://worthnook.app/install.md
```

You create the login yourself in the browser. The agent never sees your password.

## Install with Docker Compose

```sh
mkdir worthnook && cd worthnook
curl -fsSLO https://github.com/worthnook/worthnook/releases/latest/download/docker-compose.yml
docker compose up -d --wait
```

Open [localhost:8787](http://localhost:8787) and create your login. You choose your currency there, and everything else in **Settings**. [Run your own server](https://worthnook.app/docs/self-hosting/) covers `docker run`, HTTPS, backups and updates.

## What it does

- **Plan** divides your money between categories, and **Plan this money** suggests how when your salary arrives.
- **Bills** shows what is left to pay. **Cash flow** shows whether each account can cover it.
- **Goals** shows when you reach a target. **Reports** compares each month with the last and totals a trip or a project, by category or by tag.
- **Import** brings in a budget from Actual or entries from a CSV file. You see every balance before you save, and you can undo it. The [import guide](https://worthnook.app/docs/import/) says what comes over.
- People in your household share one budget, each with their own login.
- It installs on phones and computers from the browser. You can keep an encrypted copy of your figures on the device, to look at them and log an expense when the server is out of reach.
- [Agents](https://worthnook.app/docs/agents/) use MCP. [Apps](https://worthnook.app/docs/apps/) and scripts use the [HTTP API](server/README.md).

## Development and license

Run `just setup`, then `just dev` for a throwaway ledger with sample data. `docker compose up -d --build --wait` builds the image from a clone.

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [AGPL-3.0-only](LICENSE)

Logos of shops and banks belong to their owners and are not covered by the license. [Each one's source](server/webapp/public/brands/NOTICE.md) is listed.

Bundled fonts keep their own licenses: [Bricolage Grotesque](server/webapp/src/assets/fonts/bricolage-grotesque-OFL.txt), [Figtree](server/webapp/src/assets/fonts/figtree-OFL.txt), [Geist](website/site/assets/fonts/geist-OFL.txt) and [Geist Mono](website/site/assets/fonts/geist-mono-OFL.txt).
