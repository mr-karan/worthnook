import { startAlerts } from "./alerts/send.ts";
import { createApp } from "./app.ts";
import { readOwner } from "./auth/owner.ts";
import { holdLedger } from "./backup/running.ts";
import { type BackupStatus, nothingToBackUp, startBackupScheduler } from "./backup/scheduler.ts";
import { loadConfig, summarizeConfig } from "./config.ts";
import {
  configureSqliteConnection,
  getDb,
  getSqliteConnection,
  optimizeSqlite,
  scheduleSqliteOptimize,
} from "./db/index.ts";
import { validateProjectedState } from "./db/integrity.ts";
import { migrateAndLog } from "./db/migrate.ts";
import { ensureLedgerSettings, readSettings } from "./ledger/settings.ts";
import { log, warnOfUnknownLevel } from "./log.ts";
import { ownerConfig } from "./server_settings.ts";
import { orExit } from "./startup.ts";

warnOfUnknownLevel();
const config = orExit(loadConfig);
const db = orExit(() => getDb(config.dbPath));
// Kept in a variable so the lock lasts as long as the process.
const running = holdLedger(config.dbPath);
const sqlite = getSqliteConnection();

orExit(() => {
  migrateAndLog(db, sqlite);
  ensureLedgerSettings(db, config);
});
try {
  validateProjectedState(db);
} catch (error) {
  log.error("startup_integrity_warning", {
    message: error instanceof Error ? error.message : String(error),
    advice: "Existing ledger failed startup integrity check; writes remain guarded by recordCommand.",
  });
}
// Migrations can change connection pragmas, so production durability is reasserted after them.
configureSqliteConnection(sqlite);
optimizeSqlite(sqlite, true);
scheduleSqliteOptimize(sqlite);

if (readOwner(db) === null) {
  log.warn("setup_required", { advice: "Open /app/ to create the owner login. Keep the instance private until setup is complete." });
}

const backupStatus: BackupStatus = { failure: null };
let rescheduling: Promise<void> = Promise.resolve();
let backups = await scheduleBackups();
const app = createApp({
  db,
  config,
  backupStatus,
  // One at a time: a new schedule waits for a backup still being written.
  onBackupsChanged: () => {
    rescheduling = rescheduling.then(async () => {
      await backups?.stop();
      backups = await scheduleBackups();
    });
  },
});

Bun.serve({
  fetch: (request, server) => app.fetch(request, { server }),
  hostname: config.host,
  port: config.port,
  // Bun closes a connection after 10 idle seconds; a model call sends nothing until it answers, so wait as long as Bun allows.
  idleTimeout: 255,
});

log.info("startup", {
  listeningOn: `http://${config.host}:${config.port}`,
  ...summarizeConfig(ownerConfig(db, config)),
  // The ledger's own, which an owner can change in the app.
  timezone: readSettings(db).timezone,
});

void startAlerts(db, config, backupStatus);

async function scheduleBackups() {
  const schedule = ownerConfig(db, config).backup;
  if (schedule.intervalHours > 0) return startBackupScheduler({ dbPath: config.dbPath, schedule, status: backupStatus, skip: () => nothingToBackUp(db) });
  log.info("backup_scheduler_disabled");
  return null;
}

// A killed backup leaves its lock file behind and every later run refuses to start.
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  log.info("shutdown", { signal });
  await rescheduling;
  await backups?.stop();
  running.close();
  process.exit(0);
}
process.once("SIGTERM", (signal) => void shutdown(signal));
process.once("SIGINT", (signal) => void shutdown(signal));
