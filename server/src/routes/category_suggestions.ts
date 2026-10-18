import { Hono } from "hono";
import { z } from "zod";

import { categoriseTransactions } from "../ai/category_suggestions.ts";
import type { AppEnv } from "../app.ts";
import { readJson, registerContracts } from "./_fields.ts";

export const categorySuggestionsRouter = new Hono<AppEnv>();

const request = z.strictObject({ transactionIds: z.array(z.string().min(1)).min(1).max(50) });
const response = z.object({ suggestions: z.array(z.object({
  transactionId: z.string(),
  categoryId: z.string().nullable(),
  source: z.enum(["rule", "learned", "dictionary", "history", "model", "none"]),
  confidence: z.number().min(0).max(1),
  confidenceLevel: z.enum(["high", "medium", "low"]),
  reason: z.string().max(80),
})) });

categorySuggestionsRouter.post("/category-suggestions", async (c) => {
  const body = request.parse(await readJson(c));
  return c.json(await categoriseTransactions(c.get("db"), c.get("config"), body.transactionIds));
});

registerContracts("/api/v1/ai", {
  "POST /category-suggestions": { body: request, responses: { 200: response } },
});
