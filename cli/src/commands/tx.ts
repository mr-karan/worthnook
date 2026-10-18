import { apiRequest, type Household } from "../api.ts";
import type { CliConfig } from "../config.ts";
import { ensureMonth, ensureYmd, monthRange, todayYmd } from "../date.ts";
import { formatMoney, formatOriginal, majorToMinor, table } from "../format.ts";
import {
  HELP_FLAG,
  noPositionals,
  optionalString,
  parseFlags,
  positiveInt,
  requireString,
  ShowHelp,
  UsageError,
} from "../flags.ts";
import { output } from "../io.ts";
import {
  listAccounts,
  listCategories,
  listPayees,
  payeeField,
  resolveByName,
  type Account,
  type Category,
} from "../resolve.ts";

const MAX_LIMIT = 1000;
// The server's page size cap on /transactions/search.
const PAGE_LIMIT = 200;

const TX_HELP = `Usage: worthnook tx <list|add|rm> [options]

  list   List transactions (--month, --account, --limit, --csv).
  add    Add a transaction (--amount, --account, ...).
  rm     Delete a transaction by id.

Run "worthnook tx <subcommand> --help" for details.
`;

const LIST_HELP = `Usage: worthnook tx list [--month YYYY-MM] [--account <name|id>] [--limit N | --csv]

List recent transactions, newest first. Without filters, returns the last 50.
Add --json for ids and every field.

Flags:
  --month YYYY-MM   Restrict to a household month (e.g. 2026-01). It starts on
                    the configured month start day.
  --account <name>  Filter by account. Matches an id, an exact name, or a
                    unique name prefix (e.g. "hdfc").
  --limit N         How many rows to fetch (default 50, max ${MAX_LIMIT}).
  --csv             Write every matching row as the server's CSV export to
                    stdout. Not limited, so it cannot be combined with --limit
                    or --json.
`;

const ADD_HELP = `Usage: worthnook tx add --amount <amount> --account <name|id> [options]

Add a transaction. Names are resolved to ids; major-unit amounts are converted
using the server's household currency. Defaults to an expense dated today in
the household timezone.

Required:
  --amount <amount>   Positive major-unit magnitude, e.g. 450 or 450.50.
  --account <name>    Destination account (id, exact name, or unique prefix).

Optional:
  --payee <name>      Payee (matched to an existing payee when the name fits).
  --category <name>   Category (matched to an existing category).
  --date YYYY-MM-DD   Date of the transaction (default today).
  --note <text>       Free-text note.
  --income            Mark as income (amount stored positive) instead of expense.
  --original <amount> --original-currency <CODE>
                      The price the merchant showed abroad, e.g. 3500 JPY. An
                      annotation: --amount stays what the bank billed. Give both.
  --id <uuid>         Choose the transaction id. A stored id is a 409 conflict,
                      never an edit, so a retried script can read it instead.
`;

const RM_HELP = `Usage: worthnook tx rm <id> --yes

Delete a transaction immediately. A transfer removes both linked entries.
Reconciled transactions are locked and the server refuses to delete them.
Find the id with "worthnook tx list --json".

Required:
  --yes   Confirm the deletion.
`;

interface TxRow {
  id: string;
  accountId: string;
  categoryId: string | null;
  payeeName: string | null;
  amountCents: number;
  date: string;
  notes: string | null;
  originalAmountCents?: number | null;
  originalCurrency?: string | null;
}

export type Options =
  | { sub: "list"; month?: string; account?: string; limit: number; csv: boolean }
  | {
      sub: "add";
      amount: string;
      account: string;
      payee?: string;
      category?: string;
      date?: string;
      note?: string;
      income: boolean;
      id?: string;
      original?: { amount: string; currency: string };
    }
  | { sub: "rm"; id: string };

export function parse(args: string[]): Options {
  const sub = args[0];
  const rest = args.slice(1);
  if (sub === undefined || sub === "-h" || sub === "--help") throw new ShowHelp(TX_HELP);
  if (sub === "list") return parseList(rest);
  if (sub === "add") return parseAdd(rest);
  if (sub === "rm") return parseRm(rest);
  throw new UsageError(`Unknown "tx" subcommand "${sub}". Use: worthnook tx list|add|rm`);
}

function parseList(args: string[]): Options {
  const parsed = parseFlags(args, {
    month: { type: "string" },
    account: { type: "string" },
    limit: { type: "string" },
    csv: { type: "boolean", default: false },
    help: HELP_FLAG,
  });
  const v = parsed.values;
  if (v.help) throw new ShowHelp(LIST_HELP);
  noPositionals(parsed, "Usage: worthnook tx list [--month YYYY-MM] [--account <name|id>] [--limit N | --csv]");
  const csv = v.csv === true;
  if (csv && v.limit !== undefined) throw new UsageError("--csv exports every matching row; drop --limit.");
  const month = optionalString(v, "month");
  if (month !== undefined) ensureMonth(month, "month");
  return {
    sub: "list",
    month,
    account: optionalString(v, "account"),
    limit: positiveInt(v, "limit", 50, MAX_LIMIT),
    csv,
  };
}

