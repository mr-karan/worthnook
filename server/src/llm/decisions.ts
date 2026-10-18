import { z } from "zod";

import type { AppConfig } from "../config.ts";
import { LlmHttpError, LlmOutputError } from "./client.ts";
import { observedCall } from "./observed.ts";

/// Decision models: calibrated probabilities for closed judgements, not extraction (amounts,
/// payees and dates stay with chatJson). Callers fall back to chatJson on any error thrown here.
///
/// Two wire shapes behind one interface, chosen by base URL: OpenRouter's `POST {base}/decisions`
/// under /api/alpha (questions keyed by name, `criteria` per option) and OpenAI's under /v1
/// (questions array, `choices` with descriptions).

export type DecisionQuestion =
  | { type: "choice"; name: string; instructions: string; options: { value: string; guidance: string }[] }
  | { type: "predicate"; name: string; instructions: string; whenTrue: string; whenFalse: string };

export type DecisionAnswer =
  | { type: "choice"; probabilities: Map<string, number> }
  | { type: "predicate"; probability: number }
  | { type: "refusal" };

export interface DecisionResult {
  answers: Map<string, DecisionAnswer>;
  /** The versioned model id that answered, when the provider reports it. */
  model: string | null;
  inputTokens: number | null;
  costUsd: number | null;
}

const probability = z.number().min(0).max(1);
const openRouterResponse = z.object({
  model: z.string(),
  answers: z.record(z.string(), z.discriminatedUnion("type", [
    z.object({ type: z.literal("choice"), probabilities: z.record(z.string(), probability) }),
    z.object({ type: z.literal("noul"), noul: probability }),
    z.object({ type: z.literal("refusal") }),
  ])),
  usage: z.object({ input_tokens: z.number().int(), cost: z.number().optional() }),
});
const openAiResponse = z.object({
  answers: z.array(z.discriminatedUnion("type", [
    z.object({ type: z.literal("choice"), name: z.string(), probabilities: z.array(z.object({ value: z.string(), probability })) }),
    z.object({ type: z.literal("predicate"), name: z.string(), probability }),
    z.object({ type: z.literal("refusal"), name: z.string() }),
  ])),
  usage: z.object({ input_tokens: z.number().int().optional() }).optional(),
});

function isOpenRouter(baseUrl: string): boolean {
  return new URL(baseUrl).hostname.endsWith("openrouter.ai");
}

function requestBody(baseUrl: string, model: string, state: unknown, questions: DecisionQuestion[]): unknown {
  if (isOpenRouter(baseUrl)) {
    return {
      model, state,
      questions: Object.fromEntries(questions.map((question) => [question.name, question.type === "choice"
        ? { type: "choice", instructions: question.instructions, criteria: Object.fromEntries(question.options.map((option) => [option.value, option.guidance])) }
        : { type: "noul", instructions: question.instructions, criteria: { true: question.whenTrue, false: question.whenFalse } }])),
    };
  }
  return {
    model,
    input: typeof state === "string" ? state : JSON.stringify(state),
    questions: questions.map((question) => question.type === "choice"
      ? { type: "choice", name: question.name, instructions: question.instructions, choices: question.options.map((option) => ({ value: option.value, description: option.guidance })) }
      : { type: "predicate", name: question.name, instructions: `${question.instructions}\nTrue: ${question.whenTrue}\nFalse: ${question.whenFalse}` }),
  };
}

function parseAnswers(baseUrl: string, body: unknown): DecisionResult {
  if (isOpenRouter(baseUrl)) {
    const parsed = openRouterResponse.safeParse(body);
    if (!parsed.success) throw new LlmOutputError("Decisions API returned an unexpected body");
    return {
      model: parsed.data.model,
      inputTokens: parsed.data.usage.input_tokens,
      costUsd: parsed.data.usage.cost ?? null,
      answers: new Map(Object.entries(parsed.data.answers).map(([name, answer]): [string, DecisionAnswer] => [name,
        answer.type === "choice" ? { type: "choice", probabilities: new Map(Object.entries(answer.probabilities)) }
          : answer.type === "noul" ? { type: "predicate", probability: answer.noul } : { type: "refusal" }])),
    };
  }
  const parsed = openAiResponse.safeParse(body);
  if (!parsed.success) throw new LlmOutputError("Decisions API returned an unexpected body");
  return {
    model: null,
    inputTokens: parsed.data.usage?.input_tokens ?? null,
    costUsd: null,
    answers: new Map(parsed.data.answers.map((answer): [string, DecisionAnswer] => [answer.name,
      answer.type === "choice" ? { type: "choice", probabilities: new Map(answer.probabilities.map((item) => [item.value, item.probability])) }
        : answer.type === "predicate" ? { type: "predicate", probability: answer.probability } : { type: "refusal" }])),
  };
}

export async function decide(
  config: AppConfig,
  opts: { route: string; state: unknown; questions: DecisionQuestion[] },
): Promise<DecisionResult> {
  const decisions = config.decisions;
  if (!decisions) throw new Error("Decisions API is not configured");
  // Route, model, timing and outcome only: never the state or the questions.
  return observedCall({
    event: "ai_decision",
    name: "Decisions request",
    timeoutMs: config.modelTimeoutMs,
    fields: { route: opts.route, model: decisions.model },
    send: (signal) => fetch(`${decisions.baseUrl.replace(/\/$/, "")}/decisions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${decisions.apiKey}`, accept: "application/json" },
      body: JSON.stringify(requestBody(decisions.baseUrl, decisions.model, opts.state, opts.questions)),
      signal,
    }),
    httpError: async (r) => new LlmHttpError(r.status, `Decisions ${r.status}: ${(await r.text()).slice(0, 200)}`),
    read: async (r, note) => {
      const result = parseAnswers(decisions.baseUrl, await r.json().catch(() => null));
      note({ resolvedModel: result.model ?? undefined, inputTokens: result.inputTokens ?? undefined });
      return result;
    },
  });
}

export function topChoice(probabilities: Map<string, number>): { value: string; probability: number; margin: number } | null {
  const ranked = [...probabilities].sort((a, b) => b[1] - a[1]);
  const [first, second] = ranked;
  return first ? { value: first[0], probability: first[1], margin: first[1] - (second?.[1] ?? 0) } : null;
}
