import { inArray } from "drizzle-orm";

import type { BackupStatus } from "../backup/scheduler.ts";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";
import { sentAlerts } from "../db/schema.ts";
import { readSettings } from "../ledger/settings.ts";
import { log } from "../log.ts";
import { ownerConfig } from "../server_settings.ts";
import { type Alert, currentAlerts } from "./alerts.ts";
import { alertMessage, pushDevices, pushTo } from "./push.ts";
import { checkBot, sendAlerts } from "./telegram.ts";

const HOUR_MS = 60 * 60_000;
const FIRST_HOUR = 9, LAST_HOUR = 21;
const BACKUPS_FAILING: Alert = { id: "backup:failed", text: "Worthnook could not back up your data. An owner can see why in Settings, under General." };
const reason = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Sends each alert once, and again only if it goes away and comes back. */
export async function sendNewAlerts(db: Db, config: Pick<AppConfig, "telegram" | "publicUrl">, now = new Date(), extra: Alert[] = []): Promise<void> {
  const hour = Number(new Intl.DateTimeFormat("en", { hour: "numeric", hourCycle: "h23", timeZone: readSettings(db).timezone }).format(now));
  const devices = pushDevices(db);
  if ((!config.telegram && !devices.length) || hour < FIRST_HOUR || hour >= LAST_HOUR) return;
  const alerts = [...extra, ...currentAlerts(db)];
  const sent = new Set(db.select().from(sentAlerts).all().map(row => row.id));
  const fresh = alerts.filter(alert => !sent.has(alert.id));
  const over = [...sent].filter(id => !alerts.some(alert => alert.id === id));
  if (over.length) db.delete(sentAlerts).where(inArray(sentAlerts.id, over)).run();
  if (!fresh.length) return;
  const results = await Promise.allSettled([
    ...(config.telegram ? [sendAlerts(config.telegram, fresh, config.publicUrl)] : []),
    ...devices.map(device => pushTo(db, device, alertMessage(fresh, alerts.length, device.origin))),
  ]);
  const failed = results.filter(result => result.status === "rejected");
  // Trying again would repeat the alert everywhere it did arrive, so only a complete failure is retried.
  if (failed.length === results.length) throw failed[0]!.reason;
  for (const failure of failed) log.error("alerts_failed", { err: reason(failure.reason) });
  db.insert(sentAlerts).values(fresh.map(({ id }) => ({ id }))).onConflictDoNothing().run();
  log.info("alerts_sent", { count: fresh.length });
}

export async function startAlerts(db: Db, config: AppConfig, backups?: BackupStatus): Promise<void> {
  // Read each time, because an owner can change the bot in the app, and anyone can add a device.
  const run = () => sendNewAlerts(db, ownerConfig(db, config), new Date(), backups?.failure ? [BACKUPS_FAILING] : []).catch((error: unknown) => log.error("alerts_failed", { err: reason(error) }));
  setInterval(run, HOUR_MS).unref();
  const { telegram: bot } = ownerConfig(db, config);
  if (!bot && !pushDevices(db).length) return log.info("alerts_disabled");
  if (bot) {
    try {
      // Prove the bot can reach the chat now, not on the day a bill is missed.
      await checkBot(bot);
      log.info("alerts_ready");
    } catch (error) {
      log.error("alerts_failed", { err: reason(error), advice: "Check the bot token and chat ID in Settings, under Alerts, and send the bot a message first." });
      if (!pushDevices(db).length) return;
    }
  }
  await run();
}
