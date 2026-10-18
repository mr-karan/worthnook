// Spending is gross minus refunds, and a refund is never income. Matches /api/v1/reports/period.

import { apiRequest } from "../api.ts";
import type { CliConfig } from "../config.ts";
import { ensureRange, ensureYmd } from "../date.ts";
import { HELP_FLAG, noPositionals, optionalString, parseFlags, ShowHelp, UsageError } from "../flags.ts";
import { formatMoney, table } from "../format.ts";
import { output } from "../io.ts";

const HELP = `Usage: worthnook summary [--from YYYY-MM-DD --to YYYY-MM-DD]

Show spending and income for a date range, as Overview and Reports count
them: spending is gross minus refunds, and a refund is never income.

Without dates, the summary covers the current household month.

Flags:
  --from YYYY-MM-DD   Inclusive start date. Give --to with it.
  --to   YYYY-MM-DD   Inclusive end date. The range spans at most 731 days.
`;

interface PeriodReport {
  startDate: string;
  endDate: string;
  grossCents: number;
  refundsCents: number;
  spendingCents: number;
  incomeCents: number;
  netCents: number;
}

export type Options = { from: string; to: string } | Record<string, never>;

export function parse(args: string[]): Options {
  const parsed = parseFlags(args, {
    from: { type: "string" },
    to: { type: "string" },
    help: HELP_FLAG,
  });
  if (parsed.values.help) throw new ShowHelp(HELP);
  noPositionals(parsed, "Usage: worthnook summary [--from YYYY-MM-DD --to YYYY-MM-DD]");
  const from = optionalString(parsed.values, "from");
  const to = optionalString(parsed.values, "to");
  if (from !== undefined) ensureYmd(from, "from");
  if (to !== undefined) ensureYmd(to, "to");
  ensureRange(from, to);
  if (from === undefined && to === undefined) return {};
  if (from === undefined || to === undefined) throw new UsageError("--from and --to go together.");
  return { from, to };
}

export async function run(config: CliConfig, options: Options): Promise<void> {
  const range = "from" in options
    ? { startDate: options.from, endDate: options.to }
    : await apiRequest<{ startDate: string; endDate: string }>(config, "/month");
  const data = await apiRequest<PeriodReport>(config, "/reports/period", {
    query: { startDate: range.startDate, endDate: range.endDate },
  });

  output(config, data, () => {
    const rows = [
      ["Spending before refunds", formatMoney(data.grossCents)],
      ["Refunds", formatMoney(data.refundsCents)],
      ["Spending", formatMoney(data.spendingCents)],
      ["Income", formatMoney(data.incomeCents)],
      ["Net", formatMoney(data.netCents)],
    ];
    return `Summary (${data.startDate} to ${data.endDate})\n\n${table(["Metric", "Amount"], rows, ["l", "r"])}`;
  });
}
