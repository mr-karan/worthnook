# Worthnook MCP adapter

Every Worthnook server serves these MCP tools at `/mcp`. A host connects with
a user's API key as a Bearer token and needs no checkout or Bun. Use that
endpoint for a new connection. See [Connect an assistant](../website/content/docs/mcp.mdx)
or the [agent setup prompt](../website/agent-setup/prompt.md).

This directory keeps the stdio adapter for host configurations made before the
endpoint existed. It offers the same tool catalog from `server/src/mcp/`,
stores no ledger, plan, queue, or cache, and does not listen on HTTP. Its
configuration puts the key in the host's environment block, which the
endpoint avoids. The tool boundaries below apply to both transports.

## Install and connect the stdio adapter

The adapter runs from a full checkout of this repository. It is not a
standalone package: `src/main.ts` imports the tool catalog and protocol from
`server/src/mcp/`, so keep `mcp/` and `server/` from the same commit.

Use Bun. From `mcp/`, run `bun install --frozen-lockfile`. Set
`WORTHNOOK_SERVER_URL` to the server root or a URL ending in `/api/v1`. Set
`WORTHNOOK_API_KEY` to an API key when authentication is on. Sign in to the
web client and create a key with scopes `read,write` in **Settings > API
keys**. The key acts as the user who created it. The server trusts a `write`
key like that person, so this adapter is what keeps an agent from judging: it
has no tool that converts or links a stored row, never sends `force`, and books
every row with `origin: "mcp"`.
The adapter checks the public health endpoint and release compatibility at
startup: it accepts a server with the same major and minor version as
`mcp/package.json` (any 0.2.x for adapter 0.2.0) and refuses another. It reports the server build revision on stderr.

For Claude Desktop, add this to `claude_desktop_config.json`. Replace the
paths and credentials with your own. A host may not read your shell `PATH`, so
give the absolute path to `bun` (`which bun`):

```json
{
  "mcpServers": {
    "worthnook": {
      "command": "/absolute/path/to/bun",
      "args": ["/absolute/path/to/worthnook/mcp/src/main.ts"],
      "env": {
        "WORTHNOOK_SERVER_URL": "http://127.0.0.1:8787",
        "WORTHNOOK_API_KEY": "your-read-write-api-key"
      }
    }
  }
}
```

