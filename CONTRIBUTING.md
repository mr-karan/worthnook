# Contributing to Worthnook

A purchase should be easy to record once. The amount left in the category, the account balance and the bills still due should agree across the web PWA, HTTP and MCP.

## Run locally

Use [Bun](https://bun.com) 1.4.3 (the CI version) and [just](https://just.systems/).

```sh
just setup
just dev
```

Open [localhost:5173/app/](http://localhost:5173/app/). The terminal prints a sample login. This starts Vite and the API against 12 months of fictional data in `data/dev/worthnook.db`. Only run `just dev-seed` if you want to replace that disposable database.

## Check a change

| Area | What to run |
| --- | --- |
| Server, HTTP, MCP and web | `just check` and `just build-web` |
| Phone app | `just check-mobile`, and `just test-phone` on a Mac with a booted simulator. See [its README](mobile/README.md). |
| One server test file | `just test-server src/api.test.ts` |
| Look and feel of the web app | `bun run plumber` in `server/webapp`, which `just check` includes. It fails on a color, size or spacing that is not a token, and on a page that restyles a shared component. Fix the cause. If the finding is wrong, record why: `bunx plumber ledger accept --rule RULE --site FILE:LINE --why "REASON"`. To see what it finds in a running page, start the web client with `PLUMBER_OVERLAY=1`. |
| [Docs](website/docs/) and `llms.txt` | Edit the Markdown in `website/docs`, run `just docs` and commit the pages it writes to `website/site/docs`. `bun website/check.ts` fails when they differ. |
| Landing page and [install.md](website/site/install.md) | Run `bun website/check.ts` for links, anchors and asset versions. Serve `website/site/` as the site root with any static server and check every clip and both themes on phone and desktop. Bump the `?v=` query on changed CSS and JS, then run `just docs`, because the docs pages share `app.js`, `clips.js` and `clips.css`. |

If you change a route that [install.md](website/site/install.md) calls, run its example request against a scratch server. Retake the site recordings with `just capture-site`.

Add a failing example before changing financial behavior. Check the totals and stored rows after a successful write, a retry and an invalid request. Use synthetic data in reports and screenshots. Describe what you observed and which checks you ran.

## Where changes belong

- [Server](server/README.md) owns calculations and storage. Register each HTTP operation with its strict input schema in [routes](server/src/routes/). The same definition feeds OpenAPI and [MCP](server/MCP.md). Check tool visibility and retry behavior in [the contract tests](server/src/api.test.ts).
- [Web](server/webapp/README.md) owns the color palette and installable PWA.
- [Phone app](mobile/README.md) shows the server's figures and sends changes to it.
- For schema changes, edit [schema.ts](server/src/db/schema.ts), run `just db-generate` and review the SQL. Test the generated migration on a new database and on a restored copy. Check balances, counts and dates before and after.

Sign off commits with `git commit -s` under the [Developer Certificate of Origin](https://developercertificate.org/). Contributions use [AGPL-3.0-only](LICENSE). See the [code of conduct](CODE_OF_CONDUCT.md) and [security policy](SECURITY.md).
