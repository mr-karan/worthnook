import {
  POINTER_NAME,
  createOnlineBackup,
  type BackupOptions,
} from "../src/backup/online_backup.ts";

function parseBackupArgs(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): BackupOptions {
  let outputDir = "";
  const databases: string[] = [];

  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    if (flag === undefined) continue;
    if (flag === "--help" || flag === "-h") {
      throw new Error(usage());
    }
    if (!["--output-dir", "--database"].includes(flag)) {
      throw new Error(`Unknown argument: ${flag}\n\n${usage()}`);
    }
    const value = argv[++index];
    if (!value || value.startsWith("--"))
      throw new Error(`${flag} requires a path`);
    if (flag === "--output-dir") {
      if (outputDir) throw new Error("--output-dir may only be supplied once");
      outputDir = value;
    } else if (flag === "--database") {
      databases.push(value);
    }
  }

  return { outputDir, databases, env };
}

function usage(): string {
  return [
    "Usage: bun run db:backup -- --output-dir PATH [options]",
    "",
    "Options:",
    "  --database PATH           SQLite database to back up (repeatable)",
    "",
    "Without --database, WORTHNOOK_DB_PATH or /data/worthnook.db is required.",
  ].join("\n");
}

try {
  const manifest = await createOnlineBackup(
    parseBackupArgs(process.argv.slice(2)),
  );
  process.stdout.write(`Generation ${manifest.generation}\n`);
  for (const database of manifest.databases) {
    process.stdout.write(
      `Backed up ${database.source} -> ${database.destination} (${database.bytes} bytes, integrity ${database.integrity})\n`,
    );
  }
  process.stdout.write(`Published ${POINTER_NAME}\n`);
} catch (error) {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
