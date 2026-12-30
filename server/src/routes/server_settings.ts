import { type Context, Hono } from "hono";
import { z } from "zod";

import { askModel, runAsk } from "../ai/ask.ts";
import { findChat, sendTestMessage } from "../alerts/telegram.ts";
import type { AppEnv } from "../app.ts";
import { readBackupPointer } from "../backup/online_backup.ts";
import { MODEL_REASONING_EFFORTS } from "../config.ts";
import { sentAlerts } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { chatJson, connectionProblem } from "../llm/client.ts";
import { ownerConfig, readOwnerSettings, saveOwnerSettings } from "../server_settings.ts";
import { operation } from "./operation.ts";

// Settings an owner can change without risk of being locked out. The guard for /api/v1/auth/ keeps agents and members away.
export const serverSettingsRouter = new Hono<AppEnv>();

serverSettingsRouter.use("*", async (c, next) => {
  if (c.get("config").demo) throw new DomainError("The demo's settings cannot be changed.", 403, "demo");
  await next();
});

/** Every value in use. Keys never leave the server, so each says only where it comes from. */
async function view(c: Context<AppEnv>) {
  const db = c.get("db");
  const server = c.get("config");
  const saved = readOwnerSettings(db);
  const config = ownerConfig(db, server);
  const from = (own: string | null | undefined, used: string | undefined) => own ? "saved" : used ? "server" : "none";
  const { failure } = c.get("backupStatus");
  const last = await readBackupPointer(config.backup.dir).catch(() => null);
  return {
    assistant: {
      // On only with something to talk to, so the switch never says more than is true.
      enabled: config.ai.enabled,
      ready: config.ai.enabled,
      baseUrl: config.modelBaseUrl,
      apiKey: from(saved.assistant?.apiKey, config.modelApiKey),
      askModel: config.askModelId,
      parseModel: config.parseModelId,
      answerTokens: config.answerTokens,
      timeoutSeconds: Math.ceil(config.modelTimeoutMs / 1000),
      parseEffort: config.modelParserReasoningEffort,
      perMinute: config.rateLimit.aiPerMinute,
      atOnce: config.rateLimit.aiConcurrent,
    },
    alerts: {
      enabled: saved.alerts?.enabled ?? config.telegram !== undefined,
      botToken: from(saved.alerts?.botToken, server.telegram?.botToken),
      chatId: saved.alerts?.chatId ?? server.telegram?.chatId ?? "",
    },
    backups: { intervalHours: config.backup.intervalHours, keep: config.backup.keep, lastAt: last && Date.parse(last.createdAt), ...(failure && { failure }) },
  };
}

const text = (max: number) => z.string().trim().max(max);
// Omitted keeps the saved key, null removes it.
const secret = text(500).min(1).nullable().optional();
/** A value equal to the server's keeps following the server. */
const own = <T>(value: T, server: T) => value === server ? null : value;

operation(serverSettingsRouter, "GET", "/", "get_server_settings",
  "Read the assistant, alert and backup settings without their keys.", null, async c => c.json(await view(c)));

operation(serverSettingsRouter, "PUT", "/assistant", "update_assistant",
  "Set the assistant's provider, key, models and limits. An empty address or model follows the server's own setting.",
  z.strictObject({
    enabled: z.boolean(),
    baseUrl: text(500).refine(value => {
      if (value === "") return true;
      const url = URL.parse(value);
      return url !== null && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
    }, "Enter an address such as https://openrouter.ai/api/v1."),
    apiKey: secret,
    askModel: text(200),
    parseModel: text(200),
    answerTokens: z.int().min(500).max(64_000),
    timeoutSeconds: z.int().min(1).max(300),
    parseEffort: z.enum(MODEL_REASONING_EFFORTS),
    perMinute: z.int().min(0).max(10_000),
    atOnce: z.int().min(0).max(1000),
  }), async (c, body) => {
    const server = c.get("config");
    const trim = (url: string) => url.replace(/\/+$/, "");
    const address = body.baseUrl !== "" && trim(body.baseUrl) !== trim(server.modelBaseUrl) ? trim(body.baseUrl) : null;
    if (address && !(body.askModel && body.parseModel)) {
      throw new DomainError("Name both models for this address.", 422, "model_required");
    }
    // A key belongs to the address it was saved with.
    const saved = readOwnerSettings(c.get("db")).assistant;
    const apiKey = body.apiKey !== undefined ? body.apiKey : saved?.baseUrl === address ? saved.apiKey : null;
    // A saved address may need no key, as with Ollama.
    const reachable = address !== null || Boolean(apiKey ?? server.modelApiKey);
    if (body.enabled && !reachable && body.apiKey !== null) {
      throw new DomainError("Add an API key to turn the assistant on.", 422, "api_key_required");
    }
    // The server's models are for the server's address, so another address always names its own.
    const model = (value: string, fallback: string) => address ? value : own(value, fallback) || null;
    saveOwnerSettings(c.get("db"), "assistant", () => ({
      // Taking away the last key turns it off.
      enabled: body.enabled && reachable,
      baseUrl: address,
      apiKey,
      askModel: model(body.askModel, server.askModelId),
      parseModel: model(body.parseModel, server.parseModelId),
      answerTokens: own(body.answerTokens, server.answerTokens),
      timeoutSeconds: own(body.timeoutSeconds, Math.ceil(server.modelTimeoutMs / 1000)),
      parseEffort: own(body.parseEffort, server.modelParserReasoningEffort),
      perMinute: own(body.perMinute, server.rateLimit.aiPerMinute),
      atOnce: own(body.atOnce, server.rateLimit.aiConcurrent),
    }));
    return c.json(await view(c));
  });

