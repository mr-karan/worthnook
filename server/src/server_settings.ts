import { eq } from "drizzle-orm";

import type { PushSettings } from "./alerts/push.ts";
import type { AppConfig, ModelReasoningEffort } from "./config.ts";
import { serverSettings } from "./db/schema.ts";
import { redactFromLogs } from "./log.ts";
import type { DbOrTx } from "./repos/command.ts";

/** What an owner saved in the app. Null follows the server's own setting. */
export interface OwnerSettings {
  assistant: {
    enabled: boolean;
    baseUrl: string | null;
    apiKey: string | null;
    askModel: string | null;
    parseModel: string | null;
    answerTokens: number | null;
    timeoutSeconds: number | null;
    parseEffort: ModelReasoningEffort | null;
    perMinute: number | null;
    atOnce: number | null;
  };
  alerts: { enabled: boolean; botToken: string | null; chatId: string | null };
  backups: { intervalHours: number | null; keep: number | null };
  /** The devices that get notifications, and the key that signs them. */
  push: PushSettings;
  /** The agents and apps a restore paused, until somebody resumes them. src/backup/restore.ts writes it. */
  restored: { paused: string[] };
}

export function readOwnerSettings(db: DbOrTx): Partial<OwnerSettings> {
  const saved = Object.fromEntries(db.select().from(serverSettings).all().map(row => [row.name, row.value])) as Partial<OwnerSettings>;
  redactFromLogs(saved.assistant?.apiKey);
  redactFromLogs(saved.alerts?.botToken);
  redactFromLogs(saved.push?.keys.d);
  return saved;
}

export function saveOwnerSettings<N extends keyof OwnerSettings>(db: DbOrTx, name: N, change: (saved?: OwnerSettings[N]) => OwnerSettings[N]) {
  db.transaction(tx => {
    const row = tx.select().from(serverSettings).where(eq(serverSettings.name, name)).get();
    const value = change(row?.value as OwnerSettings[N] | undefined);
    tx.insert(serverSettings).values({ name, value }).onConflictDoUpdate({ target: serverSettings.name, set: { value } }).run();
  }, { behavior: "immediate" });
}

/** Adds to each token whether a restore is why it is paused. */
export function withRestorePause<T extends { id: string; paused: boolean }>(db: DbOrTx, tokens: T[]) {
  const paused = new Set(readOwnerSettings(db).restored?.paused);
  return tokens.map(token => ({ ...token, pausedByRestore: token.paused && paused.has(token.id) }));
}

/** Somebody has paused or resumed it since, so the restore is no longer the reason. */
export function clearRestorePause(db: DbOrTx, id: string) {
  if (readOwnerSettings(db).restored?.paused.includes(id)) {
    saveOwnerSettings(db, "restored", saved => ({ paused: saved?.paused.filter(other => other !== id) ?? [] }));
  }
}

/** The server's configuration with the owner's saved settings on top. */
export function ownerConfig(db: DbOrTx, config: AppConfig): AppConfig {
  // Everyone is an owner on the public demo, so nothing saved there may redirect its key.
  if (config.demo) return config;
  const { assistant, alerts, backups } = readOwnerSettings(db);
  const merged = { ...config };
  if (assistant) {
    // The server's key belongs to the server's address. Never send it to one typed in the app.
    const modelApiKey = assistant.apiKey ?? (assistant.baseUrl === null ? config.modelApiKey : undefined);
    Object.assign(merged, {
      modelBaseUrl: assistant.baseUrl ?? config.modelBaseUrl,
      modelApiKey,
      askModelId: assistant.askModel ?? config.askModelId,
      parseModelId: assistant.parseModel ?? config.parseModelId,
      answerTokens: assistant.answerTokens ?? config.answerTokens,
      modelTimeoutMs: assistant.timeoutSeconds === null ? config.modelTimeoutMs : assistant.timeoutSeconds * 1000,
      modelParserReasoningEffort: assistant.parseEffort ?? config.modelParserReasoningEffort,
      rateLimit: {
        aiPerMinute: assistant.perMinute ?? config.rateLimit.aiPerMinute,
        aiConcurrent: assistant.atOnce ?? config.rateLimit.aiConcurrent,
      },
      // A saved address may need no key, as with Ollama.
      ai: { enabled: assistant.enabled && (assistant.baseUrl !== null || Boolean(modelApiKey)) },
    } satisfies Partial<AppConfig>);
  }
  if (alerts) {
    const botToken = alerts.botToken ?? config.telegram?.botToken;
    const chatId = alerts.chatId ?? config.telegram?.chatId;
    merged.telegram = alerts.enabled && botToken && chatId ? { botToken, chatId } : undefined;
  }
  if (backups) {
    merged.backup = {
      dir: config.backup.dir,
      intervalHours: backups.intervalHours ?? config.backup.intervalHours,
      keep: backups.keep ?? config.backup.keep,
    };
  }
  return merged;
}
