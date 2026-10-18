import { apiRequest } from "../api.ts";
import type { CliConfig } from "../config.ts";
import { HELP_FLAG, noPositionals, parseFlags, ShowHelp } from "../flags.ts";
import { table } from "../format.ts";
import { output } from "../io.ts";
import { listCategories } from "../resolve.ts";

const HELP = `Usage: worthnook categories

List categories with their group. Add --json for ids.
`;

interface Group {
  id: string;
  name: string;
}

export function parse(args: string[]): Record<string, never> {
  const parsed = parseFlags(args, { help: HELP_FLAG });
  if (parsed.values.help) throw new ShowHelp(HELP);
  noPositionals(parsed, "Usage: worthnook categories");
  return {};
}

export async function run(config: CliConfig, _options: Record<string, never>): Promise<void> {
  const [categories, groups] = await Promise.all([
    listCategories(config),
    apiRequest<{ groups: Group[] }>(config, "/category-groups"),
  ]);
  output(config, { categories }, () => {
    const groupName = new Map(groups.groups.map((g) => [g.id, g.name]));
    const rows = categories.map((c) => [c.name, groupName.get(c.groupId) ?? ""]);
    return table(["Category", "Group"], rows);
  });
}
