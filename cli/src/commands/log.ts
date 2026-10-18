import { apiRequest, type Household } from "../api.ts";
import type { CliConfig } from "../config.ts";
import { todayYmd } from "../date.ts";
import { activeCurrencyMinorDigits, formatMoney } from "../format.ts";
import { HELP_FLAG, optionalString, parseFlags, ShowHelp, UsageError } from "../flags.ts";
import { output } from "../io.ts";
import { listAccounts, listCategories, listPayees } from "../resolve.ts";

const HELP = `Usage: worthnook log '<text>' [--yes] [--id <uuid>]

Parse a one-line expense note into a draft transaction and print it.

  worthnook log 'blinkit 450 hdfc groceries'

The note goes to the server's sentence parser, which needs a configured model
and returns a draft (amount, payee, account, category, date). Nothing is
written without --yes.

--yes parses the note AGAIN and saves that fresh result at once; it does not
save the draft a previous run printed. To save exact fields, use tx add.

Flags:
  --yes         Parse and save in one step.
  --id <uuid>   Choose the transaction id for --yes. A stored id is a 409
                conflict, never an edit.
`;

interface QuickEntryResult {
  amountCents: number;
  isIncome: boolean;
  payeeName: string | null;
  accountHint: string | null;
  accountId: string | null;
  categoryHint: string | null;
  categoryId: string | null;
  notes: string | null;
  date: string | null;
  confidence: number;
}

interface CreatedTx {
  transaction: {
    id: string;
    amountCents: number;
    date: string;
    payeeName: string | null;
  };
}

export interface Options {
  text: string;
  yes: boolean;
  id?: string;
}

export function parse(args: string[]): Options {
  const parsed = parseFlags(args, {
    yes: { type: "boolean", default: false },
    id: { type: "string" },
    help: HELP_FLAG,
  });
  if (parsed.values.help) throw new ShowHelp(HELP);
  const text = parsed.positionals.join(" ").trim();
  if (!text) throw new UsageError("Nothing to parse. Usage: worthnook log '<text>' [--yes]");
  const id = optionalString(parsed.values, "id");
  if (id !== undefined && !parsed.values.yes) throw new UsageError("--id only applies with --yes.");
  return { text, yes: parsed.values.yes === true, id };
}

export async function run(config: CliConfig, household: Household, options: Options): Promise<void> {
  // The parser resolves hints against these lists and needs the household's today for relative dates.
  const [accounts, categories, payees] = await Promise.all([
    listAccounts(config),
    listCategories(config),
    listPayees(config),
  ]);
  const today = todayYmd(household.timezone);

  const draft = await apiRequest<QuickEntryResult>(config, "/ai/quick-entry/parse", {
    method: "POST",
    body: {
      text: options.text,
      today,
      minorDigits: activeCurrencyMinorDigits(),
      accounts: accounts.map((a) => ({ id: a.id, name: a.name })),
      categories: categories.map((c) => ({ id: c.id, name: c.name })),
      payees: payees.map((p) => ({ name: p.name })),
    },
  });

  if (!options.yes) {
    output(config, draft, () => renderDraft(draft));
    process.stderr.write(
      "\nDry run. --yes parses the note again and saves that result at once. To save exactly these fields, use worthnook tx add.\n",
    );
    return;
  }

  if (draft.amountCents === 0) {
    throw new Error("Parser returned a zero amount; refusing to save. Re-run without --yes to inspect the draft.");
  }
  if (!draft.accountId) {
    throw new Error("Parser could not pin the draft to an account; refusing to save. Name the account in the note.");
  }

  const amountCents = draft.isIncome ? Math.abs(draft.amountCents) : -Math.abs(draft.amountCents);

  const created = await apiRequest<CreatedTx>(config, "/transactions", {
    method: "POST",
    body: {
      ...(options.id === undefined ? {} : { id: options.id }),
      accountId: draft.accountId,
      amountCents,
      date: draft.date ?? today,
      payeeName: draft.payeeName,
      categoryId: draft.categoryId,
      notes: draft.notes,
    },
    ledgerWrite: true,
  });

  output(config, { draft, created }, () => {
    const t = created.transaction;
    return [
      `Saved (${t.id})`,
      "",
      `  Date     ${t.date}`,
      `  Amount   ${formatMoney(t.amountCents)}`,
      t.payeeName ? `  Payee    ${t.payeeName}` : null,
      draft.categoryId
        ? `  Category ${categories.find((c) => c.id === draft.categoryId)?.name ?? draft.categoryId}`
        : null,
      `  Confidence ${(draft.confidence * 100).toFixed(0)}%`,
    ]
      .filter((line) => line !== null)
      .join("\n");
  });
}

function renderDraft(d: QuickEntryResult): string {
  const lines = [
    "Parsed draft (not saved):",
    "",
    `  Amount     ${formatMoney(d.isIncome ? d.amountCents : -d.amountCents)}${d.isIncome ? "  (income)" : ""}`,
    `  Payee      ${d.payeeName ?? "(none)"}`,
    `  Account    ${d.accountHint ?? "(unresolved)"}`,
    `  Category   ${d.categoryHint ?? "(none)"}`,
    `  Date       ${d.date ?? "(today)"}`,
    d.notes ? `  Note       ${d.notes}` : null,
    `  Confidence ${(d.confidence * 100).toFixed(0)}%`,
  ].filter((line) => line !== null);
  return lines.join("\n");
}
