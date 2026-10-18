<p align="center">
  <img src="brand/worthnook-mark.svg" width="96" alt="Worthnook">
</p>

<h1 align="center">Worthnook</h1>

<p align="center">
  <strong>Give every rupee a job, on your own server.</strong><br>
  A self-hosted household budget with zero-based envelope budgeting, a web app, a native iPhone app and an AI assistant that works for you.
</p>

<p align="center">
  <a href="https://worthnook.app/">Website</a> ·
  <a href="https://worthnook.app/docs/">Docs</a> ·
  <a href="https://demo.worthnook.app/app/login">Live demo</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="LICENSE">AGPL-3.0</a>
</p>

![Worthnook Overview](website/public/docs/assets/landing/web-overview.webp)

## Quickstart

```bash
mkdir worthnook && cd worthnook
curl -O https://raw.githubusercontent.com/mr-karan/worthnook/main/docker-compose.yml
docker compose up -d
```

Open `http://localhost:8787` and create the first login. For configuration, HTTPS, AI and backups, see the [self-hosting guide](https://worthnook.app/docs/self-hosting/).

## Features

- **Plan the month.** Give every rupee a job from **Ready to Assign**, set targets, and fill gaps with **Auto-Assign**. Months can start on your salary day.
- **Capture spending without typing.** Bank SMS books itself, statements (PDF, CSV or XLSX) add only the rows you don't have, and a one-line **Log** (`swiggy 340 yesterday hdfc card`) takes voice, receipts and the share sheet.
- **Fix, don't approve.** Captured entries land in **Activity** straight away. Transfers between your own accounts pair themselves; anything wrong is one edit away.
- **See where you stand.** **Overview** shows what is left, what is overspent and which card bills are due. **Insights** covers spending, trends, net worth, income v expense and age of money.
- **Use it anywhere.** A full web app, a native iPhone app with widgets and Siri, a CLI, and an MCP server so an AI assistant can answer questions and log what you dictate.
- **Own your data.** One SQLite file on your server. No cloud, no telemetry, AI optional. Multi-currency for travel.

## Documentation

[Get started](https://worthnook.app/docs/first-steps/) ·
[Plan](https://worthnook.app/docs/plan/) ·
[Log](https://worthnook.app/docs/log/) ·
[Bank messages](https://worthnook.app/docs/bank-messages/) ·
[Statements](https://worthnook.app/docs/statements/) ·
[iPhone](https://worthnook.app/docs/iphone/) ·
[Self-hosting](https://worthnook.app/docs/self-hosting/) ·
[Assistants](https://worthnook.app/docs/assistants/) ·
[API](https://worthnook.app/docs/api/)

Contributing: see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[AGPL-3.0-only](LICENSE). Self-host it freely. If you run a modified version as a network service, publish the source of your changes.
