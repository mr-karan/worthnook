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

Open `http://localhost:8787` and create your login. The first person to finish setup owns the server. Choose your currency there, because **you can't change it after you add an account**. Then [set up your first budget](index.md).

If port 8787 is taken, add `WORTHNOOK_HOST_PORT=8790` to a file named `.env` beside `docker-compose.yml` and run the last command again.

## Install with docker run

```sh
docker run -d --name worthnook --restart unless-stopped \
  --cap-drop ALL --security-opt no-new-privileges \
  -p 127.0.0.1:8787:8787 \
  -v worthnook-data:/data \
  ghcr.io/worthnook/worthnook:{{version}}
```

The sections below use Compose. With `docker run`, use `docker exec` for `docker compose exec` and `docker cp` for `docker compose cp`.

## Choose an image tag

Images are at `ghcr.io/worthnook/worthnook` for `linux/amd64` and `linux/arm64`.

| Tag | What you get |
| --- | --- |
| `{{version}}` | This release only, as in the Compose file |
| `{{minor}}` | The newest {{minor}} release, until the next minor version is out |
| `latest` | The newest release |

Pin the exact version, so that an update waits until you have a backup.

## Open it from other devices

Worthnook listens on `127.0.0.1` only. For one other computer, run an SSH tunnel there and open `http://localhost:8787`.

```sh
ssh -N -L 8787:127.0.0.1:8787 you@server
```

For phones and other people, put an HTTPS reverse proxy in front. Add these lines to `.env` and run `docker compose up -d --wait`.

```sh
WORTHNOOK_PUBLIC_URL=https://budget.example.com
WORTHNOOK_TRUST_PROXY=true
```

From then on, use only that address. Worthnook refuses changes sent from any other.

For Caddy, this is the whole configuration:

```text
budget.example.com {
	reverse_proxy 127.0.0.1:8787
}
```

For nginx, put this in the HTTPS `server` block:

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

Both replace the `X-Forwarded-*` headers a visitor sends. If your proxy doesn't, leave out `WORTHNOOK_TRUST_PROXY`, or a visitor can get around the login limit. A proxy in a container must join Worthnook's Docker network and use `worthnook:8787`.

If your proxy limits uploads below 16 MB (nginx defaults to 1 MB), raise it to at least 16 MB (such as `client_max_body_size 16m;`) so [imports](import.md) can upload.

A proxy that rewrites the app's scripts, styles or icons blocks updates because the app checks their checksums. It may add to `index.html`, such as an analytics script.

## Back up

The server makes a backup every 24 hours and keeps 14, in the same volume as the ledger. Make a fresh one and copy them all out, then keep them on another machine. They aren't encrypted, and they include any keys you saved in the app.

```sh
docker compose exec worthnook bun run db:backup -- --output-dir /data/backups
docker compose cp worthnook:/data/backups/. ./worthnook-backups
```

## Restore

List your backups:

```sh
docker compose exec worthnook ls /data/backups/generations
```

Put one of those names in place of `BACKUP`. The restore replaces the current ledger.

```sh
docker compose stop
docker compose run --rm worthnook bun run db:restore -- \
  --from /data/backups/generations/BACKUP \
  --to /data/worthnook.db --force
docker compose up -d --wait
```

With `docker run`, use `docker stop worthnook`, then `docker run --rm -v worthnook-data:/data ghcr.io/worthnook/worthnook:{{version}}` in place of `docker compose run --rm worthnook`, then `docker start worthnook`.

The backup's checksum and integrity are checked before anything is replaced. Agent tokens come back paused. Resume them in **Settings**, under **Agents**.

To restore on a new machine, install Worthnook there. Copy `worthnook-backups` beside `docker-compose.yml`, run these commands, then restore as above.

```sh
docker compose cp ./worthnook-backups/. worthnook:/data/backups
docker compose run --rm -u root --cap-add ALL worthnook chown -R bun:bun /data/backups
```

## Update

