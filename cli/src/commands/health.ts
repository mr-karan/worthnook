// Auth-exempt on the server, but the CLI still requires a configured target so the probe is unambiguous.

import { apiRequest } from "../api.ts";
import type { CliConfig } from "../config.ts";
import { HELP_FLAG, noPositionals, parseFlags, ShowHelp } from "../flags.ts";
import { table } from "../format.ts";
import { output } from "../io.ts";

const HELP = `Usage: worthnook health

Probe the server: status, version, build revision and database. Public, so a
success does not prove the API key works; run "worthnook accounts" for that.
`;

interface Health {
  status: string;
  version?: string;
  /** The git SHA the running image was built from; "dev" from a working tree. */
  revision?: string;
  db: boolean;
}

export function parse(args: string[]): void {
  const parsed = parseFlags(args, { help: HELP_FLAG });
  if (parsed.values.help) throw new ShowHelp(HELP);
  noPositionals(parsed, "Usage: worthnook health");
}

export async function run(config: CliConfig): Promise<void> {
  const data = await apiRequest<Health>(config, "/health");
  output(config, data, () => {
    const rows = [
      ["Status", data.status],
      ["Version", data.version ?? "(unknown)"],
      ["Build", data.revision ?? "(unknown)"],
      ["Database", data.db ? "reachable" : "unreachable"],
    ];
    return table(["Field", "Value"], rows);
  });
  if (data.status !== "ok" || !data.db) {
    throw new Error("Server reports degraded health; database is not ready.");
  }
}
