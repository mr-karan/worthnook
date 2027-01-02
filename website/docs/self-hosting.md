# Run your own server

Worthnook is one Docker container and one volume, `worthnook-data`. You need Docker on an amd64 or arm64 machine. Paste this into a coding agent there, or follow the steps below.

```text
Install Worthnook on this machine and set up my budget with me. Follow https://worthnook.app/install.md
```

## Install with Compose

```sh
mkdir worthnook && cd worthnook
curl -fsSLO https://github.com/worthnook/worthnook/releases/latest/download/docker-compose.yml
docker compose up -d --wait
```

Open `http://localhost:8787` and create your login. The first person to finish setup owns the server. Choose your currency carefully: **you can't change it after you add an account**. Then [set up your first budget](index.md).

If port 8787 is taken, add `WORTHNOOK_HOST_PORT=8790` to a `.env` file beside `docker-compose.yml` and run `docker compose up -d --wait` again.

## Install with docker run

```sh
docker run -d --name worthnook --restart unless-stopped \
  --cap-drop ALL --security-opt no-new-privileges \
  -p 127.0.0.1:8787:8787 \
  -v worthnook-data:/data \
  ghcr.io/worthnook/worthnook:{{version}}
```

The sections below use Compose. With `docker run`, replace `docker compose exec` with `docker exec` and `docker compose cp` with `docker cp`.

## Choose an image tag

Images live at `ghcr.io/worthnook/worthnook` for `linux/amd64` and `linux/arm64`.

| Tag | What you get |
| --- | --- |
| `{{version}}` | This release only, as in the Compose file |
| `{{minor}}` | The newest {{minor}} release, until the next minor version is out |
| `latest` | The newest release |

Pin an exact version so updates wait until you have a backup.

## Open it from other devices

Worthnook listens on `127.0.0.1` only.

For one other computer, open an SSH tunnel and visit `http://localhost:8787`:

```sh
ssh -N -L 8787:127.0.0.1:8787 you@server
```

For phones and other people, put an HTTPS reverse proxy in front. Add these lines to `.env` and run `docker compose up -d --wait`:

```sh
WORTHNOOK_PUBLIC_URL=https://budget.example.com
WORTHNOOK_TRUST_PROXY=true
```

From then on, use only that address; Worthnook refuses writes from any other.

Caddy:

```text
budget.example.com {
	reverse_proxy 127.0.0.1:8787
}
```

nginx (inside the HTTPS `server` block):

```nginx
location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

- Both configs replace visitor-supplied `X-Forwarded-*` headers. If your proxy does not, omit `WORTHNOOK_TRUST_PROXY` so visitors cannot bypass the login rate limit.
- A proxy in a container must join Worthnook's Docker network and proxy to `worthnook:8787`.
- Raise your proxy's upload limit to at least 16 MB (for nginx, `client_max_body_size 16m;`) so [imports](import.md) work.
- Do not let a proxy rewrite scripts, styles or icons, because the app verifies their checksums (adding to `index.html`, such as an analytics script, is fine).

## Back up

Worthnook backs up every 24 hours and keeps 14 copies inside the same volume. Take a fresh backup and copy it to another machine before updating. Backups are not encrypted and include any keys saved in the app.

```sh
docker compose exec worthnook bun run db:backup -- --output-dir /data/backups
docker compose cp worthnook:/data/backups/. ./worthnook-backups
```

## Restore

List available backups:

```sh
docker compose exec worthnook ls /data/backups/generations
```

Replace `BACKUP` with one of those names. Restoring replaces the current ledger, checks checksums and integrity first, and pauses agent tokens (resume them in **Settings > Agents**).

```sh
docker compose stop
docker compose run --rm worthnook bun run db:restore -- \
  --from /data/backups/generations/BACKUP \
  --to /data/worthnook.db --force
