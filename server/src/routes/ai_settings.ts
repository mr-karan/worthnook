import { type Context, Hono } from "hono";
import { z } from "zod";

import { askModel, runAsk } from "../ai/ask.ts";
import { aiConfig } from "../ai/settings.ts";
import type { AppEnv } from "../app.ts";
import { aiSettings } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { chatJson } from "../llm/client.ts";
import { operation } from "./operation.ts";

export const aiSettingsRouter = new Hono<AppEnv>();

aiSettingsRouter.use("*", async (c, next) => {
  if (c.get("config").demo) throw new DomainError("The demo's assistant cannot be changed.", 403, "demo");
  await next();
});

function view(c: Context<AppEnv>) {
  const db = c.get("db");
  const saved = db.select().from(aiSettings).get();
  const config = aiConfig(db, c.get("config"));
  return {
    enabled: saved?.enabled ?? true,
    /** On, with something to talk to. */
    ready: config.ai.enabled,
    baseUrl: config.modelBaseUrl,
    /** Where the key comes from. The key itself never leaves the server. */
    key: saved?.apiKey ? "saved" : config.modelApiKey ? "server" : "none",
    askModel: config.askModelId,
    parseModel: config.parseModelId,
    answerTokens: config.answerTokens,
  };
}

const text = (max: number) => z.string().trim().max(max);
const model = text(200);

operation(aiSettingsRouter, "GET", "/", "get_ai_settings", "Read the assistant's settings without its key.", null, c => c.json(view(c)));

operation(aiSettingsRouter, "PUT", "/", "update_ai_settings",
  "Set the assistant's provider, key, models and answer limit. An empty value follows the server's own setting.",
  z.strictObject({
    enabled: z.boolean(),
    baseUrl: text(500).refine(value => {
      if (value === "") return true;
      const url = URL.parse(value);
      return url !== null && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
    }, "Enter an address such as https://openrouter.ai/api/v1."),
    // Omitted keeps the saved key, null removes it.
    apiKey: text(500).min(1).nullable().optional(),
    askModel: model,
    parseModel: model,
    answerTokens: z.int().min(500).max(64_000),
  }), (c, body) => {
    const db = c.get("db");
    const server = c.get("config");
    const trim = (url: string) => url.replace(/\/+$/, "");
    const own = body.baseUrl !== "" && trim(body.baseUrl) !== trim(server.modelBaseUrl);
    if (own && !(body.askModel && body.parseModel)) {
      throw new DomainError("Name both models for this address.", 422, "model_required");
    }
    db.transaction(tx => {
      const saved = tx.select().from(aiSettings).get();
      const baseUrl = own ? trim(body.baseUrl) : null;
      const keep = saved?.baseUrl === baseUrl ? saved.apiKey : null;
      const values = {
        enabled: body.enabled,
        baseUrl,
        // A key belongs to the address it was saved with.
        apiKey: body.apiKey === undefined ? keep : body.apiKey,
        askModel: own || body.askModel !== server.askModelId ? body.askModel || null : null,
        parseModel: own || body.parseModel !== server.parseModelId ? body.parseModel || null : null,
        answerTokens: body.answerTokens === server.answerTokens ? null : body.answerTokens,
      };
      tx.insert(aiSettings).values({ id: "household", ...values }).onConflictDoUpdate({ target: aiSettings.id, set: values }).run();
    }, { behavior: "immediate" });
    return c.json(view(c));
  });

operation(aiSettingsRouter, "POST", "/test", "test_ai_settings",
  "Send each model one short request that holds no ledger data.", z.strictObject({}), async c => {
    const db = c.get("db");
    const config = aiConfig(db, c.get("config"));
    if (!config.ai.enabled) throw new DomainError("The assistant is off.", 409, "ai_off");
    const [ask, parse] = await Promise.all([
      (async () => {
        const messages = [{ role: "user" as const, content: "This is a connection test. Use no tools. Reply with the word OK." }];
        for await (const event of runAsk({ db, config, model: c.get("askModel") ?? askModel(config), messages, abortSignal: c.req.raw.signal })) {
          if (event.type === "error") return event.message;
        }
        return null;
      })(),
      chatJson({ ...config, modelId: config.parseModelId }, {
        route: "test", system: 'Reply with the JSON object {"ok":true}.', user: "This is a connection test.",
      }).then(() => null, (error: unknown) => error instanceof Error ? error.message : String(error)),
    ]);
    return c.json({ askError: ask, parseError: parse });
  }, { optionalBody: true });
