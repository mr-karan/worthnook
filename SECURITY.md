# Security policy

Report security issues through a [private GitHub advisory](https://github.com/worthnook/worthnook/security/advisories/new). Include the component, release or commit, a minimal reproduction with fictional data and the impact. Leave passwords, recovery codes, session and API tokens, real transactions and database files out of the report. Coordinate disclosure privately.

Security fixes target the latest release. Development on the default branch is best effort. There is no scheduled backport process.

## Operating a private instance

- Keep the server private until setup finishes. The first completed setup claims the owner in one transaction, so whoever reaches an unclaimed server first owns it. Compose listens on `127.0.0.1` only.
- Use HTTPS for every remote connection. Behind a reverse proxy, set `WORTHNOOK_PUBLIC_URL` to the public address. Set `WORTHNOOK_TRUST_PROXY=true` only when the proxy overwrites `X-Forwarded-For`, `X-Forwarded-Host` and `X-Forwarded-Proto`. Browser writes from any other origin are refused.
- Protect the SQLite volume and every backup. Both contain financial data. Rehearse [restoring a backup](server/README.md#backups) on a separate path.

## People and sign-in

- Owners invite people with links that expire after 1 to 30 days and work once. The token follows `#` in the address, so it stays out of server and proxy logs. Revoke an invitation you no longer need. Members can read and change the whole ledger. Owners also manage people and API tokens, and only owners change the month start, timezone and currency.
- People sign in with a passkey, a password or a one-time recovery code. Passkeys need HTTPS or `localhost`. Store recovery codes offline. An owner who loses every method can set a new password on the host with `docker compose exec worthnook bun run user:passwd`.
- An owner can create a password reset link for a member, never for another owner. It works once, for one hour, a new link or a changed password cancels it, and using it ends that member's sessions. It also removes their passkeys, replaces their recovery codes and logs nobody in. The token follows `#` in the address, so it stays out of server and proxy logs. Anyone who holds the link can use it, so send it privately.
- Everyone can list and sign out their own sessions in **Settings → Security**.
- Entries record the person who logged them. Apps can't read people's names. API tokens can.
- Browser sessions use the HttpOnly `worthnook_session` cookie. Worthnook stores only SHA-256 hashes of session tokens, API tokens, invitations, reset links and recovery codes.

## Agents and integrations

- Give each integration its own API token, `read-only` or `full`. Choose read-only unless it must write. Worthnook shows a token once. API tokens cannot reach sign-in, people or token administration.
- Pause or revoke a token in **Settings → Agents**. A paused token returns 403 and a revoked one returns 401. Restoring a backup pauses every restored token.
- [MCP](server/MCP.md) exposes ledger operations to the client you connect. `/api/v1/mcp/read-only` accepts read-only tokens and never writes. `/api/v1/mcp` can change or delete financial data, so turn on confirmation prompts in clients that support them. Tool results mark ledger text as untrusted data.
- Notifications go through the push service of each browser's maker, encrypted for one device. That service sees when a message is sent and its size, not its text. Worthnook only sends to the known services of Google, Apple, Mozilla and Microsoft. The key that signs the messages is in the database and its backups.
- `GET /api/v1/events` tells signed-in clients that the ledger changed. It carries the operation name and no amounts, names or IDs.
- Configuring a model sends relevant ledger context to that provider for expense drafts and Ask. Agents receive the results of the tools they call. Keep private ledger content out of diagnostic logs.

Report unintended disclosure, a token or member doing more than its scope allows, an invitation that works twice or after it expires, accidental duplicate writes, broken financial invariants and changes through read-only interfaces. Only test instances you own or have permission to use.

## Verify a release image

For releases after 0.3.0, copy the `gh attestation verify` command from the [release notes](https://github.com/worthnook/worthnook/releases). Sign in to the [GitHub CLI](https://cli.github.com/manual/gh_auth_login) first. The command checks the image digest against the repository, release workflow and Git tag. If verification fails, stop before you update.

Use the full `image:` line from the same notes to pin the verified digest in Compose. The attached Compose file pins the exact version. The `latest` tag and the matching minor tag, such as `0.3`, move only when the release has the highest version.

To inspect the software bill of materials and build provenance for each architecture, set `IMAGE` to the image reference from the notes, including the digest.

```sh
docker buildx imagetools inspect "$IMAGE" --format '{{json .SBOM}}'
docker buildx imagetools inspect "$IMAGE" --format '{{json .Provenance}}'
```
