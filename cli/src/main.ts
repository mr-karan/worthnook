#!/usr/bin/env bun
// Worthnook CLI entry point and command dispatcher.

import { parseArgs } from "node:util";

import { actionHint, ApiError, loadHousehold, type Household } from "./api.ts";
import { configureCurrency } from "./format.ts";
import {
  ConfigError,
  resolveConfig,
  type CliConfig,
  type GlobalFlags,
} from "./config.ts";
import { ShowHelp, UsageError } from "./flags.ts";
import { splitGlobalArgs } from "./args.ts";
import { writeError } from "./io.ts";

import * as accounts from "./commands/accounts.ts";
import * as budget from "./commands/budget.ts";
import * as categories from "./commands/categories.ts";
import * as health from "./commands/health.ts";
import * as log from "./commands/log.ts";
import * as payees from "./commands/payees.ts";
import * as summary from "./commands/summary.ts";
import * as tx from "./commands/tx.ts";

/** A command whose arguments have been parsed and only needs a server. */
type Prepared = (config: CliConfig, household: () => Promise<Household>) => Promise<void>;

interface Command {
  blurb: string;
  prepare: (args: string[], flags: Pick<GlobalFlags, "json">) => Prepared;
}

type ValidateOptions<O> = (options: O, flags: Pick<GlobalFlags, "json">) => void;

function command<O>(
  mod: { parse(args: string[]): O; run(config: CliConfig, options: O): Promise<void> },
  blurb: string,
  validate?: ValidateOptions<O>,
): Command {
  return {
    blurb,
    prepare: (args, flags) => {
      const options = mod.parse(args);
      validate?.(options, flags);
      return (config) => mod.run(config, options);
    },
  };
}

function householdCommand<O>(
  mod: { parse(args: string[]): O; run(config: CliConfig, household: Household, options: O): Promise<void> },
  blurb: string,
  validate?: ValidateOptions<O>,
): Command {
  return {
    blurb,
    prepare: (args, flags) => {
      const options = mod.parse(args);
      validate?.(options, flags);
      return async (config, household) => mod.run(config, await household(), options);
    },
  };
}

const COMMANDS: Record<string, Command> = {
  accounts: command(accounts, "List accounts"),
  categories: command(categories, "List categories"),
  payees: command(payees, "List payees"),
  tx: householdCommand(tx, "List, add, or remove transactions", (options, flags) => {
    if (options.sub === "list" && options.csv && flags.json) {
      throw new UsageError("--csv and --json cannot be combined.");
    }
  }),
  log: householdCommand(log, "Parse a note into a draft (--yes to save)"),
  summary: command(summary, "Spending and income for a range"),
  budget: command(budget, "Envelope budget plan for a month"),
  // Health must work against a degraded server, so it never loads household settings.
  health: {
    blurb: "Server health probe",
    prepare: (args) => {
      health.parse(args);
      return (config) => health.run(config);
    },
  },
};

const TOP_HELP = `worthnook reads and writes a Worthnook ledger through its REST API.

Usage: worthnook [global flags] <command> [command flags]

Commands:
${Object.entries(COMMANDS)
  .map(([name, c]) => `  ${name.padEnd(15)}${c.blurb}`)
  .join("\n")}

Global flags:
  --server <url>         Server root or URL ending in /api/v1.
  --api-key-file <path>  Read a key from a regular file outside any Git checkout.
                         The file must have permissions 0600.
  --json                 Print JSON instead of a table. Errors become one JSON
                         object on stderr.
  -h, --help             Show help.

Create a key in the web app under Settings > API keys and save it privately.
Example:
  worthnook --server https://worthnook.example.com --api-key-file "$HOME/.config/worthnook/api-key" accounts

Exit codes: 0 success, 1 server or connection failure, 2 invalid usage.
Run "worthnook <command> --help" for command-specific help.`;

function parseGlobal(global: string[]): GlobalFlags & { help: boolean } {
  try {
    const { values } = parseArgs({
      args: global,
      options: {
        server: { type: "string" },
        "api-key": { type: "string" },
        "api-key-file": { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
      allowPositionals: false,
    });
    return {
      server: values.server,
      apiKey: values["api-key"],
      apiKeyFile: values["api-key-file"],
      json: values.json === true,
      help: values.help === true,
    };
  } catch (err) {
    throw new UsageError(err instanceof Error ? err.message : String(err));
  }
}

async function main(argv: string[]): Promise<number> {
  const { global, rest } = splitGlobalArgs(argv);
  const flags = parseGlobal(global);

  const commandName = rest[0];
  if (!commandName) {
    if (flags.help) {
      process.stdout.write(TOP_HELP + "\n");
      return 0;
    }
    throw new UsageError('Missing command. Run "worthnook --help" for help.');
  }

  const chosen = COMMANDS[commandName];
  if (!chosen) {
    throw new UsageError(`Unknown command "${commandName}". Run "worthnook --help" for help.`);
  }

  // `worthnook --help <command>` prints the top-level help, not the command's.
  if (flags.help && rest.length === 1) {
    process.stdout.write(TOP_HELP + "\n");
    return 0;
  }

  // Parse first: a typo or --help must not need a server URL or a connection.
  const prepared = chosen.prepare(rest.slice(1), flags);

  const config = resolveConfig(flags);
  const household = async (): Promise<Household> => {
    const loaded = await loadHousehold(config);
    configureCurrency(loaded.currencyCode, loaded.minorDigits);
    return loaded;
  };
  await prepared(config, household);
  return 0;
}

const json = process.argv.includes("--json");

main(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((err) => {
    if (err instanceof ShowHelp) {
      process.stdout.write(err.message.replace(/\n?$/, "\n"));
      process.exit(0);
    }
    // Exit 2 for a command line the CLI cannot act on, 1 for anything else.
    if (err instanceof UsageError) {
      writeError(json, { message: err.message, code: "usage" });
      process.exit(2);
    }
    if (err instanceof ConfigError) {
      writeError(json, { message: err.message, code: "config" });
      process.exit(2);
    }
    if (err instanceof ApiError) {
      writeError(json, {
        message: err.status > 0 ? `Server error (${err.status}): ${err.message}` : err.message,
        code: err.code,
        status: err.status,
        details: err.details,
        hint: actionHint(err),
      });
      process.exit(1);
    }
    writeError(json, { message: err instanceof Error ? err.message : String(err) });
    process.exit(1);
  });
