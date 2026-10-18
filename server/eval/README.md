# Parser evaluation

Run from `server/` (Bun 1.4.2, `bun install --frozen-lockfile`). This is an **offline scoring harness over the real `parseQuickEntry`, `categoriseWithModel` and `parseSms` functions**. It is not an HTTP ingest and it writes nothing to a ledger. The live runner is **not** part of `bun run test`, because it needs a model and costs tokens. `scoring.test.ts` runs in `bun run test` and scores fake recorded predictions only.

No database is loaded. Categories and accounts are the demo seed's (`ledger.ts`), under UUID-shaped IDs like a real ledger's. No learned payees or server rules are supplied, so a category score here is model-level accuracy, not end-to-end accuracy: in production, rules, learned payees, the merchant dictionary and payee history answer first.

## Corpus

`corpus.jsonl` holds synthetic examples only; every identity and number is invented. One JSON object per line, with a unique `id`, a `task`, `provenance: "synthetic"` and these task columns:

| Task | Inputs | `expected` |
| --- | --- | --- |
| `quickEntry` | `text`, `today` (`YYYY-MM-DD`) | `outcome`: `transaction` or `foreign_currency`. A transaction also has `amountCents`, `direction` (`debit`/`credit`), `date` (`null` when no explicit date), `payee`, `account` and `category`. |
| `statementRow` | `narration` (the bank's line, uncleaned), signed `amountCents`, `accountKind` | `category`. The narration goes to `categoriseWithModel` as the payee, the way an agent hands a row over before cleanup. |
| `categorise` | `payee`, `notes` (or `null`), signed `amountCents` | `category` (a name, or `null` when the model must abstain). |
| `sms` | `sender`, `body`, `receivedAt` (epoch ms) | `outcome`: `transaction`, `not_a_txn` or `foreign_currency`. A transaction also has `amountCents`, `direction`, `date`, `payee`, `category`, `kind` and `bankRef`. |

`payee`, `account`, `category` and `kind` accept an array when more than one answer is defensible (a cafe is `["Dining Out", "Coffee & Snacks"]`). Names compare case-insensitively after whitespace normalisation. `foreign_currency` means the parser must refuse the draft because the text has no settled home-currency amount.

`statement_extract.jsonl` holds fixtures for statement file extraction: raw statement text per bank and the rows it must yield (date, narration, signed amount, running balance, clean payee). No extractor exists yet, so the runner does not read this file; `scoring.test.ts` checks that the fixtures parse and that the balances add up.

Add scrubbed, owner-supplied real examples as `.jsonl` files in **`server/eval/private/`**, with `provenance: "owner-scrubbed"` and the same schema. That directory is gitignored and loads with the synthetic corpus. Remove real names, account numbers, references, phone numbers and places first. `results/` is gitignored too: it holds raw predictions and the result cache.

## Live run

Set `WORTHNOOK_MODEL_API_KEY` and a compatible endpoint. Ollama needs a placeholder key, because the runner demands an explicit model opt-in. `server/.env` is read when present. Do not commit it.

```sh
# Local Ollama (the default deployment model)
WORTHNOOK_MODEL_BASE_URL=http://localhost:11434/v1 WORTHNOOK_MODEL_ID=gpt-oss:20b WORTHNOOK_MODEL_API_KEY=local-placeholder bun run eval
# A model matrix on OpenRouter, four cases at a time
WORTHNOOK_MODEL_BASE_URL=https://openrouter.ai/api/v1 WORTHNOOK_MODEL_API_KEY=YOUR_KEY EVAL_MODELS=openai/gpt-oss-20b,google/gemini-3.5-flash EVAL_CONCURRENCY=4 bun run eval -- --task categorise
```

| Option | Effect |
| --- | --- |
| `--task quick\|statements\|categorise\|sms\|all` | Selects rows. Default `all`. Reports list tasks in this order. |
| `EVAL_MODELS=a,b` | Runs every listed `WORTHNOOK_MODEL_ID` against the same endpoint. Default: the configured model. |
| `EVAL_CONCURRENCY=N` | Cases in flight per model. Default 1, right for a local model. |
| `--report NAME` | Also writes `reports/NAME.md` from synthetic rows only. Commit it. |
| `--no-cache` | Calls the model for every case. |
| `--replay A.json,B.json` | Rescores saved `results/*.json` files with no model or key. Files merge by model; a later file replaces an earlier one's cases with the same id, so a re-run of one task joins the rest of a matrix. |

**Cache.** Each case result is cached under `results/cache/`, keyed on the case, the model, the endpoint, the reasoning effort and a hash of every source file that can change an answer (`src/ai`, `src/llm`, `src/sms`, `src/transactions`, config, `predict.ts` and `ledger.ts`). An unchanged rerun costs nothing; any prompt or parser edit misses the cache.

Provider outages stop the run instead of being scored as model misses. Undecodable answers count as decode failures.

## Metrics

Each task is scored separately:

- **Per-field accuracy** over the cases that expect a transaction or a category. A failed or negative parse is wrong on every field.
- **All fields right**: the share of cases with no miss at all, including the right SMS outcome.
- **Wrong at confidence >= 0.9**: answers the model was sure of that were wrong, over all cases of the task. For SMS and Quick Entry, "wrong" means a miss on amount, direction, date, payee, kind or bank reference, or a spend on a message that is not one. Account and category are excluded there because they are hints with their own resolution. For categorisation it is a wrong category, including a guess where abstention was expected.
- **Not-a-transaction precision and recall**, with not-a-transaction as the positive class, and **foreign amount refused**.
- **Latency** p50/p95 per case including retries, and **tokens per case** read from the provider's `usage`.
- **Calibration**: share of fully right answers per confidence bucket.

Reports in `reports/` are committed so a prompt change is reviewed against numbers. Synthetic or sparse buckets are not evidence for auto-booking: every AI result stays a draft for a person to confirm.
