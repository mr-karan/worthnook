import type { AppConfig } from "../config.ts";
import type { Alert } from "./alerts.ts";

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

export const checkBot = (bot: Telegram) => telegram(bot, "getChat");

export async function sendAlerts(to: Telegram, alerts: Alert[], publicUrl: string | undefined) {
  const lines = alerts.slice(0, 20).map(alert => "• " + alert.text);
  if (alerts.length > lines.length) lines.push(`And ${alerts.length - lines.length} more.`);
  await telegram(to, "sendMessage", {
    text: ["Worthnook", ...lines, ...(publicUrl ? [`${publicUrl}/app/`] : [])].join("\n"),
    link_preview_options: { is_disabled: true },
  });
}
