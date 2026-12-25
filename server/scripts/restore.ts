import {
  restoreGeneration,
  type RestoreOptions,
} from "../src/backup/restore.ts";

function parseRestoreArgs(argv: string[]): RestoreOptions {
  let from = "";
  let to = "";
  let force = false;

  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    if (flag === undefined) continue;
    if (flag === "--help" || flag === "-h") throw new Error(usage());
    if (flag === "--force") {
      force = true;
      continue;
    }
    if (flag !== "--from" && flag !== "--to") {
      throw new Error(`Unknown argument: ${flag}\n\n${usage()}`);
    }
    const value = argv[++index];
    if (!value || value.startsWith("--"))
      throw new Error(`${flag} requires a path`);
    if (flag === "--from") {
      if (from) throw new Error("--from may only be supplied once");
      from = value;
    } else {
      if (to) throw new Error("--to may only be supplied once");
      to = value;
    }
  }
  if (!from || !to) throw new Error(usage());
  return { from, to, force };
}

function usage(): string {
  return [
    "Usage: bun run db:restore -- --from GENERATION_DIR --to DB_PATH [--force]",
    "",
    "Verifies the snapshot's size, SHA-256 and integrity before it writes DB_PATH.",
    "Stop the server first. --force replaces an existing DB_PATH: it moves DB_PATH",
    "and its -wal and -shm sidecars aside, and deletes them only after the restored",
    "file is in place and verified.",
  ].join("\n");
}

try {
  const result = await restoreGeneration(parseRestoreArgs(process.argv.slice(2)));
  process.stdout.write(
    `Restored ${result.database} from generation ${result.generation} (${result.bytes} bytes, sha256 ${result.sha256}, integrity ok, API tokens paused)\n`,
  );
} catch (error) {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