operation(serverSettingsRouter, "POST", "/assistant/test", "test_assistant",
  "Send each model one short request that holds no ledger data.", z.strictObject({}), async c => {
    const db = c.get("db");
    const config = ownerConfig(db, c.get("config"));
    if (!config.ai.enabled) throw new DomainError("The assistant is off.", 409, "assistant_off");
    const [askError, parseError] = await Promise.all([
      (async () => {
        const messages = [{ role: "user" as const, content: "This is a connection test. Use no tools. Reply with the word OK." }];
        for await (const event of runAsk({ db, config, model: c.get("askModel") ?? askModel(config), messages, abortSignal: c.req.raw.signal })) {
          if (event.type === "error") return event.message;
        }
        return null;
      })(),
      chatJson({ ...config, modelId: config.parseModelId }, {
        route: "test", system: 'Reply with the JSON object {"ok":true}.', user: "This is a connection test.",
      }).then(() => null, (error: unknown) => connectionProblem(error, config.modelBaseUrl) ?? (error instanceof Error ? error.message : String(error))),
    ]);
    return c.json({ askError, parseError });
  }, { optionalBody: true });

operation(serverSettingsRouter, "PUT", "/alerts", "update_alerts",
  "Set the Telegram bot and chat for alerts. An empty chat ID finds whoever last wrote to the bot.",
  z.strictObject({
    enabled: z.boolean(),
    botToken: secret,
    chatId: text(100).regex(/^(-?\d+|@\w+)?$/, "Enter the number of the chat."),
  }), async (c, body) => {
    const db = c.get("db");
    const server = c.get("config").telegram;
    const botToken = body.botToken !== undefined ? body.botToken : readOwnerSettings(db).alerts?.botToken ?? null;
    const token = botToken ?? server?.botToken;
    if (body.enabled && !token) throw new DomainError("Add a bot token to send alerts.", 422, "bot_token_required");
    let { chatId } = body;
    if (body.enabled && token && !chatId) {
      chatId = await findChat(token).catch((error: Error) => {
        throw new DomainError(`${error.message}. Check the bot token.`, 422, "telegram_refused");
      }) ?? "";
      if (!chatId) throw new DomainError("Send your bot a message in Telegram, then save again.", 422, "no_chat");
    }
    const before = ownerConfig(db, c.get("config")).telegram;
    saveOwnerSettings(db, "alerts", () => ({ enabled: body.enabled, botToken, chatId: own(chatId, server?.chatId ?? "") }));
    const after = ownerConfig(db, c.get("config")).telegram;
    // A new chat has seen nothing yet.
    if (after && (after.chatId !== before?.chatId || after.botToken !== before.botToken)) db.delete(sentAlerts).run();
    return c.json(await view(c));
  });

operation(serverSettingsRouter, "POST", "/alerts/test", "test_alerts", "Send a test message to the alert chat.",
  z.strictObject({}), async c => {
    const { telegram } = ownerConfig(c.get("db"), c.get("config"));
    if (!telegram) throw new DomainError("Alerts are off.", 409, "alerts_off");
    const error = await sendTestMessage(telegram).then(() => null, (reason: Error) => reason.message);
    return c.json({ error });
  }, { optionalBody: true });

operation(serverSettingsRouter, "PUT", "/backups", "update_backups",
  "Set how often to back up, in hours, and how many backups to keep. 0 hours turns backups off.",
  z.strictObject({ intervalHours: z.int().min(0).max(168), keep: z.int().min(1).max(1000) }), async (c, body) => {
    const server = c.get("config").backup;
    saveOwnerSettings(c.get("db"), "backups", () => ({
      intervalHours: own(body.intervalHours, server.intervalHours), keep: own(body.keep, server.keep),
    }));
    c.get("onBackupsChanged")();
    return c.json(await view(c));
  });
