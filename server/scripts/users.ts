// Owner recovery on the host. A password comes from an echo-off prompt or one line on stdin, never argv or env.

import { passwordField, readOwner, setOwnerPassword } from "../src/auth/owner.ts";
import { revokeSessions } from "../src/auth/sessions.ts";
import { loadConfig } from "../src/config.ts";
import { getDb, getSqliteConnection } from "../src/db/index.ts";
import { migrateAndLog } from "../src/db/migrate.ts";
import { sessions } from "../src/db/schema.ts";
import { ensureLedgerSettings } from "../src/ledger/settings.ts";
import { nowMs } from "../src/time.ts";
import { gt } from "drizzle-orm";

const USAGE = `Usage:
  bun scripts/users.ts status
  bun scripts/users.ts passwd [--password-stdin]`;

/** Reads one line with echo off; Ctrl-C aborts. */
async function readHiddenLine(prompt: string): Promise<string> {
  process.stderr.write(prompt);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  let line = "";
  try {
    for await (const chunk of process.stdin) {
      for (const char of String(chunk)) {
        if (char === "\u0003") throw new Error("Cancelled. Nothing was changed.");
        if (char === "\r" || char === "\n") return line;
        line = char === "\u007f" ? line.slice(0, -1) : line + char;
      }
    }
    return line;
  } finally {
    process.stdin.setRawMode(false);
    process.stdin.pause();
    process.stderr.write("\n");
  }
}

async function readNewPassword(fromStdin: boolean): Promise<string> {
  let password: string;
  if (fromStdin) {
    if (process.stdin.isTTY) throw new Error("--password-stdin reads a pipe. In a terminal, leave out the flag.");
    const text = await Bun.stdin.text();
    password = text.replace(/\r?\n$/, "");
    if (password.includes("\n")) throw new Error("Send one line on stdin. Nothing was changed.");
  } else {
    if (!process.stdin.isTTY) throw new Error("Refusing to read a password from a pipe without --password-stdin.");
    password = await readHiddenLine("New owner password: ");
    if (await readHiddenLine("Type it again: ") !== password) throw new Error("The two entries differ. Nothing was changed.");
  }
  const checked = passwordField.safeParse(password);
  if (!checked.success) throw new Error(`Password: ${checked.error.issues[0]?.message}. Nothing was changed.`);
  return checked.data;
}

const [command, ...rest] = process.argv.slice(2);
const config = loadConfig();
const db = getDb(config.dbPath);
migrateAndLog(db, getSqliteConnection());
ensureLedgerSettings(db, config);

try {
  if (command === "status") {
    const owner = readOwner(db);
    const live = db.select().from(sessions).where(gt(sessions.expiresAt, nowMs())).all().length;
    console.log(owner ? `owner ${owner.username} (${owner.name}), ${live} live session(s)` : "no owner yet: open /app/ to set one up");
  } else if (command === "passwd") {
    if (!readOwner(db)) throw new Error("No owner yet: open /app/ to set one up.");
    await setOwnerPassword(db, await readNewPassword(rest.includes("--password-stdin")));
    revokeSessions(db);
    console.error("Password changed. Every session was signed out.");
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
