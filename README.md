# <img src="brand/worthnook-mark.svg" width="38" align="middle" alt=""> Worthnook

Worthnook is an open source budget app you host yourself. You give every rupee a job, log what you spend and always see what is left. An AI agent can install and run it. It works with AI off.

[Try the demo](https://demo.worthnook.app/app/login) · [Docs](https://worthnook.app/docs/) · [Release notes](CHANGELOG.md)

![Overview, with the money left to spend, unpaid bills, spending and income](website/site/media/hero.webp)

## Install with your coding agent

Paste this into Claude Code, Codex or another agent on the machine where Worthnook should live. It needs Docker.

```text
Install Worthnook on this machine and set up my budget with me. Follow https://worthnook.app/install.md
```

You create the login yourself in the browser. The agent never sees your password.

## Install with Docker Compose

Change `INR` and `Asia/Kolkata` to your currency and time zone. You can't change the currency later.

```sh
mkdir worthnook && cd worthnook
curl -fsSLO https://github.com/mr-karan/worthnook/releases/latest/download/docker-compose.yml
printf 'WORTHNOOK_DEFAULT_CURRENCY=INR\nWORTHNOOK_TIMEZONE=Asia/Kolkata\n' > .env
docker compose up -d --wait
```

Open [localhost:8787](http://localhost:8787) and create your login. [Run your own server](https://worthnook.app/docs/self-hosting/) covers `docker run`, HTTPS, backups and updates.

## What it does

- **Plan** divides your money between categories. **What if?** shows what a purchase does to them before you buy.
- **Bills** shows what is left to pay. **Cash flow** shows whether each account can cover it.
- **Goals** shows when you reach a target. **Reports** compares each month with the last.
- People in your household share one budget, on phones and computers.
- [Agents](https://worthnook.app/docs/agents/) connect over MCP with read-only or full access. Scripts use the [HTTP API](server/README.md).

Everything is saved in one SQLite file on your server. There is no bank connection and no offline saving.

## Development and license

Run `just setup`, then `just dev` for a throwaway ledger with sample data. `docker compose up -d --build --wait` builds the image from a clone.

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [AGPL-3.0-only](LICENSE)

Bundled fonts keep their own licenses: [Bricolage Grotesque](server/webapp/src/assets/fonts/bricolage-grotesque-OFL.txt), [Figtree](server/webapp/src/assets/fonts/figtree-OFL.txt), [Geist](website/site/assets/fonts/geist-OFL.txt) and [Geist Mono](website/site/assets/fonts/geist-mono-OFL.txt).
