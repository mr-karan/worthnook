# Worthnook

<p align="center">
  <img src="brand/worthnook-mark.svg" width="112" alt="Worthnook mark">
</p>

**Give every rupee a job on your own server.**

Worthnook is a self-hosted household budget that uses zero-based envelope budgeting, built for Indian households first and fine with travel currencies.
One small server owns every rule and total; you use it from the web, a native iPhone app, a CLI or an AI assistant.

Explore the [website](https://worthnook.app/), [documentation](https://worthnook.app/docs/), and [live demo](https://demo.worthnook.app/app/login). The demo holds fake household data and resets on a schedule; keep real financial data on your own server.

![Worthnook Overview](website/public/docs/assets/landing/web-overview@2x.webp)

## Quickstart

Pull [`docker-compose.yml`](docker-compose.yml) and start the container (`ghcr.io/mr-karan/worthnook:latest`):

```bash
mkdir worthnook && cd worthnook
curl -O https://raw.githubusercontent.com/mr-karan/worthnook/main/docker-compose.yml
docker compose up -d
```

1. **Configure (optional):** Edit `docker-compose.yml` before adding data if you change the three main settings:
   - `WORTHNOOK_PUBLIC_URL`: `http://localhost:8787` locally, or your `https://` origin behind a reverse proxy.
   - `WORTHNOOK_TIMEZONE`: defaults to `Asia/Kolkata`.
   - `WORTHNOOK_DEFAULT_CURRENCY`: defaults to `INR` (locked on first start).
   - AI drafts (`WORTHNOOK_MODEL_BASE_URL`, `WORTHNOOK_MODEL_ID`, `WORTHNOOK_MODEL_API_KEY`) and voice notes (`WORTHNOOK_TRANSCRIBE_API_KEY`) are optional and off by default.
2. **Claim the server:** Migrations run automatically on start, and the ledger lives in the `worthnook-data` volume (`/data/worthnook.db`). Open `http://localhost:8787` (which redirects to `/app/setup` on an empty install) to create the first admin login, then add household members in **Settings > People**.
3. **Start budgeting:** Follow **First steps** on **Overview**: **Add your accounts**, **Give your money a job** in **Plan**, and **Log a spend or upload a statement**.

## What it does

- **Plan the month.** Give every rupee a job from **Ready to Assign**, set targets, and fill gaps with **Auto-Assign**. Months start on your salary day.
- **Capture spending any way.** One-line **Log** (`swiggy 340 yesterday hdfc card`), voice notes, receipt photos, PDF/CSV/XLSX statement upload that skips rows you already have, the iPhone share sheet, and bank SMS.
- **Review, then trust the numbers.** Drafts, duplicates and card payments wait in **Review** for a person's decision. Nothing an AI drafts is booked without you.
- **See where you stand.** **Overview** shows what is left, what is short and which card bills are due before payday. **Insights** has five reports: Spending Breakdown, Trends, Net Worth, Income v Expense and Age of Money.
- **Use it from anywhere.** A full web app, a native iPhone app with widgets and Siri, a CLI, and an MCP server so an AI assistant can answer questions and log what you dictate.
- **Own your data.** One SQLite file on your server. No cloud, no telemetry, AI optional. AGPL-3.0.

## Documentation

| Topic | Guides |
| --- | --- |
| Start and self-host | [Introduction](website/content/docs/index.mdx), [Self-host Worthnook](website/content/docs/self-hosting.mdx), [Set up HTTPS](website/content/docs/reverse-proxy.mdx), [Run without Docker](website/content/docs/run-without-docker.mdx), [Save your first expense](website/content/docs/onboarding.mdx) |
| Plan and read | [Plan the month](website/content/docs/budgets.mdx), [Read Overview](website/content/docs/overview.mdx), [Explore Insights](website/content/docs/insights.mdx), [Core concepts](website/content/docs/concepts.mdx) |
| Log and review | [Log an expense](website/content/docs/quick-entry.mdx), [Capture and sharing](website/content/docs/capture.mdx), [Review payments](website/content/docs/review.mdx), [Activity](website/content/docs/ledger.mdx), [Accounts](website/content/docs/accounts.mdx), [Categories and rules](website/content/docs/rules.mdx) |
| iPhone app | [iPhone overview](website/content/docs/iphone/index.mdx), [Install and sign in](website/content/docs/iphone/install.mdx), [Capture bank SMS](website/content/docs/iphone/bank-sms.mdx), [Widgets, Control Center and Siri](website/content/docs/iphone/shortcuts.mdx) |
| Assistants, import, and API | [Connect an assistant (MCP)](website/content/docs/mcp.mdx), [Set up an agent](website/content/docs/agent-setup.mdx), [Statement import](website/content/docs/import.mdx), [Use the CLI](website/content/docs/cli.mdx), [API overview](website/content/docs/api.mdx) |
| Operate and contribute | [Configuration](website/content/docs/configuration.mdx), [Choose an AI provider](website/content/docs/ai.mdx), [Manage users](website/content/docs/users.mdx), [Back up and restore](website/content/docs/backup-restore.mdx), [Upgrade](website/content/docs/upgrades.mdx), [Contributing](CONTRIBUTING.md), [Agent guide](AGENTS.md) |

For local development with Bun 1.4.2 and `just`, run `just setup` and `just dev`, then open `http://localhost:5173/app/` (login `dev` / `devpassword`). A running server publishes its OpenAPI schema at `/api/v1/openapi.json` and interactive docs at `/api/v1/docs`.

## License

Worthnook is licensed under [AGPL-3.0-only](LICENSE) across the server, web app, iPhone app, CLI, MCP adapter, and documentation site. You may self-host it freely; if you run a modified version as a network service, you must publish the source of your changes.

Third-party assets keep their own licences: IBM Plex Sans (`website/public/docs/assets/fonts/OFL.txt`, OFL-1.1).
