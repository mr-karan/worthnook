import { startAlerts } from "./alerts/telegram.ts";
import { createApp } from "./app.ts";
import { readOwner } from "./auth/owner.ts";
import { startBackupScheduler } from "./backup/scheduler.ts";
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
import { ensureLedgerSettings } from "./ledger/settings.ts";
import { log } from "./log.ts";

const config = loadConfig();
const db = getDb(config.dbPath);
const sqlite = getSqliteConnection();

migrateAndLog(db, sqlite);
ensureLedgerSettings(db, config);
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

const app = createApp({ db, config });

Bun.serve({
  fetch: (request, server) => app.fetch(request, { server }),
  hostname: config.host,
  port: config.port,
  // Bun closes a connection after 10 idle seconds; a model call sends nothing until it answers, so wait as long as Bun allows.
  idleTimeout: 255,
});

log.info("startup", {
  listeningOn: `http://${config.host}:${config.port}`,
  ...summarizeConfig(config),
});

const backups = config.backup
  ? await startBackupScheduler({ dbPath: config.dbPath, schedule: config.backup })
  : null;
if (!backups) log.info("backup_scheduler_disabled");

void startAlerts(db, config);

// A killed backup leaves its lock file behind and every later run refuses to start.
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  log.info("shutdown", { signal });
  await backups?.stop();
  process.exit(0);
}
process.once("SIGTERM", (signal) => void shutdown(signal));
process.once("SIGINT", (signal) => void shutdown(signal));
