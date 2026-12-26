# Install Worthnook and set up the first budget

You are an agent with shell access on macOS or Linux. A person asked you to install Worthnook, a self-hosted budgeting app, and to set up their budget with them. Follow these steps in order. Each step ends with a check. Do not start the next step until the check passes.

Worthnook runs as one Docker container named `worthnook`. It stores everything in one Docker volume named `worthnook-data`. The person uses it in a browser at `http://localhost:8787`, or at another port if 8787 is taken. You connect to it over HTTP and MCP with a token.

## Hard rules

- Never ask for, read or type the person's password or recovery codes. The person creates their login in their own browser.
- Never print the token. Write it to a file with mode 0600 and read it with `$(cat FILE)` inside the command that needs it. Do not `cat` it to the terminal, echo it, log it or put it in chat.
- Never delete, prune or reset a Docker volume. Never stop, remove or reuse an existing `worthnook` container or `worthnook-data` volume. If you find one, stop and ask the person.
- Money is a signed integer in minor units. See [Money](#money) before you write any amount.

Each command block below sets the variables it uses, so it works in a fresh shell. From step 5 on, the blocks read the port from the `.env` file you write in step 3. In text and messages, replace `8787` with your port.

## 1. Check the machine

Run:

```sh
docker version --format 'Docker {{.Server.Version}}'
docker compose version
```

Check: the first line prints a server version and the second prints `Docker Compose version v2` or later. If `docker version` cannot reach the daemon, ask the person to start Docker Desktop on macOS or the Docker service on Linux. If the error is `permission denied` on `docker.sock`, tell the person. Do not use `sudo` on your own.

Look for an earlier installation:

```sh
docker container inspect worthnook >/dev/null 2>&1 && echo "container worthnook exists"
docker volume inspect worthnook-data >/dev/null 2>&1 && echo "volume worthnook-data exists"
test -e "$HOME/worthnook" && echo "directory ~/worthnook exists"
true
```

Check: the command prints nothing. If it prints any line, stop. Tell the person what you found and ask what they want. The volume may hold their only copy of a budget. If they say it is a running Worthnook they want you to connect to, skip to [step 5](#5-check-the-server) and run each command in that installation's Compose directory with `PORT` set to its port.

Find a free port:

```sh
PORT=8787
curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$PORT/"; echo "curl exit $?"
```

Check: `curl exit 7` means nothing listens on the port, so it is free. Any other exit code means the port is taken. Try 8788, then 8789, and use the first free one in step 3.

## 2. Ask the person three questions

Ask for all the answers in one message:

1. **Currency.** Use the three-letter ISO 4217 code, such as `INR`, `EUR` or `USD`. Tell them the currency cannot change after the first start.
2. **Time zone.** Use an IANA name, such as `Asia/Kolkata` or `Europe/Berlin`. Suggest the machine's zone. On macOS, `readlink /etc/localtime | sed 's#.*zoneinfo/##'` prints it. On Linux, use `timedatectl show -p Timezone --value`.
3. **Where they will use it.** In a browser on this machine, or on another computer or a phone. For the second case, read [Remote server](#remote-server) before step 6.

Check: you have a currency code and a time zone the person confirmed, and they know the currency is permanent.

## 3. Write the Compose files

Replace `EUR`, `Europe/Berlin` and `8787` with the answers and the port from step 1:

```sh
mkdir -p "$HOME/worthnook" && cd "$HOME/worthnook"
curl -fsSLO https://github.com/mr-karan/worthnook/releases/latest/download/docker-compose.yml
cat > .env <<'EOF'
WORTHNOOK_DEFAULT_CURRENCY=EUR
WORTHNOOK_TIMEZONE=Europe/Berlin
WORTHNOOK_HOST_PORT=8787
EOF
docker compose config --quiet && echo "compose file valid"
grep 'image:' docker-compose.yml
```

Check: the output ends with `compose file valid` and an `image: ghcr.io/mr-karan/worthnook:<version>` line. The Compose file binds the port to `127.0.0.1` only. Other computers cannot reach it until you follow [Remote server](#remote-server).

## 4. Start Worthnook

```sh
cd "$HOME/worthnook" && docker compose up -d --wait
```

The first run downloads the image. Check: the command exits 0 and `docker compose ps` shows the `worthnook` service as `healthy`. If it fails, read `docker compose logs --tail 50 worthnook` and see [Common failures](#common-failures).

## 5. Check the server

```sh
PORT=$(sed -n 's/^WORTHNOOK_HOST_PORT=//p' "$HOME/worthnook/.env")
curl -fsS "http://127.0.0.1:$PORT/api/v1/health"; echo
curl -fsS "http://127.0.0.1:$PORT/api/v1/auth/status"; echo
```

Check: health contains `"status":"ok"` and `"db":true`. On a new installation, auth status contains `"setupRequired":true` and the `currencyCode` the person chose. If `setupRequired` is already `false` on a new installation, something else answered on this port. Stop and tell the person.

## 6. Hand over to the person

Send the person this message, with your port:

> Open http://localhost:8787 in your browser and create your login with a username and password. Save the recovery codes it shows you. You can add a passkey on the same screen. I'll wait here and continue when your login exists.

You may open the page for them with `open http://localhost:8787` on macOS or `xdg-open http://localhost:8787` on Linux. Never fill in the form.

Wait for the login. This loop checks every 5 seconds for 2 minutes. Run it again until it prints `login created`:

```sh
PORT=$(sed -n 's/^WORTHNOOK_HOST_PORT=//p' "$HOME/worthnook/.env")
for i in $(seq 1 24); do
	if curl -fsS "http://127.0.0.1:$PORT/api/v1/auth/status" | grep -q '"setupRequired":false'; then echo "login created"; break; fi
	sleep 5
done
```

Check: the loop prints `login created`. The server returns compact JSON, so the `grep` pattern has no spaces. If 15 minutes pass, ask the person whether they need help. Do not create the login for them.

## 7. Create the agent's token

Name the token after the client you run in, such as `Claude Code` or `Codex`. The first budget needs `full` scope. Create it into a file that only the person's user can read:

```sh
cd "$HOME/worthnook"
(umask 077; docker compose exec -T worthnook bun run --silent token:create --name "Claude Code" --scope full > .token)
ls -l .token
grep -q '^wnk_' .token && echo "token saved"
```

Check: `ls -l` shows `-rw-------` and the last line is `token saved`. The command writes only the token to standard output and its messages to standard error. If it exits 1 because no owner exists, go back to step 6.

A `full` token can read and change the ledger. A `read-only` token can read and compare plans but cannot write. Neither can sign in to the browser, change logins, invite people or make tokens. The person can pause or revoke the token in **Settings → Agents**.

## 8. Connect your client

Use the endpoint `http://127.0.0.1:8787/api/v1/mcp` with your port. The read-only endpoint is `/api/v1/mcp/read-only`.

For Claude Code:

```sh
PORT=$(sed -n 's/^WORTHNOOK_HOST_PORT=//p' "$HOME/worthnook/.env")
claude mcp add --transport http --scope user worthnook "http://127.0.0.1:$PORT/api/v1/mcp" --header "Authorization: Bearer $(cat "$HOME/worthnook/.token")"
claude mcp get worthnook
```

Check: the output shows `Status: ✔ Connected` and `Authorization: [REDACTED]`. Claude Code keeps the token in its own configuration file on this machine.

For Codex, the token comes from the `WORTHNOOK_TOKEN` environment variable:

```sh
PORT=$(sed -n 's/^WORTHNOOK_HOST_PORT=//p' "$HOME/worthnook/.env")
codex mcp add worthnook --url "http://127.0.0.1:$PORT/api/v1/mcp" --bearer-token-env-var WORTHNOOK_TOKEN
```

Ask the person before you edit their shell profile. With their permission, add this line to `~/.zshrc` or `~/.bashrc`. It reads the file at shell start, so the profile never holds the token:

```sh
export WORTHNOOK_TOKEN="$(cat "$HOME/worthnook/.token")"
```

Check: `codex mcp list` shows `worthnook`.

For another client, add a Streamable HTTP MCP server with the endpoint above and the header `Authorization: Bearer <token>`. If the client needs the person to paste the token, copy it to their clipboard without printing it: `pbcopy < ~/worthnook/.token` on macOS, or `wl-copy < ~/worthnook/.token` or `xclip -selection clipboard < ~/worthnook/.token` on Linux.

Many clients load a new MCP server only when they restart. Do not wait for a restart. Do step 9 over HTTP with the same token now. The [MCP guide](https://github.com/mr-karan/worthnook/blob/main/server/MCP.md) lists the tools for later sessions.

## 9. Set up the first budget

Every request in this step uses the same helper. It sends the token on standard input, so the token never appears in the command line or the output:

```sh
PORT=$(sed -n 's/^WORTHNOOK_HOST_PORT=//p' "$HOME/worthnook/.env")
wn() { printf 'Authorization: Bearer %s\n' "$(cat "$HOME/worthnook/.token")" | curl -sS --fail-with-body -H @- "$@"; }
wn "http://127.0.0.1:$PORT/api/v1/bootstrap"
```

Check: the response has `settings.currencyCode`, `settings.minorDigits`, `today` and `month`. On a new installation, `accounts`, `categoryGroups` and `categories` are empty arrays. If they are not empty, someone already started. Show the person what exists and use the existing `id` values instead of creating duplicates.

### Interview

Ask a few questions at a time, in plain words:

1. **Accounts.** The name, the type (checking, savings, credit card or cash) and the balance today. For a credit card, the amount owed today.
2. **Bills.** The name, the amount, the next due date, how often it repeats (weekly, monthly, quarterly or yearly) and the account that pays it. A regular salary can go here too.
3. **Everyday spending.** Categories such as groceries, eating out or transport, with a monthly amount for each.
4. **Money they invest every month,** such as a fund contribution. The amount, the date and the account.
5. **One thing they save for.** The amount and the date they want it by.

Do not ask for transaction history, account numbers or passwords.

### Propose one plan

Show the whole plan in one message, with amounts in their currency. Group the categories, give each bill its category and account, and state how much each category gets this month. State **Ready to Assign** after the plan. It equals the total of checking, savings and cash balances minus the total of the assignments. Card debt does not change it. Keep it at zero or above. Ask the person to approve the plan or change it. Revise until they approve.

Use these rules for the amounts:

- **Assign only money they have today.** Do not count a salary that has not arrived.
- **Fund first what falls due before the next income.** Then add everyday spending. Money left in a category carries over to the next month, so you can fund next month's bills now.
- **A bill that varies.** Use the usual amount.
- **A date goal.** Divide the amount still needed by the number of months left, and count this month.
- **Money already owed on a card.** Leave that much in Ready to Assign for now. You set it aside after the first write, in [Card debt](#card-debt).

### Write it once

After the person approves, write the body to a file with a fresh UUID. The UUID identifies this one request:

```sh
cd "$HOME/worthnook"
(uuidgen 2>/dev/null || cat /proc/sys/kernel/random/uuid) | tr 'A-Z' 'a-z'
```

Put the printed UUID in `id`. This example is for a EUR ledger, where `minorDigits` is 2. The person has €2,450 in a bank account and owes €380 on a card. Rent is €950 on the 1st, the phone plan is €25 on the 15th, groceries get €400 a month, and they save €1,200 for a trip by July:

```json
{
  "id": "0b6f2f6e-3f7a-4c39-9a52-6d1c2b8e4f10",
  "accounts": [
    { "key": "bank", "name": "Main bank", "kind": "checking", "openingBalanceCents": 245000 },
    { "key": "card", "name": "Visa card", "kind": "credit_card", "openingBalanceCents": -38000 }
  ],
  "categoryGroups": [
    { "key": "bills", "name": "Bills" },
    { "key": "everyday", "name": "Everyday" },
    { "key": "saving", "name": "Saving" }
  ],
  "categories": [
    { "key": "rent", "groupKey": "bills", "name": "Rent",
      "target": { "kind": "monthly", "behavior": "set_aside", "amountCents": 95000, "dueDay": 1 } },
    { "key": "phone", "groupKey": "bills", "name": "Phone",
      "target": { "kind": "monthly", "behavior": "set_aside", "amountCents": 2500, "dueDay": 15 } },
    { "key": "groceries", "groupKey": "everyday", "name": "Groceries",
      "target": { "kind": "monthly", "behavior": "refill", "amountCents": 40000, "dueDay": null } },
    { "key": "trip", "groupKey": "saving", "name": "Summer trip",
      "target": { "kind": "by_date", "amountCents": 120000, "dueDate": "2027-07-01", "repeatMonths": null } }
  ],
  "assignments": [
    { "categoryKey": "rent", "assignedCents": 95000 },
    { "categoryKey": "phone", "assignedCents": 2500 },
    { "categoryKey": "groceries", "assignedCents": 40000 }
  ],
  "bills": [
    { "key": "rent", "name": "Rent", "accountKey": "bank", "categoryKey": "rent",
      "amountCents": -95000, "cadence": "monthly", "nextDueDate": "2027-01-01" },
    { "key": "phone", "name": "Phone plan", "accountKey": "bank", "categoryKey": "phone",
      "amountCents": -2500, "cadence": "monthly", "nextDueDate": "2027-01-15" },
    { "key": "salary", "name": "Salary", "accountKey": "bank",
      "amountCents": 310000, "cadence": "monthly", "nextDueDate": "2027-01-01" }
  ]
}
```

Field rules:

- `key` values are your own labels. They must be unique within each list. `groupKey`, `categoryKey` and `accountKey` link rows in the same request.
- A category group can have `"isInvesting": true`. Use it for a group of monthly investments, so that they show as Invested and not as spending. Give each investment a category in that group and a bill. A group for income categories has `"isIncome": true`. A group cannot have both.
- Account `kind` is `checking`, `savings`, `credit_card` or `cash`.
- Bill `cadence` is `weekly`, `monthly`, `quarterly` or `yearly`. `nextDueDate` is the next date it falls due, as `YYYY-MM-DD`. A bill without `categoryKey`, such as the salary, is expected income or an uncategorized payment. `accountKey` can be a credit card if the card pays the bill.
- A target `kind` is `monthly` (with `dueDay` 1 to 31 or `null`), `weekly` (with `weekday` 0 to 6, Sunday is 0) or `by_date` (with `dueDate` and `repeatMonths`, or `null` for one time). `behavior` is `set_aside` for a fixed amount each month and `refill` to top up to the amount.
- Omit `month` to use the current budget month. Add `"settings": {"salaryDay": 25}` only if the person wants each budget month to start on that day (1 to 28).
- Unknown fields are rejected with 400.

Save the body as `first-budget.json` with mode 0600, because it holds the person's balances. Send it once:

```sh
PORT=$(sed -n 's/^WORTHNOOK_HOST_PORT=//p' "$HOME/worthnook/.env")
wn() { printf 'Authorization: Bearer %s\n' "$(cat "$HOME/worthnook/.token")" | curl -sS --fail-with-body -H @- "$@"; }
cd "$HOME/worthnook" && chmod 600 first-budget.json
wn -H 'Content-Type: application/json' --data-binary @first-budget.json "http://127.0.0.1:$PORT/api/v1/bootstrap/apply"
```

Check: the response has `ids` with a UUID for each key and a fresh `bootstrap`. `bootstrap.budget.readyToAssign` is zero or above and each account in `bootstrap.accounts` shows the balance the person gave. Tell the person their budget is on screen now. The open browser tab updates on its own.

If the reply is lost:

- **No response, a timeout or a 5xx status.** Send the same file again, with the same UUID and the same bytes. If the first request was saved, the server returns the same `ids` and writes nothing new.
- **409 `bootstrap_conflict`.** A request with this UUID was already saved with a different body. Do not send anything else. Read `GET /api/v1/bootstrap` and compare it with the plan.
- **400 `validation_failed` or 422 `projection_invalid`.** Nothing was saved. Read `error` and `issues`, fix the body, generate a new UUID and send it once.

After the write succeeds, delete `first-budget.json`.

### Card debt

Skip this part if the person owes nothing on a card. Worthnook makes one category for each credit card, in the group **Credit card payments**. Set aside the money for the debt in that category. Find its `id` and the `month` with:

```sh
PORT=$(sed -n 's/^WORTHNOOK_HOST_PORT=//p' "$HOME/worthnook/.env")
wn() { printf 'Authorization: Bearer %s\n' "$(cat "$HOME/worthnook/.token")" | curl -sS --fail-with-body -H @- "$@"; }
wn "http://127.0.0.1:$PORT/api/v1/budget/snapshot"
```

The card's category has `"isCreditCardPayment": true`. Assign the amount owed, or the part the person approved, as a positive number:

```sh
PORT=$(sed -n 's/^WORTHNOOK_HOST_PORT=//p' "$HOME/worthnook/.env")
wn() { printf 'Authorization: Bearer %s\n' "$(cat "$HOME/worthnook/.token")" | curl -sS --fail-with-body -H @- "$@"; }
wn -H 'Content-Type: application/json' -d '{"categoryId":"CATEGORY_ID","month":"2026-12","assignedCents":38000}' "http://127.0.0.1:$PORT/api/v1/budget/assign"
```

Check: `readyToAssign` in the response went down by that amount and is zero or above.

## 10. Finish

Tell the person, in a short message:

- **What exists.** The `worthnook` container, the `worthnook-data` volume with the ledger and its daily backups, and `~/worthnook` with `docker-compose.yml`, `.env` and `.token`.
- **Where it is.** `http://localhost:8787` on this machine. A phone needs HTTPS. See [Remote server](#remote-server).
- **How to pause you.** In **Settings → Agents**, **Pause** stops your token until they resume it. **Revoke** ends it for good. If they want you to only read, revoke the full token and you will make a `read-only` one.
- **How to back up.** Copy a backup off the machine:

```sh
cd ~/worthnook
docker compose exec -T worthnook bun run db:backup -- --output-dir /data/backups
docker compose cp worthnook:/data/backups ./worthnook-backups
```

- **How to update.** Back up first and read the [release notes](https://github.com/mr-karan/worthnook/releases). Then fetch the new Compose file and restart:

```sh
cd ~/worthnook
curl -fsSLO https://github.com/mr-karan/worthnook/releases/latest/download/docker-compose.yml
docker compose pull && docker compose up -d --wait
```

- **How to remove it.** `docker compose down` in `~/worthnook` removes the container and keeps the data. Deleting the data means removing the `worthnook-data` volume. Tell them it is their decision and their command to run. You never run it.

## Remote server

The Compose file listens on `127.0.0.1` only. Pick one way in.

**SSH tunnel.** This is enough for one person. On their own computer they run:

```sh
ssh -N -L 8787:127.0.0.1:8787 user@server
```

They open `http://localhost:8787` while the tunnel runs. Passkeys work there. An agent on their computer can use `http://127.0.0.1:8787/api/v1/mcp` while the tunnel is open. To create its token from that computer, run the token command over SSH and keep the file local:

```sh
(umask 077; ssh user@server 'cd ~/worthnook && docker compose exec -T worthnook bun run --silent token:create --name "Claude Code" --scope full' > "$HOME/.worthnook-token")
```

**HTTPS.** Phones, the installable app and household members need this. Put a reverse proxy with a certificate in front of `127.0.0.1:8787`, such as Caddy, nginx or Tailscale Serve. Add the public address to `.env` and restart:

```sh
cd ~/worthnook
echo 'WORTHNOOK_PUBLIC_URL=https://budget.example.com' >> .env
docker compose up -d --wait
```

Add `WORTHNOOK_TRUST_PROXY=true` only if the proxy overwrites `X-Forwarded-For`, `X-Forwarded-Host` and `X-Forwarded-Proto`. After you set `WORTHNOOK_PUBLIC_URL`, open Worthnook only at that address. Passkeys and invite links use it, and the server refuses browser writes from any other address. Agents then use `https://budget.example.com/api/v1/mcp`.

## Money

- Amounts are integers in minor units. Multiply the major amount by 10 to the power of `minorDigits` from `GET /api/v1/bootstrap`. For INR, EUR and USD, `minorDigits` is 2, so ₹2,450 is `245000`. For JPY it is 0, so ¥12,000 is `12000`.
- Account `openingBalanceCents` is positive for money the person has and negative for money owed on a card.
- Bill `amountCents` is negative for a payment and positive for income.
- Target `amountCents` and `assignedCents` are positive.
- Dates are `YYYY-MM-DD`. A budget month is `YYYY-MM`.

## Common failures

| Symptom | Fix |
| --- | --- |
| `Cannot connect to the Docker daemon` | Ask the person to start Docker. |
| `permission denied` on `docker.sock` | Tell the person. They may need to join the `docker` group. Do not use `sudo` on your own. |
| `docker compose` is not a command | Compose v2 is missing. Ask the person to install it. |
| `port is already allocated` | Pick a free port with the step 1 check and set `WORTHNOOK_HOST_PORT` in `.env`. |
| `pull access denied` or `manifest unknown` | Tell the person the image could not be downloaded. They can build from source with `git clone https://github.com/mr-karan/worthnook.git`, then `docker compose up -d --build --wait` in that folder. |
| `--wait` fails or the service is `unhealthy` | Read `docker compose logs --tail 50 worthnook`. |
| The logs say `ledger currency is locked` | `.env` changed `WORTHNOOK_DEFAULT_CURRENCY` after the first start. Put back the original value. |
| `token:create` exits 1 | No owner exists yet. Finish step 6. |
| 401 on an API call | The token file is wrong or the token was revoked. Ask the person, then create a new token. |
| 403 `token_paused` | The person paused the token. Ask them to resume it in **Settings → Agents**. |
| 403 `read_only` | A read-only token cannot write. Use a `full` token. |
| The browser shows `Invalid host` or refuses to save | Open Worthnook at the `WORTHNOOK_PUBLIC_URL` address. |
| The passkey option is missing | The page is not on HTTPS or `localhost`. Use the SSH tunnel or HTTPS. |
| The MCP tools do not appear | The client loads servers on start. Ask the person to restart it. HTTP works meanwhile. |
