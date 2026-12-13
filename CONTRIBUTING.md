# Contributing to Worthnook

A purchase should be easy to record once. The amount left in the category, the account balance and the bills still due should agree across the web app, iPhone, HTTP and MCP.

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
| Server, HTTP, MCP, web and shared colors | `just check` and `just build-web` |
| One server test file | `just test-server src/api.test.ts` |
| iPhone | `just ios-test`, `just ios-integration`, `just ios-build` and [simulator walkthrough](ios/RELEASE.md) |
| Landing page and [user guide](website/site/docs/index.html) | Serve `website/site/` as the site root. Check the three dinner choices, guide links and both themes on phone and desktop. |

Add a failing example before changing financial behavior. Check the totals and stored rows after a successful write, a retry and an invalid request. Use synthetic data in reports and screenshots. Describe what you observed and which checks you ran.

## Where changes belong

- [Server](server/README.md) owns calculations and storage. Register each HTTP operation with its strict input schema in [routes](server/src/routes/). The same definition feeds OpenAPI and [MCP](server/MCP.md). Check tool visibility and retry behavior in [the contract tests](server/src/api.test.ts).
- [Web](server/webapp/README.md) owns the color palette. After changing it run `just ios-tokens`. Use `just ios-fixtures` only when changing API fixtures and inspect the resulting diff.
- [iPhone](ios/RELEASE.md) uses the same server. Keep capture results editable until the person saves.
- For schema changes, edit [schema.ts](server/src/db/schema.ts), run `just db-generate` and review the SQL. Test the generated migration on a new database and on a restored copy. Check balances, counts and dates before and after.

Sign off commits with `git commit -s` under the [Developer Certificate of Origin](https://developercertificate.org/). Contributions use [AGPL-3.0-only](LICENSE). See the [code of conduct](CODE_OF_CONDUCT.md) and [security policy](SECURITY.md).