function parseAdd(args: string[]): Options {
  const parsed = parseFlags(args, {
    amount: { type: "string" },
    payee: { type: "string" },
    category: { type: "string" },
    account: { type: "string" },
    date: { type: "string" },
    note: { type: "string" },
    id: { type: "string" },
    original: { type: "string" },
    "original-currency": { type: "string" },
    income: { type: "boolean", default: false },
    help: HELP_FLAG,
  });
  const v = parsed.values;
  if (v.help) throw new ShowHelp(ADD_HELP);
  noPositionals(parsed, "Usage: worthnook tx add --amount <amount> --account <name|id> [options]");
  const date = optionalString(v, "date");
  if (date !== undefined) ensureYmd(date, "date");
  const amount = requireString(v, "amount");
  if (!/^\d+(?:\.\d+)?$/.test(amount) || /^0+(?:\.0+)?$/.test(amount)) {
    throw new UsageError("--amount must be a positive number. Use --income to record money in.");
  }
  return {
    sub: "add",
    amount,
    account: requireString(v, "account"),
    payee: optionalString(v, "payee"),
    category: optionalString(v, "category"),
    date,
    note: optionalString(v, "note"),
    income: v.income === true,
    id: optionalString(v, "id"),
    original: parseOriginal(optionalString(v, "original"), optionalString(v, "original-currency")),
  };
}

function parseOriginal(amount: string | undefined, code: string | undefined): { amount: string; currency: string } | undefined {
  if (amount === undefined && code === undefined) return undefined;
  if (amount === undefined || code === undefined) {
    throw new UsageError("--original and --original-currency go together.");
  }
  if (!/^\d+(?:\.\d+)?$/.test(amount) || /^0+(?:\.0+)?$/.test(amount)) {
    throw new UsageError("--original must be a positive number.");
  }
  if (!/^[A-Za-z]{3}$/.test(code)) throw new UsageError("--original-currency must be a three-letter ISO code such as USD.");
  return { amount, currency: code.toUpperCase() };
}

function parseRm(args: string[]): Options {
  const parsed = parseFlags(args, { yes: { type: "boolean", default: false }, help: HELP_FLAG });
  if (parsed.values.help) throw new ShowHelp(RM_HELP);
  const [id, extra] = parsed.positionals;
  if (id === undefined) throw new UsageError("Missing transaction id. Usage: worthnook tx rm <id> --yes");
  if (extra !== undefined) throw new UsageError(`Unexpected argument "${extra}". Usage: worthnook tx rm <id> --yes`);
  if (parsed.values.yes !== true) {
    throw new UsageError("Refusing to delete without --yes. A transfer removes both linked entries.");
  }
  return { sub: "rm", id };
}

export async function run(config: CliConfig, household: Household, options: Options): Promise<void> {
  if (options.sub === "list") return listTxs(config, options);
  if (options.sub === "add") return addTx(config, household, options);
  return rmTx(config, options);
}

/** Newest rows first, following nextCursor until `limit` rows or the last page. */
async function searchPages(config: CliConfig, filters: Record<string, string | number>, limit: number): Promise<TxRow[]> {
  const { limit: _limit, ...rest } = filters;
  const rows: TxRow[] = [];
  let cursor: string | null = null;
  const maxPages = Math.ceil(limit / PAGE_LIMIT) + 1;
  let pages = 0;
  do {
    if (++pages > maxPages) throw new Error(`Server returned more than ${maxPages} pages for a limit of ${limit}.`);
    const query: Record<string, string | number> = { ...rest, limit: Math.min(PAGE_LIMIT, limit - rows.length) };
    if (cursor !== null) query.cursor = cursor;
    const page: { transactions: TxRow[]; nextCursor: string | null } = await apiRequest(config, "/transactions/search", { query });
    rows.push(...page.transactions);
    cursor = page.nextCursor;
  } while (cursor !== null && rows.length < limit);
  return rows.slice(0, limit);
}

