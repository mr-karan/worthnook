import { inArray } from "drizzle-orm";

import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";
import { sentAlerts } from "../db/schema.ts";
import { readSettings } from "../ledger/settings.ts";
import { log } from "../log.ts";
import { ownerConfig } from "../server_settings.ts";
import { currentAlerts } from "./alerts.ts";

const HOUR_MS = 60 * 60_000;
const FIRST_HOUR = 9, LAST_HOUR = 21;

type Telegram = NonNullable<AppConfig["telegram"]>;

/** Errors name the status only: the URL holds the bot token. */
async function telegram({ botToken, chatId }: Telegram, method: string, body: object = {}) {
  const response = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, ...body }), signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!response?.ok) throw new Error(response ? `Telegram answered ${response.status}` : "Could not reach Telegram");
  return response.json() as Promise<{ result?: unknown }>;
}

export const sendTestMessage = (to: Telegram) =>
  telegram(to, "sendMessage", { text: "Worthnook will message you here when something needs attention." });

/** The person who last wrote to the bot, so nobody has to look up a chat number. */
export async function findChat(botToken: string): Promise<string | null> {
  const { result } = await telegram({ botToken, chatId: "" }, "getUpdates");
  const updates = Array.isArray(result) ? result as { message?: { chat?: { id?: number } } }[] : [];
  const id = updates.findLast(update => update.message?.chat?.id !== undefined)?.message?.chat?.id;
  return id === undefined ? null : String(id);
}

/** Sends each alert once, and again only if it goes away and comes back. */
export async function sendNewAlerts(db: Db, config: Pick<AppConfig, "telegram" | "publicUrl">, now = new Date()): Promise<void> {
  const hour = Number(new Intl.DateTimeFormat("en", { hour: "numeric", hourCycle: "h23", timeZone: readSettings(db).timezone }).format(now));
  if (!config.telegram || hour < FIRST_HOUR || hour >= LAST_HOUR) return;
  const alerts = currentAlerts(db);
  const sent = new Set(db.select().from(sentAlerts).all().map(row => row.id));
  const fresh = alerts.filter(alert => !sent.has(alert.id));
  const over = [...sent].filter(id => !alerts.some(alert => alert.id === id));
  if (over.length) db.delete(sentAlerts).where(inArray(sentAlerts.id, over)).run();
  if (!fresh.length) return;
  const lines = fresh.slice(0, 20).map(alert => "• " + alert.text);
  if (fresh.length > lines.length) lines.push(`And ${fresh.length - lines.length} more.`);
  await telegram(config.telegram, "sendMessage", {
    text: ["Worthnook", ...lines, ...(config.publicUrl ? [`${config.publicUrl}/app/`] : [])].join("\n"),
    link_preview_options: { is_disabled: true },
  });
  db.insert(sentAlerts).values(fresh.map(({ id }) => ({ id }))).onConflictDoNothing().run();
  log.info("alerts_sent", { count: fresh.length });
}

export async function startAlerts(db: Db, config: AppConfig): Promise<void> {
  // Read each time, because an owner can change the bot in the app.
  const run = () => sendNewAlerts(db, ownerConfig(db, config)).catch((error: unknown) =>
    log.error("alerts_failed", { err: error instanceof Error ? error.message : String(error) }));
  setInterval(run, HOUR_MS).unref();
  const { telegram: bot } = ownerConfig(db, config);
  if (!bot) return log.info("alerts_disabled");
  try {
    // Prove the bot can reach the chat now, not on the day a bill is missed.
    await telegram(bot, "getChat");
    log.info("alerts_ready");
  } catch (error) {
    log.error("alerts_failed", { err: error instanceof Error ? error.message : String(error), advice: "Check the bot token and chat ID in Settings, under Alerts, and send the bot a message first." });
    return;
  }
  await run();
}
