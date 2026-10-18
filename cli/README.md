# Worthnook CLI

The CLI calls the Worthnook REST API and stores no ledger. Use it for terminal
checks, human scripts, and direct entries. There is no published package or
binary download. You can run the source or compile your own executable.

## Install and connect

Use Bun. Start the server first. From `cli/`:

```bash
bun install --frozen-lockfile
./src/main.ts --help
```

Sign in to the web client and create a key in **Settings > API keys**.
Use `read` for reads, or both `read` and `write` for human entries.
Create an empty file outside any Git checkout and restrict its permissions
before you paste the key into it with a private editor:

```bash
mkdir -p "$HOME/.config/worthnook"
touch "$HOME/.config/worthnook/api-key"
chmod 600 "$HOME/.config/worthnook/api-key"
```

The file contains one key. Surrounding whitespace is trimmed. The CLI refuses
an empty file, multiple keys, a symlink, a non-regular file, permissions other
than `0600`, or a path inside a Git checkout. It does not print the key.
Pass the server root or a URL ending in `/api/v1` and the file path:

```bash
./src/main.ts --server https://worthnook.example.com health
./src/main.ts --server https://worthnook.example.com --api-key-file "$HOME/.config/worthnook/api-key" accounts
./src/main.ts --server https://worthnook.example.com --api-key-file "$HOME/.config/worthnook/api-key" tx list --limit 20
```

`health` is public and does not prove that your API key works. Run `accounts`
to check authenticated access. In the dev environment from `just dev`, set
`WORTHNOOK_API_KEY="$(cat ../data/dev/api-key)"` to act as the `dev` user. The
key acts as the user who created it.
Agents must use the server's remote MCP connection for writes. Human CLI
writes are not an agent fallback. If MCP is unavailable, stop the agent write
and connect MCP first.

To get a `worthnook` command, link `src/main.ts` into a directory on your
`PATH`, or use a locally compiled executable. Run
`worthnook <command> --help` for command flags. Global connection flags can
appear before or after the command.

## Compile a local executable

From the repository root, build for the current machine:

```bash
mkdir -p data/cli
bun build cli/src/main.ts --compile --outfile data/cli/worthnook
./data/cli/worthnook --help
```

The executable includes Bun, so running it needs no Bun installation or
checkout. This is a local build, not a release download. Other operating
systems need their own build and runtime verification. See
[Bun standalone executables](https://bun.com/docs/bundler/executables).

## Configuration compatibility

Legacy `--api-key`, `WORTHNOOK_API_KEY`, and `WORTHNOOK_SERVER_URL` inputs
remain accepted for existing callers. Use `--server` and `--api-key-file`
for new commands. The file overrides a legacy environment key. Combining
`--api-key-file` with `--api-key` is an error. Without a file, explicit flags
still override environment values. The CLI adds no credential store or
configuration file format.

## Writes

| Command | Result |
| --- | --- |
| `tx add --amount 450.50 --account Main --payee Grocer --category Groceries` | Saves an expense immediately in the household currency. Use `--income` for money in. |
| `log 'groceries 450 main account'` | Returns a model draft. Saves no transaction. Needs a configured model key. |
| `log 'groceries 450 main account' --yes` | Parses the note again and saves that result at once. It does not save a draft printed by an earlier run. |
| `tx rm <id> --yes` | Deletes a row. A linked transfer deletes both legs. Reconciled rows remain subject to server locks. |

Use positive major-unit magnitudes for `tx add`; the CLI converts them using
the server's currency precision. `--original 3500 --original-currency JPY`
records the price a merchant showed abroad as an annotation: `--amount` stays
what the bank billed, and the CLI reads the yen scale from the server. Without `--date`, the row takes today's date
in the household timezone the server publishes. The server still enforces all
write rules.
For flags, exit codes, and more examples, see the
[CLI guide](../website/content/docs/cli.mdx).
