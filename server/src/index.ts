import { createApp } from "./app.ts";
import { loadOrCreateSessionSecret } from "./auth/secret.ts";
import { createWebAuth } from "./auth/sessions.ts";
import { isInstallClaimed } from "./auth/users.ts";
import { startBackupScheduler } from "./backup/scheduler.ts";
import { loadConfig, summarizeConfig } from "./config.ts";
import {
  configureSqliteConnection,
  getDb,
  getSqliteConnection,
  optimizeSqlite,
  scheduleSqliteOptimize,
} from "./db/index.ts";
import { migrateAndLog } from "./db/migrate.ts";
import { log } from "./log.ts";
import { ensureLedgerCurrency } from "./ledger/currency.ts";

const config = loadConfig();
const db = getDb(config.dbPath);
const sqlite = getSqliteConnection();

migrateAndLog(db, sqlite);
ensureLedgerCurrency(db, config);
// Migrations can change connection pragmas: reassert production durability, then run SQLite's
// startup optimize and daily bounded planner maintenance.
configureSqliteConnection(sqlite);
optimizeSqlite(sqlite, true);
scheduleSqliteOptimize(sqlite);

const web = createWebAuth({
  db,
  policy: config.webSession,
  secret: loadOrCreateSessionSecret(config.dataDir),
});
if (!isInstallClaimed(db)) {
  log.warn("setup_required", { advice: "Open /app/ to create the first admin. Keep the instance private until setup is complete." });
}

const app = createApp({
  db,
  config,
  web,
});

Bun.serve({
  fetch: (request, server) => app.fetch(request, { server }),
  hostname: config.host,
  port: config.port,
  // Bun closes a connection after 10 idle seconds by default. A model call
  // sends nothing until it answers, so wait as long as Bun allows.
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

// Let a backup in progress finish so it releases its lock file; a killed run
// leaves the lock behind and every later run refuses to start.
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  log.info("shutdown", { signal });
  await backups?.stop();
  process.exit(0);
}
process.once("SIGTERM", (signal) => void shutdown(signal));
process.once("SIGINT", (signal) => void shutdown(signal));
