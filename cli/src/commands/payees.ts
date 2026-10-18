import type { CliConfig } from "../config.ts";
import { HELP_FLAG, noPositionals, parseFlags, ShowHelp } from "../flags.ts";
import { table } from "../format.ts";
import { output } from "../io.ts";
import { listPayees } from "../resolve.ts";

const HELP = `Usage: worthnook payees

List the 500 most used payees, most used first. Add --json for use counts.
`;

export function parse(args: string[]): Record<string, never> {
  const parsed = parseFlags(args, { help: HELP_FLAG });
  if (parsed.values.help) throw new ShowHelp(HELP);
  noPositionals(parsed, "Usage: worthnook payees");
  return {};
}

export async function run(config: CliConfig, _options: Record<string, never>): Promise<void> {
  const payees = await listPayees(config);
  output(config, { payees }, () => table(["Payee"], payees.map((p) => [p.name])));
}