[Back up](#back-up) and read the [release notes](https://github.com/worthnook/worthnook/releases). Then run:

```sh
curl -fsSLO https://github.com/worthnook/worthnook/releases/latest/download/docker-compose.yml
docker compose pull
docker compose up -d --wait
```

The server updates the database when it starts. With `docker run`, use `docker rm -f worthnook`, then the install command with the new tag.

## Go back to an older version

Read the [release notes](https://github.com/worthnook/worthnook/releases) of every version you are going back past. Put the old version in `docker-compose.yml`. For 0.17.0 and older, also change the address to `ghcr.io/mr-karan/worthnook`. Then:

- If they all say you can start the old version again, run `docker compose up -d --wait`. You keep what you logged since.
- If any says to restore a backup, [restore](#restore) the one you made before the update. You lose everything logged since.

Versions after 0.15.0 refuse to start on a ledger that a later version has updated. Version 0.3.0 can't open a 0.2.0 ledger.

## Uninstall

`docker compose down` keeps your ledger. This command deletes it for good, with every backup in the volume:

```sh
docker compose down --volumes
```

With `docker run`, use `docker rm -f worthnook`, then `docker volume rm worthnook-data`.

## Reset a lost password

Run this and type the new password twice. Nothing shows as you type. It signs that person out on every device.

```sh
docker compose exec worthnook bun run user:passwd
```

With `docker run`:

```sh
docker exec -it worthnook bun run user:passwd
```

This resets the owner. For anyone else, or if there are several owners, add the username after `user:passwd`. To list everyone's username, run `user:status` the same way.

## Settings

You choose the currency when you create your login. An owner changes the rest in the app, under **Settings**:

| Page | What you can set |
| --- | --- |
| **General** | Time zone, the day the month starts, and how often to back up. The currency too, until you add an account. |
| **Assistant** | The provider's address and key, the models, and limits. **Save and test** checks that both models answer. |
| **Alerts** | The Telegram bot that sends [alerts](bills.md#use-telegram-as-well) |

The assistant sends ledger details to the provider you choose. It turns a typed line or the text of a receipt into an expense draft, and answers questions. Places you spent at are never sent to it.

Keys you save in the app are stored in the ledger file, so they are in your backups too. The server's own AI key is never sent to an address entered in the app.

### Settings on the server

A few settings decide how the server starts and who can reach it, so the app can't change them. Put them in `.env` beside `docker-compose.yml`, then run `docker compose up -d --wait`.

| Variable | Default | What it does |
| --- | --- | --- |
| `WORTHNOOK_HOST_PORT` | `8787` | Port on this machine. Compose only. |
| `WORTHNOOK_PUBLIC_URL` | none | The address people open, such as `https://budget.example.com` |
| `WORTHNOOK_TRUST_PROXY` | `false` | Reads visitor addresses from `X-Forwarded-*` headers |

The Compose file doesn't pass on the ones below. Put them in `docker-compose.override.yml`, which an update leaves alone.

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
| `WORTHNOOK_DEMO_MODE` | `false` | Shows a shared login on a public demo. Needs `WORTHNOOK_DEMO_USERNAME` and `WORTHNOOK_DEMO_PASSWORD`. |

### Set the app's settings from the server

To configure a server without opening the app, give these a value. The app shows them, and what an owner saves there wins.

| Variable | Default | What it does |
| --- | --- | --- |
| `WORTHNOOK_DEFAULT_CURRENCY` | `INR` | Currency before setup |
| `WORTHNOOK_TIMEZONE` | `Asia/Kolkata` | Time zone before setup. The default is `UTC` with `docker run`. |
| `WORTHNOOK_MODEL_API_KEY` | none | Turns on the assistant |
| `WORTHNOOK_MODEL_BASE_URL` | `https://openrouter.ai/api/v1` | Any OpenAI-compatible API |
| `WORTHNOOK_MODEL_ID` | `deepseek/deepseek-v4.1-flash` | Required if you change the API address |
| `WORTHNOOK_PARSE_MODEL` | the model ID above | Model that turns a typed line or a receipt into a draft |
| `WORTHNOOK_ASK_MODEL` | the model ID above | Model that answers questions |
| `WORTHNOOK_TELEGRAM_BOT_TOKEN` | none | Bot that sends alerts |
| `WORTHNOOK_TELEGRAM_CHAT_ID` | none | Chat that receives them |

These also need `docker-compose.override.yml`:

| Variable | Default | What it does |
| --- | --- | --- |
| `WORTHNOOK_BACKUP_INTERVAL_HOURS` | `24` | Hours between backups, up to `168`. `0` turns them off. |
| `WORTHNOOK_BACKUP_KEEP` | `14` | Number of backups to keep |
| `WORTHNOOK_MODEL_TIMEOUT_MS` | `60000` | How long to wait for the model, up to `300000` |
| `WORTHNOOK_MODEL_PARSER_REASONING_EFFORT` | `none` | `none`, `low`, `medium`, `high`, `xhigh` or `max` |
| `WORTHNOOK_AI_RATE_PER_MIN` | `30` | AI requests a minute from one address. `0` removes the limit. |
| `WORTHNOOK_AI_MAX_CONCURRENT` | `4` | AI requests at once. `0` removes the limit. |
| `WORTHNOOK_ALLOW_AMBIENT_MODEL_KEYS` | `false` | Also accepts `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_BASE_URL` and `OPENAI_BASE_URL` |

The image sets `WORTHNOOK_HOST` to `0.0.0.0`, `WORTHNOOK_PORT` to `8787` and `WORTHNOOK_DATA_DIR` to `/data`. The ledger is `/data/worthnook.db` unless you set `WORTHNOOK_DB_PATH`. Leave these alone in Docker. To run without Docker, start from the [environment template](https://github.com/worthnook/worthnook/blob/main/server/.env.example).