docker compose up -d --wait
```

With `docker run`, use `docker stop worthnook`, then `docker run --rm -v worthnook-data:/data ghcr.io/worthnook/worthnook:{{version}}` instead of `docker compose run --rm worthnook`, then `docker start worthnook`.

To restore on a new machine, install Worthnook there, copy `worthnook-backups` beside `docker-compose.yml`, run these commands, then restore as above:

```sh
docker compose cp ./worthnook-backups/. worthnook:/data/backups
docker compose run --rm -u root --cap-add ALL worthnook chown -R bun:bun /data/backups
```

## Update

> Always [back up](#back-up) and read the [release notes](https://github.com/worthnook/worthnook/releases) before updating. Some releases migrate the database and cannot be opened by older versions (for example, 0.17.0 cannot open a 0.18.0 ledger).

```sh
curl -fsSLO https://github.com/worthnook/worthnook/releases/latest/download/docker-compose.yml
docker compose pull
docker compose up -d --wait
```

Database migrations run automatically on startup. With `docker run`, run `docker rm -f worthnook`, then the install command with the new tag.

## Go back to an older version

Read the [release notes](https://github.com/worthnook/worthnook/releases) for every version you are rolling back past. Put the old version in `docker-compose.yml`. For 0.17.0 and older, also change the image address to `ghcr.io/mr-karan/worthnook`.

- If every release note says you can start the old version directly, run `docker compose up -d --wait`. Your newer entries stay.
- If any release note says to restore a backup (such as rolling back from 0.18.0 to 0.17.0), [restore](#restore) the backup taken before updating. Everything logged since is lost.

Versions after 0.15.0 refuse to start on a ledger updated by a newer version (0.17.0 cannot open a 0.18.0 ledger). Version 0.3.0 cannot open a 0.2.0 ledger.

## Reset a lost password

Run this and type the new password twice (nothing prints as you type). It signs that person out everywhere.

```sh
docker compose exec worthnook bun run user:passwd
```

With `docker run`:

```sh
docker exec -it worthnook bun run user:passwd
```

This resets the owner. For another member, or with several owners, add the username after `user:passwd`. Run `user:status` the same way to list usernames.

## Uninstall

`docker compose down` keeps your ledger. To delete the ledger and every backup in the volume permanently:

```sh
docker compose down --volumes
```

With `docker run`, run `docker rm -f worthnook`, then `docker volume rm worthnook-data`.

## Settings

You pick your currency during first setup. Owners change the rest in **Settings**:

| Page | What you can set |
| --- | --- |
| **General** | Timezone, month start day and backup schedule. Currency too, until you add an account. |
| **Assistant** | Provider address and key, models and limits. **Save and test** checks both models. |
| **Alerts** | Telegram bot for [alerts](bills.md#use-telegram-as-well). |

The assistant sends ledger details to the provider you choose to parse typed lines or receipt text and answer questions. Places you spent at are never sent to it. Keys saved in the app are stored in the ledger file (and therefore in backups). The server's own AI key is never sent to an address entered in the app.

### Settings on the server

Settings that control startup and access stay in environment variables. Put these in `.env` beside `docker-compose.yml` and run `docker compose up -d --wait`:

| Variable | Default | What it does |
| --- | --- | --- |
| `WORTHNOOK_HOST_PORT` | `8787` | Port on this machine (Compose only) |
| `WORTHNOOK_PUBLIC_URL` | none | Address people open, such as `https://budget.example.com` |
| `WORTHNOOK_TRUST_PROXY` | `false` | Reads visitor addresses from `X-Forwarded-*` headers |

The Compose file does not forward the variables below. Put them in `docker-compose.override.yml`, which updates leave alone:

```yaml
services:
  worthnook:
    environment:
      WORTHNOOK_LOG_LEVEL: debug
```

| Variable | Default | What it does |
| --- | --- | --- |
| `WORTHNOOK_BACKUP_DIR` | `/data/backups` | Where backups go |
| `WORTHNOOK_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` |
| `WORTHNOOK_REQUIRE_AUTH` | `true` | `false` lets anyone who can reach the server read and change the ledger |
| `WORTHNOOK_DEMO_MODE` | `false` | Shows a shared login on a public demo (needs `WORTHNOOK_DEMO_USERNAME` and `WORTHNOOK_DEMO_PASSWORD`) |

### Set the app's settings from the server

You can pre-set app settings via environment variables. Values saved by an owner in **Settings** take precedence.

| Variable | Default | What it does |
| --- | --- | --- |
| `WORTHNOOK_DEFAULT_CURRENCY` | `INR` | Currency before setup |
| `WORTHNOOK_TIMEZONE` | `Asia/Kolkata` | Timezone before setup (`UTC` with `docker run`) |
| `WORTHNOOK_MODEL_API_KEY` | none | Turns on the assistant |
| `WORTHNOOK_MODEL_BASE_URL` | `https://openrouter.ai/api/v1` | Any OpenAI-compatible API |
| `WORTHNOOK_MODEL_ID` | `deepseek/deepseek-v4.1-flash` | Required if you change the API address |
| `WORTHNOOK_PARSE_MODEL` | the model ID above | Model that turns a typed line or receipt into a draft |
| `WORTHNOOK_ASK_MODEL` | the model ID above | Model that answers questions |
| `WORTHNOOK_TELEGRAM_BOT_TOKEN` | none | Bot that sends alerts |
| `WORTHNOOK_TELEGRAM_CHAT_ID` | none | Chat that receives them |

These also need `docker-compose.override.yml`:

| Variable | Default | What it does |
| --- | --- | --- |
| `WORTHNOOK_BACKUP_INTERVAL_HOURS` | `24` | Hours between backups, up to `168` (`0` turns them off) |
| `WORTHNOOK_BACKUP_KEEP` | `14` | Number of backups to keep |
| `WORTHNOOK_MODEL_TIMEOUT_MS` | `60000` | How long to wait for the model, up to `300000` |
| `WORTHNOOK_MODEL_PARSER_REASONING_EFFORT` | `none` | `none`, `low`, `medium`, `high`, `xhigh` or `max` |
| `WORTHNOOK_AI_RATE_PER_MIN` | `30` | AI requests a minute from one address (`0` removes the limit) |
| `WORTHNOOK_AI_MAX_CONCURRENT` | `4` | AI requests at once (`0` removes the limit) |
| `WORTHNOOK_ALLOW_AMBIENT_MODEL_KEYS` | `false` | Also accepts `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_BASE_URL` and `OPENAI_BASE_URL` |

The image sets `WORTHNOOK_HOST` to `0.0.0.0`, `WORTHNOOK_PORT` to `8787` and `WORTHNOOK_DATA_DIR` to `/data`. The ledger is `/data/worthnook.db` unless you set `WORTHNOOK_DB_PATH`. Leave these alone in Docker. To run without Docker, start from the [environment template](https://github.com/worthnook/worthnook/blob/main/server/.env.example).
