# Contributing to Worthnook

Read [AGENTS.md](AGENTS.md) before changing financial behavior. It defines the
ledger rules, human verdicts, client boundaries, and migration policy. Keep each
change focused. Update the relevant guide for behavior that users can see.

## Set up and check

Use the component READMEs for installation. Every TypeScript package (server,
web app, CLI, MCP adapter) needs [Bun](https://bun.com) 1.4.2. Install with
`bun install --frozen-lockfile` and run scripts with
`bun run`. The docs site is Fumadocs on Next.js, exported as static files, so it
also needs Node 20.9 or newer, and [uv](https://docs.astral.sh/uv/) runs its
truth checks. Run
`just` recipes from the repository root.

| Task | Command |
| --- | --- |
| Install every package's dependencies | `just setup` |
| Run the API and web client against a seeded dev ledger | `just dev` |
| Reset the dev ledger to fresh seed data | `just dev-seed` |
| Run the API or web client alone | `just server-dev` or `just web-dev` |
| Build the public site (landing and guides), failing on warnings | `just docs-build` |
| Preview the public site at `http://127.0.0.1:8000` | `just docs-serve` (`WORTHNOOK_DOCS_PORT` changes the port) |
| Check all TypeScript packages and generated design tokens | `just check` |
| Build the iPhone app and extensions for the iOS Simulator | `just ios-build` |
| Test the Swift package and iPhone UI on an iOS Simulator | `just ios-test` |
| Run the isolated full iPhone UI suite | `just ios-uitest` |
| Regenerate iPhone design tokens after web token changes | `just ios-tokens` |
| Refresh typed iPhone API fixtures from a seeded server | `just ios-fixtures` |

`just dev` seeds `data/dev/worthnook.db` on first run with 18 months of
invented household data: two earners in Bangalore, salary raises, rent,
bills, a card each, Diwali and a December trip. It serves the web client at
`http://localhost:5173/app/`. The seed creates the users `dev` (Dev) and
`dev2` (Dev 2), who own the fake rows. Log in as either with the placeholder
password `devpassword`; `just dev` prints the same line. `just dev-seed` sets
that password on this fake ledger only. On its first run `just dev` makes a
read-write API key for `dev` in `data/dev/api-key` and prints that path. The
CLI and MCP adapter act as `dev` with it: set
`WORTHNOOK_API_KEY="$(cat data/dev/api-key)"`. The dev server requires a login
or a key, and listens on loopback only. A dev ledger
seeded before users existed has no `dev` user: run `just dev-seed` once. The
data is
generated deterministically, so the charts look the same on every machine.
Set `WORTHNOOK_DEV_API_PORT` or `WORTHNOOK_DEV_WEB_PORT` to change ports.

`just check` runs typechecks and tests for the server, web app, CLI, and MCP
adapter. It checks the generated design tokens. The iOS recipes require Xcode
and an installed iOS Simulator; they build for `generic/platform=iOS Simulator`. `just check` is the gate.
Run `just docs-build` for the public site.

## Test the behavior

1. Reproduce a reported defect before changing it.
2. Exercise the changed route, command, or UI on a running server or device.
   Compilation alone does not prove the behavior.
3. Add a regression test when it can catch a plausible consumer-visible error.
   Check money rules, review transitions, strict request parsing, and write
   boundaries where relevant.
4. Do not add tests for source wording, copies, mocks that echo arguments, or
   code that only forwards a request. Use a throwaway smoke script instead.
5. Update docs and changelog text for a permanent user-visible change.

See [server setup](server/README.md), [CLI setup](cli/README.md),
and [MCP setup](mcp/README.md).

## Database migrations

`server/drizzle/0000` is the baseline of 2026-10-16. A database from before it
cannot be upgraded. From the baseline onward, never edit a migration or its
snapshot once a database someone keeps has run it: an edit changes fresh
installs but not existing databases.

1. Change `server/src/db/schema.ts`.
2. Run `just db-generate`. Review the generated SQL.
3. Commit the new numbered SQL file, its snapshot, and the journal entry.
   Do not write or number these files by hand.
4. Copy a backup of a database that already ran the previous migrations.
   Run `just db-migrate` against that copy. Check the changed columns with
   `PRAGMA table_info`. A fresh-database test does not verify an upgrade.

Back up data before any reset. Local data is under gitignored `data/`.
See [backup and restore](website/content/docs/backup-restore.mdx).

## Commits and licensing

Sign off commits under the [Developer Certificate of Origin](https://developercertificate.org/)
with `git commit -s`. Worthnook is AGPL-3.0-only, and contributions are
accepted under the same licence. Third-party files keep their own licences;
the README lists them.

## Maintainer releases

Before tagging, update `server/package.json` and finalize the matching
changelog section. Run `just check` and `just docs-build`. Publish the public
amd64 and arm64 image to `ghcr.io/mr-karan/worthnook`, tagged with the version
and `latest`, with `just image-release`. `just image-publish` pushes an amd64
image tagged with the commit to the maintainer's own registry. Publishing is
not a deployment. Read the
[upgrade guide](website/content/docs/upgrades.mdx) before replacing a running
server. The iPhone app has no TestFlight or App Store release yet.
