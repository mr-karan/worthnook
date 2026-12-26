# <img src="brand/worthnook-mark.svg" width="38" align="middle" alt=""> Worthnook

Worthnook is a budget you host yourself. Before you pay for something, try the price and see what it does to your bills and savings. One Docker container runs the web app, an HTTP API and an MCP server for agents. The web app installs on a phone from the browser.

[Try the demo](https://demo.worthnook.app/app/login) · [User guide](https://worthnook.app/docs/) · [MCP](server/MCP.md) · [HTTP API](server/README.md)

![The Plan screen for December, with money assigned, spent and available in each category](website/site/assets/plan.png)

## Install with your coding agent

Paste this into Claude Code, Codex or another agent that can run commands on the machine where Worthnook should live. That machine needs Docker.

```text
Install Worthnook on this machine and set up my budget with me. Follow https://worthnook.app/install.md
```

The agent follows [install.md](website/site/install.md). It asks your currency and time zone, starts the container and waits while you create your login in the browser. Then it makes its own token, connects itself and builds your first budget with you. It never sees your password.

## Install with Docker Compose

You need Docker with Compose. Set the currency before the first start, because it can't change later.

```sh
mkdir worthnook && cd worthnook
curl -fsSLO https://github.com/mr-karan/worthnook/releases/latest/download/docker-compose.yml
printf 'WORTHNOOK_DEFAULT_CURRENCY=INR\nWORTHNOOK_TIMEZONE=Asia/Kolkata\n' > .env
docker compose up -d --wait
```

Open [localhost:8787](http://localhost:8787) and create your login. The first person to finish setup owns the server. The Compose file pulls `ghcr.io/mr-karan/worthnook` for amd64 and arm64 and listens on localhost only. To use it from a phone, [put HTTPS in front of it](https://worthnook.app/docs/#hosting). In a clone of this repository, `docker compose up -d --build --wait` builds the image from the checkout.

The ledger and its daily backups live in the `worthnook-data` volume. [Copy a backup off the host](server/README.md#backups) before you upgrade.

## What it does

- **Plan payday** suggests amounts for bills, card payments, goals and everyday spending. **What if?** compares ways to pay for a purchase before you buy it.
- **Bills** shows what is left to pay. **Cash flow** shows each account over the next 30 or 90 days. **Reconcile** checks cleared entries against a statement.
- **Goals** and **Reports** show when you reach a target, what changed this month and what a rent increase costs over 12 months.
- Household members join with an invite link and sign in with a passkey or a password. Every open tab updates when the ledger changes.
- Agents connect over MCP with their own token, read-only or full access. The owner can pause or revoke a token in **Settings → Agents**.

Everything saves to one SQLite ledger on your server. There is no bank feed and no offline saving. Built-in AI is optional.

## Development and license

Run `just setup`, then `just dev` for a disposable ledger with sample data.

[Contributing and tests](CONTRIBUTING.md) · [Security](SECURITY.md) · [Release notes](CHANGELOG.md) · [AGPL-3.0-only](LICENSE)

Bundled fonts keep their own licenses: [Bricolage Grotesque](server/webapp/src/assets/fonts/bricolage-grotesque-OFL.txt), [Figtree](server/webapp/src/assets/fonts/figtree-OFL.txt), [Geist](website/site/assets/fonts/geist-OFL.txt) and [Geist Mono](website/site/assets/fonts/geist-mono-OFL.txt).
