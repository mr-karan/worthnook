import { Hono } from "hono";
import { z } from "zod";

import { UnsupportedForeignCurrencyError } from "../ai/currency.ts";
import {
  parseQuickEntry,
  quickEntryRequest,
} from "../ai/quick_entry_parser.ts";
import { transcribe, transcribeRequest, transcribeResponse } from "../ai/transcribe.ts";
import { proposeRules, ruleProposalsRequest, ruleProposalsResponse } from "../ai/rule_proposals.ts";
import type { AppEnv } from "../app.ts";
import { runRulesTraced } from "../rules/engine.ts";
import { readJson, registerContracts } from "./_fields.ts";
import { quickEntryResponse } from "./_responses.ts";
import { jsonError } from "../errors.ts";

export const aiRouter = new Hono<AppEnv>();

aiRouter.post("/quick-entry/parse", async (c) => {
  const config = c.get("config");
  const parsed = quickEntryRequest.parse(await readJson(c));
  try {
    const result = await parseQuickEntry(config, parsed);
    const { txn: ruled } = runRulesTraced(c.get("db"), {
      payeeName: result.payeeName, categoryId: null,
      notes: result.notes, accountId: result.accountId,
      amountCents: result.isIncome ? result.amountCents : -result.amountCents,
      date: result.date ?? parsed.today,
    });
    return c.json({ ...result, categoryId: ruled.categoryId ?? result.categoryId });
  } catch (e) {
    if (e instanceof UnsupportedForeignCurrencyError) {
      return jsonError(c, 422, "unsupported_currency", e.message, { currency: e.currency });
    }
    throw e;
  }
});

aiRouter.post("/transcribe", async (c) => {
  const request = transcribeRequest.parse(await readJson(c));
  return c.json({ transcript: await transcribe(c.get("config"), c.get("db"), request) } satisfies z.infer<typeof transcribeResponse>);
});

aiRouter.post("/rule-proposals", async (c) => {
  const request = ruleProposalsRequest.parse(await readJson(c));
  return c.json(await proposeRules(c.get("db"), c.get("config"), request));
});

registerContracts("/api/v1/ai", {
  "POST /quick-entry/parse": { summary: "Parse a quick-entry draft", body: quickEntryRequest,
    description: "Uses the configured model to turn dictated text or a receipt image into an uncommitted draft. Deterministic server rules and category memory take precedence over the model's category hint. The caller must ask a person to review before saving.",
    errors: { 422: { description: "The draft names a currency the household cannot book without conversion.", codes: ["unsupported_currency"], fields: { currency: z.string() } } },
    responses: { 200: quickEntryResponse } },
  "POST /transcribe": { summary: "Transcribe a spoken note", body: transcribeRequest,
    description: "Sends the recording to the configured speech-to-text provider with the household's payee and category names as vocabulary, and returns the transcript. The server neither stores nor logs the audio or the text. Pass the transcript to POST /quick-entry/parse and ask a person to review the draft.",
    errors: {
      400: { description: "The recording is not a readable file of the stated format.", codes: ["audio_unreadable"] },
      413: { description: "The recording is larger than 4 MiB.", codes: ["audio_too_large"] },
      422: { description: "The recording is longer than 60 seconds.", codes: ["audio_too_long"] },
      503: { description: "This server has no speech-to-text provider configured.", codes: ["transcription_unavailable"] },
    },
    responses: { 200: transcribeResponse } },
  "POST /rule-proposals": { summary: "Suggest rules from examples", body: ruleProposalsRequest,
    description: "Returns draft rule suggestions for a person to review. It does not write rules.",
    responses: { 200: ruleProposalsResponse } },
});