async function listTxs(config: CliConfig, options: Extract<Options, { sub: "list" }>): Promise<void> {
  // Both formats replace the whole output, so they cannot combine.
  if (options.csv && config.json) throw new UsageError("--csv and --json cannot be combined.");

  const query: Record<string, string | number> = { limit: options.limit };
  if (options.month !== undefined) {
    const { start, end } = await monthRange(config, options.month);
    query.startDate = start;
    query.endDate = end;
  }

  let accountName: string | undefined;
  let accountsCache: Account[] | undefined;
  if (options.account !== undefined) {
    accountsCache = await listAccounts(config);
    const match = resolveByName(accountsCache, options.account, "account");
    query.accountId = match.id;
    accountName = match.name;
  }

  if (options.csv) {
    const { limit: _limit, ...filters } = query;
    process.stdout.write(await apiRequest<string>(config, "/transactions/export.csv", { query: filters }));
    return;
  }

  const data = { transactions: await searchPages(config, query, options.limit) };

  let accountById = new Map<string, string>();
  let categoryById = new Map<string, string>();
  if (!config.json) {
    const [accounts, categories] = await Promise.all([
      accountsCache ?? listAccounts(config),
      listCategories(config),
    ]);
    accountById = new Map(accounts.map((a) => [a.id, a.name]));
    categoryById = new Map(categories.map((c) => [c.id, c.name]));
  }

  const title =
    options.month !== undefined
      ? `Transactions in ${options.month}`
      : accountName
        ? `Transactions in ${accountName}`
        : `Recent transactions (limit ${options.limit})`;

  output(config, data, () => {
    if (data.transactions.length === 0) return `${title}\n\n(none)`;
    const rows = data.transactions.map((t) => [
      t.date,
      t.payeeName ?? "(no payee)",
      (t.categoryId && categoryById.get(t.categoryId)) ?? "Uncategorised",
      accountById.get(t.accountId) ?? t.accountId.slice(0, 8),
      formatMoney(t.amountCents),
    ]);
    return `${title}\n\n${table(["Date", "Payee", "Category", "Account", "Amount"], rows, ["l", "l", "l", "l", "r"])}`;
  });
}

async function addTx(config: CliConfig, household: Household, options: Extract<Options, { sub: "add" }>): Promise<void> {
  // Expenses are stored negative, in exact minor units.
  let magnitude: number;
  try {
    magnitude = majorToMinor(options.amount);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  if (magnitude <= 0) {
    throw new UsageError("--amount must be a positive magnitude. Use --income to record money in.");
  }
  const amountCents = options.income ? magnitude : -magnitude;
  const date = options.date ?? todayYmd(household.timezone);

  const [accounts, categories, payees] = await Promise.all([
    listAccounts(config),
    listCategories(config),
    // Search by name so a payee outside the most-used page still matches.
    options.payee === undefined ? Promise.resolve([]) : listPayees(config, options.payee),
  ]);
  const account = resolveByName(accounts, options.account, "account");
  // POST is create-only: a chosen id that is already stored is a 409, never an edit.
  const body: Record<string, unknown> = {
    accountId: account.id,
    amountCents,
    date,
  };
  if (options.id !== undefined) body.id = options.id;
  let original: { code: string; minorDigits: number } | undefined;
  if (options.original !== undefined) {
    // Ask the server for the scale, even for an unmet currency, so the amount parses as it will be frozen.
    const scale = await apiRequest<{ code: string; minorDigits: number }>(config, `/currencies/${options.original.currency}`);
    original = scale;
    try {
      body.originalAmountCents = majorToMinor(options.original.amount, scale.code, scale.minorDigits);
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : String(error));
    }
    body.originalCurrency = scale.code;
  }
  if (options.category !== undefined) {
    body.categoryId = resolveByName(categories, options.category, "category").id;
  }
  if (options.payee !== undefined) Object.assign(body, payeeField(payees, options.payee));
  if (options.note !== undefined) body.notes = options.note;

  const created = await apiRequest<{ transaction: TxRow }>(config, "/transactions", { method: "POST", body, ledgerWrite: true });

  output(config, created, () => {
    const t = created.transaction;
    const kind = options.income ? "Income" : "Expense";
    return [
      `${kind} logged (${t.id})`,
      "",
      `  Date      ${t.date}`,
      `  Account   ${account.name}`,
      `  Amount    ${formatMoney(t.amountCents)}`,
      original !== undefined && typeof t.originalAmountCents === "number"
        ? `  Original  ${formatOriginal(t.originalAmountCents, original.code, original.minorDigits)} ${original.code}`
        : null,
      t.payeeName ? `  Payee     ${t.payeeName}` : null,
      typeof body.categoryId === "string"
        ? `  Category  ${categories.find((c: Category) => c.id === body.categoryId)?.name ?? body.categoryId}`
        : null,
      t.notes ? `  Note      ${t.notes}` : null,
    ]
      .filter((line) => line !== null)
      .join("\n");
  });
}

async function rmTx(config: CliConfig, options: Extract<Options, { sub: "rm" }>): Promise<void> {
  const result = await apiRequest<{ deleted: boolean; id: string }>(
    config,
    `/transactions/${encodeURIComponent(options.id)}`,
    { method: "DELETE", ledgerWrite: true },
  );
  output(config, result, () => `Deleted transaction ${result.id}.`);
}
