// Labels follow the web app's Plan page.

import { apiRequest } from "../api.ts";
import type { CliConfig } from "../config.ts";
import { ensureMonth } from "../date.ts";
import { HELP_FLAG, noPositionals, optionalString, parseFlags, ShowHelp } from "../flags.ts";
import { formatMoney, table } from "../format.ts";
import { output } from "../io.ts";

const HELP = `Usage: worthnook budget [--month YYYY-MM]

Show the envelope plan for a household month, as the web app's Plan page shows
it. Unallocated cash heads the table, then each category with Planned, Spent,
This month (planned minus spent) and Balance (what is left, rollover included).

Flags:
  --month YYYY-MM   Which month to plan (default: the household's current month).
`;

interface CategoryPlan {
  categoryId: string;
  categoryName: string;
  assignedCents: number;
  spendingCents: number;
  monthLeftCents: number;
  availableCents: number;
}
interface GroupPlan {
  groupId: string;
  groupName: string;
  categories: CategoryPlan[];
}
interface BudgetPlan {
  month: string;
  readyToAssign: number;
  groups: GroupPlan[];
}

export interface Options {
  month?: string;
}

export function parse(args: string[]): Options {
  const parsed = parseFlags(args, { month: { type: "string" }, help: HELP_FLAG });
  if (parsed.values.help) throw new ShowHelp(HELP);
  noPositionals(parsed, "Usage: worthnook budget [--month YYYY-MM]");
  const month = optionalString(parsed.values, "month");
  if (month !== undefined) ensureMonth(month, "month");
  return { month };
}

export async function run(config: CliConfig, options: Options): Promise<void> {
  // An omitted month lets the server pick the household's current month, not this machine's.
  const data = await apiRequest<BudgetPlan>(config, "/budget/plan", {
    query: { month: options.month },
  });

  output(config, data, () => {
    const out: string[] = [
      `Plan for ${data.month}`,
      "",
      `Unallocated cash: ${formatMoney(data.readyToAssign)}`,
      "",
    ];
    for (const group of data.groups) {
      out.push(`${group.groupName}`);
      const rows = group.categories.map((c) => [
        c.categoryName,
        formatMoney(c.assignedCents),
        formatMoney(c.spendingCents),
        formatMoney(c.monthLeftCents),
        formatMoney(c.availableCents),
      ]);
      out.push(
        table(
          ["  Category", "Planned", "Spent", "This month", "Balance"],
          rows,
          ["l", "r", "r", "r", "r"],
        ),
      );
      out.push("");
    }
    if (data.groups.length === 0) out.push("(no budget categories)");
    return out.join("\n");
  });
}
