import { existsSync } from "node:fs";

import { Database } from "bun:sqlite";

const lockPath = (dbPath: string) => `${dbPath}.running`;

/** Marks the ledger as in use until this process ends. The lock belongs to the process, so a crash or a kill releases it, and it holds between containers sharing the volume. */
export function holdLedger(dbPath: string): Database {
  const lock = new Database(lockPath(dbPath));
  lock.run("PRAGMA busy_timeout = 0");
  try {
    lock.run("BEGIN EXCLUSIVE");
  } catch (error) {
    // A server being replaced may still hold it. Serving matters more than the mark.
    if (!isBusy(error)) throw error;
  }
  return lock;
}

/** Whether a server has this ledger open. It keeps writing to the old file after a restore swaps it, and those entries are lost. */
export function ledgerIsHeld(dbPath: string): boolean {
  if (!existsSync(lockPath(dbPath))) return false;
  const lock = new Database(lockPath(dbPath));
  try {
    lock.run("PRAGMA busy_timeout = 0");
    lock.run("BEGIN EXCLUSIVE");
    lock.run("ROLLBACK");
    return false;
  } catch (error) {
    if (isBusy(error)) return true;
    throw error;
  } finally {
    lock.close();
  }
}

function isBusy(error: unknown): boolean {
  return error instanceof Error && "code" in error && String(error.code).startsWith("SQLITE_BUSY");
}
