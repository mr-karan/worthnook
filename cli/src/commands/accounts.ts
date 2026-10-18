import type { CliConfig } from "../config.ts";
import { HELP_FLAG, noPositionals, parseFlags, ShowHelp } from "../flags.ts";
import { formatMoney, table } from "../format.ts";
import { output } from "../io.ts";
import { listAccounts } from "../resolve.ts";

const HELP = `Usage: worthnook accounts

List the household's active accounts with their opening balance in the household currency.
Add --json for every field, including archived accounts and ids.
`;

export function parse(args: string[]): Record<string, never> {
  const parsed = parseFlags(args, { help: HELP_FLAG });
  if (parsed.values.help) throw new ShowHelp(HELP);
  noPositionals(parsed, "Usage: worthnook accounts");
  return {};
}

export async function run(config: CliConfig, _options: Record<string, never>): Promise<void> {
  const accounts = await listAccounts(config);
  output(config, { accounts }, () => {
    const rows = accounts
      .filter((a) => !a.archived)
      .map((a) => [a.name, a.kind, formatMoney(a.openingBalancePlanCents)]);
    return table(["Account", "Kind", "Opening balance"], rows, ["l", "l", "r"]);
  });
}