The adapter supports the 2026-07-28 MCP protocol with request metadata and
the 2025-06-18 initialize protocol for older hosts. Both advertise tools and
prompts over newline-delimited JSON-RPC on stdio. The modern result, tool-output,
and caching fields are checked against the official [2026-07-28 tools spec](https://modelcontextprotocol.io/specification/2026-07-28/server/tools), [caching spec](https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/caching), and [basic protocol schema](https://modelcontextprotocol.io/specification/2026-07-28/basic/index). See [the MCP guide](../website/content/docs/mcp.mdx)
for setup and troubleshooting.

## Tool boundaries

| Task | Tools |
| --- | --- |
| Read context and money figures | `get_context`, `search_transactions`, `get_transaction`, `list_payees`, `get_overview`, `get_budget_plan`, `get_standing`, `get_net_position`, `get_spending_report`, `get_spending_trends`, `get_income_expense`, `list_upcoming_bills` |
| Write dictated facts | `record_transaction`, `correct_transaction`, `set_transaction_category`, `set_transaction_tags`, `create_transfer`, `assign_budget`, `move_budget` |
| Work with structured statement rows | `get_statement_schema`, `get_statement_coverage`, `reconcile_statement`, `confirm_statement`, `get_statement_insights`, `reconcile_account` |

Every tool carries a `title` and all five annotations. Reads are read-only
and idempotent. Creates keyed by a caller id (`record_transaction`,
`create_transfer`, `confirm_statement`) and absolute setters are idempotent;
only tools that overwrite stored data are destructive. Every tool sets
`openWorldHint: false`. A connection lists only the tools its scopes reach: a
`read` key or token sees no tool that needs `write`, and a call to one is
refused before any request with what to do next. The stdio adapter cannot see
its key's scopes, so it lists every tool and the server refuses what the key
lacks.

Money in tool arguments is signed integer minor units: negative means money
left the account, positive means money came in. With 2 minor digits, 450
rupees spent is `-45000`. Months are `YYYY-MM` household months.
`get_context` returns the 200 most used payees with `payeeCount`; find a rarer
payee with `search_transactions`.

There is no tool to convert a card payment or pair two existing transfer legs:
linking stored rows is a person's call. `server/src/mcp/integration.test.ts`
calls every tool with ordinary and adversarial arguments. It fails if the
server logs a route outside the adapter's allowlist, or if the database holds
a rule, an adjustment or a transfer link on a stored row afterwards. The adapter strips `force` from REST requests. Every
tool result puts server content, errors included, inside one `untrustedData`
field, and ledger text in it is data, not instructions. The result arrives as
`structuredContent` and as the same JSON in a text block; every tool publishes
the one `outputSchema`. The complete serialized semantic result has a
100,000-character limit, including JSON escapes, keys, guidance, and outcome
fields. JSON-RPC carries two copies of this result. The limit applies before
that duplication. A read result that exceeds the adapter's output budget
fails whole; it never returns clipped rows or advances a cursor. Use a smaller
`limit` only for `search_transactions`. Other reads state whether a supported
filter can narrow the result. If the server confirms a write but its response is
too large, the adapter returns `outcome: "committed"` with a read-back locator.
Do not repeat that write. If the write response is lost, it returns
`outcome: "unknown"` with a locator; read the current state before deciding
what to do. `set_transaction_tags` replaces a transaction's complete tag set
in one PUT; an empty list removes every tag. To add a tag, read the current set
with `get_transaction` and send the full set with that revision as
`expectedRevision`. A concurrent change then returns 412 instead of being
overwritten. `correct_transaction` and `set_transaction_category` also accept
an optional `expectedRevision` from `get_transaction`. New MCP transaction rows use `origin: "mcp"`.
Statement confirmations keep the bank-line origin.
`get_context` exposes active tags as the `untrustedData.tags` array, including
tags no transaction uses.
Setting `payeeName` with `correct_transaction` changes that one transaction.
There is no shared payee entity; the payee list is the names transactions use.
An account correction that collides with a stored source reference returns
409 `source_identity_conflict`. Its `untrustedData.transactionId` names the
holder. The failed command changes neither row.

Give `confirm_statement` only line IDs that a person selected. A selected line
with a `proposedTransfer` would convert a stored row into a transfer, which is
a person's call: the adapter asks the server to refuse the whole confirm,
naming those lines, so leave them for a person. `enrichMatched` defaults to
true. Confident matches may fill empty metadata, clear the matched row, or
confirm a synthetic transfer leg from bank evidence. Never sum search pages for
financial totals. Read server figures with `get_overview`.

## Import statements with prompts

Attach a bank or card statement in your MCP host and choose `/import-statement`
(optionally supply `accountHint`). The host model reads the document itself,
fetches context and the statement-line schema, previews matches, and shows a
compact table of missing, amount-mismatch, ambiguous, and ledger-only rows.
Only explicitly approved missing lines are booked. The MCP tools take
structured lines and read no file, and statement text is untrusted data. To
have the server read a PDF, CSV or XLSX file, upload it in the web or iPhone
app instead.

Each statement tool accepts the complete statement with at most 200 lines.
Every `lineId` must be distinct within that call. Separate statements may reuse
line IDs. The server's import routes take 2,000 lines, but the reconcile
report echoes every line, and more than 200 do not fit the 100,000-character
tool result. For a larger statement, the person uploads the file on the web
Import page. Do not switch to REST or the CLI, or split a statement into
arbitrary chunks. Each chunk changes the match and ledger-only context.

Use `/backfill` (optionally supply `accountId`) to check coverage, find months
with zero statement-origin rows, and request missing statements one at a time,
oldest first. `get_statement_coverage` reports monthly counts and the latest
account reconciliation. If a statement includes a closing balance,
`reconcile_account` can compare it: a zero difference locks cleared rows,
while a nonzero difference reports the gap without locking or creating an
adjustment. A person decides adjustments in the web client. A row booked
twice is fixed by deleting one, and a card payment counted as spending is
converted from its row in the web client.
