import { Hono } from "hono";

import { UnsupportedForeignCurrencyError } from "../ai/currency.ts";
import { entryContext } from "../ai/entry_context.ts";
import { readReceipt, receiptRequest } from "../ai/receipt_reader.ts";
import type { AppEnv } from "../app.ts";
import { DomainError } from "../errors.ts";
import { ownerConfig } from "../server_settings.ts";
import { operation } from "./operation.ts";

// Apart from /ai, because it also works with the assistant off.
export const receiptsRouter = new Hono<AppEnv>();

operation(receiptsRouter, "POST", "/read", "read_receipt",
  "Turn the text of a receipt into an unsaved expense draft: total, payee, category, account and date. The assistant helps if it is on.", receiptRequest, async (c, body) => {
  const db = c.get("db");
  const config = ownerConfig(db, c.get("config"));
  try {
    return c.json(await readReceipt(config.ai.enabled ? { ...config, modelId: config.parseModelId } : null, entryContext(db, body)));
  } catch (error) {
    if (error instanceof UnsupportedForeignCurrencyError) {
      throw new DomainError(`This receipt looks like ${error.currency}. Enter what it cost you in ${error.homeCurrency}.`, 422, "unsupported_currency", { currency: error.currency });
    }
    throw error;
  }
});
