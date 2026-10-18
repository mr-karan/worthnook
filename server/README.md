# Worthnook server

The Hono server owns the SQLite ledger, financial rules, and the shared
bank-message captures. Every client writes through its REST API. It runs on
Bun and uses Drizzle over Bun's synchronous `bun:sqlite`.

## Develop

Use Bun 1.4.3. Bun is the package manager and the runtime. There is no Node
step. From `server/`:

```bash
cp .env.example .env
bun install --frozen-lockfile
bun run dev
```

`bun run dev`, `start`, `db:seed`, `eval` and the `user:*` commands read
`server/.env`. `bunfig.toml` turns off Bun's own `.env` loading, so tests and
the `db:*` maintenance commands never read it.

The default listener is `127.0.0.1:8787`. Startup applies pending migrations.
Open `/api/v1/health` to check the server. The web app has its own
[development server](webapp/README.md). For a persistent installation and
backups, use [self-hosting](../website/content/docs/self-hosting.mdx).

| Task | Command from the repository root |
| --- | --- |
| Start with reload | `just server-dev` |
| Check server, web app, CLI, MCP, and design tokens | `just check` |
| Generate a migration after changing `src/db/schema.ts` | `just db-generate` |
| Apply migrations to the configured database | `just db-migrate` |

`drizzle/0000` is the baseline of 2026-10-16; a database from before it cannot
be upgraded. Never edit a migration that a kept database has run. Generate a
new one and verify it against an upgraded copy of an existing database. See
[contributing](../CONTRIBUTING.md#database-migrations).

## Authentication

A request authenticates as a **user**. A user has a username, a display name,
a password and a role. Admins and members have the same ledger rights: log in,
change the ledger and make API keys. Only an admin manages household logins.
Stored rows (account owners, `capturedBy`) name users by id.

The API needs a credential when `WORTHNOOK_REQUIRE_AUTH` is true, which is
the default on a bind address other than loopback. Otherwise the server is
open, which suits only a loopback first run. An open server still checks a key that a request sends:
the key acts as its user with its scopes, and an invalid key gets 401.
A credential is one of:

- a browser session from `POST /api/v1/auth/login`;
- a user's API key in the `x-api-key` header.

`/mcp` takes one `Authorization: Bearer` value: a user's API key, or an OAuth
access token (prefix `wnat_`) issued for that exact resource. The REST API
never accepts an OAuth token; `/mcp` carries it to each inner REST call and
checks it again there, against the same route scopes as a key.

OAuth uses better-auth's OAuth Provider plugin and is on whenever browser login
is on. The issuer is `WORTHNOOK_PUBLIC_URL`. The public OAuth paths are
`/.well-known/oauth-protected-resource[/mcp]`,
`/.well-known/oauth-authorization-server`, `GET /oauth2/authorize`, and
`POST /oauth2/token`, `/oauth2/register` and `/oauth2/revoke`. Every other
library path is unreachable. Registration accepts public or client-secret
clients with https or loopback callbacks, code and refresh grants only, and
refuses keys, key URLs and back-channel URLs. Clients named by an HTTPS client
ID metadata document are fetched with `@better-auth/cimd`'s pinned-address
Node transport. The consent and Connections routes under `/api/v1/oauth/` take
only a browser session.

### User and key administration

On an empty install, opening `/app/` shows the first-admin registration form.
The first completed registration closes setup. Keep the instance private until
this is complete. Admins manage further logins in **Settings > People**. Each user creates
their own API keys in **Settings > API keys**. The host commands below are for
recovery and automation. There is no sign-up, invitation or email. Run the
commands from `server/`. In
Docker, prefix `docker exec -i worthnook`; in Compose,
`docker compose exec -T worthnook`. Add `-t` only for the typed password prompt.

**Every user has a username; a user logs in once it has a password.**
`user:list` shows each user's username, name, key count, login status and id.
The status is `ok` or `login blocked: no password`. Every command names its
user with `--username`.

Recovery and automation:

```bash
bun run user:list
# Add an admin. It asks for the password twice with echo off.
bun run user:add -- --username alex --name "Alex"
# Set the password: typed at a prompt,
bun run user:passwd -- --username alex
# or as one line on stdin, for automation.
pass show worthnook/alex | bun run user:passwd -- --username alex --password-stdin
# Make an API key for a client. Only the key goes to stdout, so send it to a private file.
mkdir -p "$HOME/.config/worthnook"
chmod 700 "$HOME/.config/worthnook"
touch "$HOME/.config/worthnook/api-key"
chmod 600 "$HOME/.config/worthnook/api-key"
(umask 077 && bun run user:key -- --username alex --name cli --scopes read,write > "$HOME/.config/worthnook/api-key")
bun run user:keys -- --username alex
bun run user:key-revoke -- --id <key id>
```

Other changes: `user:rename -- --username alex --to alex.k --name "Alex K"`
changes the username, the display name or both. Sessions and keys survive a
rename, because they belong to the user id.

A username has 3 to 32 characters from `a-z`, `0-9`, `.`, `_` and `-`, is
stored lowercase and matches in any letter case. No two users share one.
better-auth's username plugin applies these rules on every create and rename.

Passwords need 8 to 128 characters. Without `--password-stdin`, `user:add`
and `user:passwd` ask twice with echo off on a terminal and refuse a pipe.
With it they read stdin once to its end, drop one trailing newline, and
refuse more than one line and a terminal. No flag or environment variable
carries a password, and no command prints one. Keep the password out of shell
history: read it from a password manager or a file, not a literal in the
command. Setting a password writes the new argon2id hash (m=19456 KiB, t=2,
p=1) with `Bun.password` and then ends every session of that user. Hashes
written by the earlier Node server use the same PHC format and still verify.
A login that proved the old password while the reset ran gets no session.

`user:key` makes the key through the same function and schema as
`POST /api/v1/keys`: `--scopes` is `read`, `write` or `read,write`, and
`--expires-days` is 1 to 365 (none means no expiry). The key acts only as its
user. It prints the secret once, on stdout, and every message on stderr, so
redirecting stdout to a file captures exactly the key. `user:keys` lists
a user's keys without secrets, and `user:key-revoke` revokes one by key id.

Over SSH, run the command through a POSIX shell, because a remote login shell
(often zsh) may treat quoting and globs differently:
`ssh host 'cd <server dir> && bun run user:list'`, or send a script with
`ssh host bash -s < steps.sh`. For the container, pipe the password through
SSH: `pass show worthnook/alex | ssh host 'docker exec -i worthnook bun run user:passwd -- --username alex --password-stdin'`.

### API keys

Every client other than a browser or the iPhone app (a script, the CLI)
sends an API key in `x-api-key`. The iPhone app signs in and holds a session. An MCP host sends the same key as a Bearer token to
`/mcp`. Keys come from better-auth's API Key plugin: it
stores only a hash, shows the secret (`wn_...`) once, and handles expiry,
revocation and last use. **A key belongs to the user who made it and acts as
that user.** Its scopes are a closed set:

| Scope | Grants |
| --- | --- |
| `read` | Every `GET` route except `GET /api/v1/keys`. |
| `write` | Every change: transactions, card-payment conversion, capture ingest, confirm and dismiss, accounts, budgets, rules, statement reconcile and confirm, AI drafts, and key management. |

A `write` key is trusted like the person who owns it. Nothing on the server
stops it from converting a row into a transfer, overriding the reconcile lock
with `force`, or booking a reconciliation adjustment. Keeping an agent from
judging is the MCP tool catalog's rule (`src/mcp/catalog.ts`): it has no
conversion tool, never sends `force`, and books every row with `origin: "mcp"`.
Give a client `read,write` unless it only reads.
A key made with a retired scope (`capture`, `judge` or `admin`) reads as
`write`.

| Key route | Use |
| --- | --- |
| `GET /api/v1/keys` | The caller's keys: `id`, `name`, `scopes`, `createdAt`, `lastUsedAt`, `expiresAt` (epoch ms or null), `revoked`. Never a secret. |
| `POST /api/v1/keys` | `{"name", "scopes", "expiresInDays"?}` (name 1 to 64 characters, 1 to 365 days, none means no expiry). 201 `{ key, secret }`. |
| `DELETE /api/v1/keys/{id}` | Revokes one of the caller's own keys. 404 for any other id. |

A session or a `write` key may call these routes. There is no owner field: a
key is always the requesting user's, and a key can give only scopes its maker
holds. A keyless request to an open server acts as no user, so it gets 403
`user_required` here. On
the host, `bun run user:key` makes a key for any user without a session (see
above). To rotate, create the new key, move the client to it, then revoke the old one.
The plugin deletes an expired key.

The route-to-scope map is `src/auth/scopes.ts`. A route missing from it is
refused for keys, and `src/auth/scopes.test.ts` fails when a registered route
has no entry.

A missing, unknown, expired or revoked credential is 401 `unauthorized`. A
valid key without the needed scope is 403 `insufficient_scope`, with
`requiredScope` naming it. Revocation applies on the next request.

### Web login

The browser does not use an API key. A person logs in with a username and a
password, and the server answers with a session cookie.

- **Sessions** are [better-auth](https://www.better-auth.com/) sessions in
  the server's SQLite file. The cookie is `HttpOnly`, `SameSite=Strict`,
  `Path=/`, and `Secure` with a `__Secure-` name prefix unless the web
  origin is plain-http loopback. It lasts 30 days from its last use. Log out
  ends one session; **Log out everywhere** in Settings ends all of that
  user's sessions. The cookie secret is `session-secret` in
  `WORTHNOOK_DATA_DIR`, created at first start with mode 0600. Delete it to
  log everybody out at the next start.
- **A session is one user.** It has every scope and acts only as that user.
- **Cross-site writes are refused** by Hono's `csrf()` middleware on every
  cookie-authenticated `POST`, `PUT`, `PATCH` or `DELETE`, and on login and
  logout. A request with a form content type (`text/plain`,
  `application/x-www-form-urlencoded`, `multipart/form-data`, or none) must
  carry `Sec-Fetch-Site: same-origin` or an `Origin` in the trusted list;
  anything else is 403 `cross_site_request`. A JSON request needs a CORS
  preflight, which never lets another origin send the cookie, and
  `SameSite=Strict` keeps the cookie off cross-site requests besides.
  better-auth's own `trustedOrigins` check also covers cookie-carrying login
  and logout. One exception: a logout with no `Origin`, no
  `Sec-Fetch-Site: cross-site` and a live session cookie ends that session
  without the origin checks, so a client that is not a browser can log out.
  A forced logout can only end a session, and a browser sends `Origin` on
  every cross-site `POST`.
- **Set `WORTHNOOK_PUBLIC_URL`** to the address people open, such as
  `https://money.example.org`. It is the only trusted origin. It must be
  https unless its host is `localhost` or `127.0.0.1`. When it is unset, a
  loopback server trusts `http://localhost:<port>` and
  `http://127.0.0.1:<port>`, and a reachable server trusts nothing, so
  browser login is refused (403 `origin_refused`) until it is set.
- **Login is rate-limited** to 5 attempts a minute per client address (429
  `rate_limited` with `Retry-After`). The address is the socket peer, or
  `X-Forwarded-For` only with `WORTHNOOK_TRUST_PROXY=true`. A wrong password,
  an unknown username and a user with no password get the same 401
  `invalid_credentials` after the same argon2 work.

| Login route | Use |
| --- | --- |
| `GET /api/v1/auth/status` | Public. `{ "loginEnabled", "setupRequired" }`: `loginEnabled` is true when browser login is on and at least one user has a password, and `setupRequired` is true while no user exists. |
| `POST /api/v1/auth/setup` | Public. `{ "username", "name", "password" }`; creates the first admin. 409 `setup_complete` once any user exists. |
| `POST /api/v1/auth/login` | Public. `{ "username", "password" }`; sets the cookie and returns `{ "user": { "id", "name", "username" } }`. |
| `POST /api/v1/auth/logout` | Public. Ends this browser's session. |
| `POST /api/v1/auth/logout-everywhere` | Session only. Ends every session of this user. |
| `GET /api/v1/users/me` | `{ "user": { "id", "name", "username" } }` for the session or key. 401 with neither; 403 `user_required` for a key with no user. |
| `PUT /api/v1/users/me/password` | Session only. Checks the current password, sets the new one and ends the user's other sessions. API keys keep working. |

`GET /api/v1/users` returns `{ "users": [{ "id", "name", "username" }],
"currencyCode", "minorDigits", "currencies": [{ "code", "minorDigits" }],
"timezone", "aiEnabled" }`, oldest user first. `currencyCode` is the plan
currency; `currencies` lists every currency the ledger holds with its frozen
decimal scale. `GET /api/v1/currencies/{code}` returns the scale a currency has,
or would get on first use, without writing anything.

The library's other endpoints (sign-up, password reset, user update, API key
management) are not routed at all: the server calls them in-process.

| Public path | Use |
| --- | --- |
| `/api/v1/health` | Health and build identity. |
| `/api/v1/openapi.json` | Generated request and response contract. |
| `/api/v1/docs` | Interactive API reference. |
| `/api/v1/auth/status`, `/login`, `/logout`, `/setup` | Reach the login or first-admin screen before a session exists. |
| `/.well-known/*`, `/oauth2/*` | OAuth discovery and token protocol for `/mcp`. |
| Static web assets | Load the browser shell before login. |

Do not mistake public web assets for public API data. The
[API guide](../website/content/docs/api.mdx) covers authentication, errors, and key
routes. JSON bodies and routes that accept GET query parameters reject
unknown fields with HTTP 400. Malformed JSON bodies return `invalid_json`.
The generated OpenAPI document describes accepted fields and response shapes.

## Bank messages

`POST /api/v1/sms/ingest` stores bank-message evidence before calling the model.
Both phones share the same `sms_captures`, keyed by a content hash, so one
message is one capture. When the model reads it and it names one account, the
server books it as a cleared `sms` row (`confirmed`), or links it to the row
that already records it (`linked`): the same bank reference, or the same payee
and amount within two days. A model outage leaves the capture `pending`. A
message the server cannot book (no unique account, an amount or direction the
text contradicts, a parse failure) is `unreadable` with `parseError` and its
draft. `GET /api/v1/captures?status=pending&status=unreadable` lists them, and
`POST /api/v1/captures/{id}/confirm` books one from the fields a person sends.
Deleting a booked row keeps its capture, so a re-sent message does not book
again. OTPs and other non-transaction messages are not stored.

A row that reads like a card payment carries `cardPayment` on
`GET /api/v1/transactions/{id}`. `POST /api/v1/transactions/{id}/convert-to-transfer`
with `{ "counterpartAccountId" }` makes it one leg of a transfer.

## Optional AI

Draft AI routes return 503 unless a nonempty model key resolves. A local
Ollama URL alone does not enable them. `WORTHNOOK_MODEL_API_KEY` takes priority;
ambient provider keys are ignored unless
`WORTHNOOK_ALLOW_AMBIENT_MODEL_KEYS=true`. See
[AI setup](../website/content/docs/ai.mdx) and the
[environment example](.env.example).

The web client's assistant panel (⌘J) uses the same model through
`POST /api/v1/assistant/chat`, a session-only streaming route. Its tools are
the built-in MCP catalog's: reads run at once as the logged-in person, and a
dictated write runs only after the person approves it in the panel. No tool
converts a stored row or reconciles. The server stores no conversation, and logs route, model,
timing and tool names only.

`POST /api/v1/ai/transcribe` accepts `{"audioBase64":"…","format":"m4a"}`
(m4a or wav, at most 4 MiB and 60 seconds) and returns `{"transcript":"…"}`.
It needs `WORTHNOOK_TRANSCRIBE_API_KEY` as well as the model key, and answers
503 `transcription_unavailable` without it. The server forwards the audio once
with payee and category names as vocabulary and keeps neither audio nor text.

`POST /api/v1/ai/category-suggestions` accepts
`{"transactionIds":["transaction-id"]}` (1 to 50 existing IDs) and returns
`{"suggestions":[{"transactionId":"transaction-id","categoryId":null,"source":"none","confidence":0,"confidenceLevel":"low","reason":"No grounded category suggestion."}]}`.
Server rules, learned payee rules, the merchant dictionary and payee history
take precedence over a single batched model call for unresolved ordinary rows.
Transfers, reconciliation rows and already categorised rows are not sent to
the model. Suggestions do not edit the ledger; a person applies a
category through the transaction PATCH endpoint.

For Log expense sentence drafts, `POST /api/v1/transactions` accepts an optional
`categoryHintId` from the parser. It applies matching server rules and payee
history first, using the transaction's account, amount and date. A valid hint
fills the category only when those sources have no answer. A person's explicit
`categoryId` still wins. Statement confirmation likewise checks the merchant
dictionary after a unique category hint and before payee history.

`POST /api/v1/ai/rule-proposals` accepts `{ "lookbackDays": 90, "limit": 10 }`
(defaults; allowed ranges are 30–365 days and 1–20 proposals). It reads
categorised transactions in that date window and suggests rules for
repeated payee descriptors not already covered by an enabled category rule.
The response contains proposals with server-calculated match counts, category
shares and up to three example payees. It changes nothing: review a proposal,
then send its `rule` object to `POST /api/v1/rules` to accept it.
