import type { AppConfig } from "../config.ts";
import { aiSettings } from "../db/schema.ts";
import type { DbOrTx } from "../repos/command.ts";

/** The server's configuration with the owner's saved assistant settings on top. */
export function aiConfig(db: DbOrTx, config: AppConfig): AppConfig {
  const saved = db.select().from(aiSettings).get();
  // Everyone is an owner on the public demo, so nothing saved there may redirect its key.
  if (!saved || config.demo) return config;
  // The server's key belongs to the server's address. Never send it to one typed in the app.
  const modelApiKey = saved.apiKey ?? (saved.baseUrl === null ? config.modelApiKey : undefined);
  return {
    ...config,
    modelBaseUrl: saved.baseUrl ?? config.modelBaseUrl,
    modelApiKey,
    askModelId: saved.askModel ?? config.askModelId,
    parseModelId: saved.parseModel ?? config.parseModelId,
    answerTokens: saved.answerTokens ?? config.answerTokens,
    // A saved address may need no key, as with Ollama.
    ai: { enabled: saved.enabled && (saved.baseUrl !== null || Boolean(modelApiKey)) },
  };
}
