import { Hono } from "hono";

import { askModel, askRequest, runAsk } from "../ai/ask.ts";
import { UnsupportedForeignCurrencyError } from "../ai/currency.ts";
import { entryContext } from "../ai/entry_context.ts";
import { parseQuickEntry, quickEntryRequest } from "../ai/quick_entry_parser.ts";
import { ownerConfig } from "../server_settings.ts";
import type { AppEnv } from "../app.ts";
import { DomainError } from "../errors.ts";
import { operation } from "./operation.ts";

export const aiRouter = new Hono<AppEnv>();

/** A draft for a person to review; nothing is written. */
operation(aiRouter, "POST", "/parse", "parse_expense",
  "Parse text into an unsaved expense draft using the configured model.", quickEntryRequest, async (c, body) => {
  const db = c.get("db");
  try {
    const config = ownerConfig(db, c.get("config"));
    return c.json(await parseQuickEntry({ ...config, modelId: config.parseModelId }, entryContext(db, body)));
  } catch (error) {
    if (error instanceof UnsupportedForeignCurrencyError) {
      throw new DomainError(error.message, 422, "unsupported_currency", { currency: error.currency });
    }
    throw error;
  }
});

/** Read-only Q&A over the ledger as server-sent events: `tool`, `delta`, then one `done` or `error`. */
operation(aiRouter, "POST", "/ask", "ask",
  "Stream a read-only answer using the configured model.", askRequest, async (c, { messages }) => {
  const config = ownerConfig(c.get("db"), c.get("config"));
  const events = runAsk({
    db: c.get("db"),
    config,
    model: c.get("askModel") ?? askModel(config),
    messages,
    abortSignal: c.req.raw.signal,
  });
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await events.next();
      if (next.done) controller.close();
      else controller.enqueue(encoder.encode(`data: ${JSON.stringify(next.value)}\n\n`));
    },
    async cancel() {
      await events.return(undefined);
    },
  });
  return new Response(body, {
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" },
  });
});
