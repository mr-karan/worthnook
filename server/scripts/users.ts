// Owner recovery on the host. A password comes from an echo-off prompt or one line on stdin, never argv or env.

import { hashPassword, PASSWORD_MAX_CHARS, PASSWORD_MIN_CHARS, passwordField, userFields } from "../src/auth/owner.ts";
import { revokeSessions } from "../src/auth/sessions.ts";
import { loadConfig } from "../src/config.ts";
import { getDb, getSqliteConnection } from "../src/db/index.ts";
import { migrateAndLog } from "../src/db/migrate.ts";
import { sessions, users } from "../src/db/schema.ts";
import { ensureLedgerSettings } from "../src/ledger/settings.ts";
import { orExit } from "../src/startup.ts";
import { nowMs } from "../src/time.ts";
import { and, eq, gt } from "drizzle-orm";

const USAGE = `Usage:
  bun scripts/users.ts status
  bun scripts/users.ts passwd [username] [--password-stdin]`;

/** Reads one line per prompt with echo off. Ctrl-C and Ctrl-D abort. One loop reads them all, because leaving it closes stdin. */
async function readHiddenLines(...prompts: string[]): Promise<string[]> {
  const lines = [""];
  process.stdin.setEncoding("utf8");
  process.stdin.setRawMode(true);
  process.stderr.write(prompts[0]!);
  try {
    for await (const chunk of process.stdin) {
      for (const char of String(chunk)) {
        const line = lines.at(-1)!;
        if (char === "\u0003" || char === "\u0004") throw new Error("Cancelled. Nothing was changed.");
        if (char !== "\r" && char !== "\n") {
          lines[lines.length - 1] = char === "\u007f" || char === "\b" ? Array.from(line).slice(0, -1).join("") : line + char;
        } else {
          if (lines.length === prompts.length) return lines;
          process.stderr.write("\n" + prompts[lines.length]);
          lines.push("");
        }
      }
    }
    throw new Error("The terminal closed. Nothing was changed.");
  } finally {
    process.stdin.setRawMode(false);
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
    const [typed, again] = await readHiddenLines("New password: ", "Type it again: ");
    if (again !== typed) throw new Error("The two entries differ. Nothing was changed.");
    password = typed!;
  }
  const checked = passwordField.safeParse(password);
  if (!checked.success) throw new Error(`Use ${PASSWORD_MIN_CHARS} to ${PASSWORD_MAX_CHARS} characters. Nothing was changed.`);
  return checked.data;
}

const [command, ...rest] = process.argv.slice(2);
const db = orExit(() => {
  const config = loadConfig();
  const db = getDb(config.dbPath);
  migrateAndLog(db, getSqliteConnection());
  ensureLedgerSettings(db, config);
  return db;
});

try {
  if (command === "status") {
    const household = db.select(userFields).from(users).all();
    if (!household.length) console.log("no owner yet: open /app/ to set one up");
    for (const user of household) {
      const live = db.select().from(sessions).where(and(eq(sessions.userId, user.id), gt(sessions.expiresAt, nowMs()))).all();
      console.log(`${user.role} ${user.username} (${user.name}), ${live.length} live session(s)`);
    }
  } else if (command === "passwd") {
    const names = rest.filter(arg => arg !== "--password-stdin");
    if (names.length > 1) throw new Error(USAGE);
    const candidates = db.select(userFields).from(users)
      .where(names[0] ? eq(users.username, names[0].toLowerCase()) : eq(users.role, "owner")).all();
    const user = candidates[0];
    if (!user || candidates.length !== 1) throw new Error("Add the username of one person in the household. Run user:status to list them.");
    const passwordHash = await hashPassword(await readNewPassword(rest.includes("--password-stdin")));
    db.transaction(tx => {
      if (!tx.update(users).set({ passwordHash, updatedAt: nowMs() }).where(eq(users.id, user.id)).returning().get()) {
        throw new Error("User no longer exists.");
      }
      revokeSessions(tx, user.id);
    });
    console.error(`Password changed. Signed out all sessions for ${user.username}.`);
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
