import { afterEach, expect, test, vi } from "vitest";

import type { AppConfig } from "../config.ts";
import { LlmHttpError, LlmOutputError } from "./client.ts";
import { decide, topChoice, type DecisionQuestion } from "./decisions.ts";

afterEach(() => { vi.unstubAllGlobals(); });

const openRouter = { decisions: { apiKey: "test-key", model: "typesafe/jev-1.14-20261014", baseUrl: "https://openrouter.ai/api/alpha" }, modelTimeoutMs: 60_000 } as AppConfig;
const openAi = { decisions: { apiKey: "test-key", model: "gpt-6-luna", baseUrl: "https://api.openai.com/v1" }, modelTimeoutMs: 60_000 } as AppConfig;
const questions: DecisionQuestion[] = [
  { type: "choice", name: "category", instructions: "Pick one.", options: [{ value: "Groceries", guidance: "Food at home." }, { value: "none", guidance: "No fit." }] },
  { type: "predicate", name: "is_transfer", instructions: "Own-account transfer?", whenTrue: "Between own accounts.", whenFalse: "Anything else." },
];

test("OpenRouter: questions keyed by name with criteria, answers and usage read back", async () => {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({
    id: "gen-dec-1", model: "typesafe/jev-1.14-20261014", provider: "TypeSafe",
    answers: { category: { type: "choice", choice: "Groceries", confidence: 0.7, probabilities: { Groceries: 0.85, none: 0.15 } }, is_transfer: { type: "noul", noul: 0.04 } },
    usage: { input_tokens: 476, output_tokens: 70, cost: 0.00002 },
  }));
  vi.stubGlobal("fetch", fetchMock);
  const result = await decide(openRouter, { route: "test", state: { payee: "Blinkit" }, questions });
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("https://openrouter.ai/api/alpha/decisions");
  expect((init.headers as Record<string, string>).authorization).toBe("Bearer test-key");
  expect(JSON.parse(String(init.body))).toEqual({
    model: "typesafe/jev-1.14-20261014", state: { payee: "Blinkit" },
    questions: {
      category: { type: "choice", instructions: "Pick one.", criteria: { Groceries: "Food at home.", none: "No fit." } },
      is_transfer: { type: "noul", instructions: "Own-account transfer?", criteria: { true: "Between own accounts.", false: "Anything else." } },
    },
  });
  expect(result.answers.get("category")).toEqual({ type: "choice", probabilities: new Map([["Groceries", 0.85], ["none", 0.15]]) });
  expect(result.answers.get("is_transfer")).toEqual({ type: "predicate", probability: 0.04 });
  expect(result).toMatchObject({ model: "typesafe/jev-1.14-20261014", inputTokens: 476, costUsd: 0.00002 });
});

test("OpenAI: a questions array with choices, and a refusal", async () => {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ answers: [
    { type: "choice", name: "category", choice: "Groceries", confidence: 0.8, probabilities: [{ value: "Groceries", probability: 0.8 }, { value: "none", probability: 0.2 }] },
    { type: "refusal", name: "is_transfer" },
  ] }));
  vi.stubGlobal("fetch", fetchMock);
  const result = await decide(openAi, { route: "test", state: { payee: "Blinkit" }, questions });
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("https://api.openai.com/v1/decisions");
  const body = JSON.parse(String(init.body));
  expect(body.input).toBe('{"payee":"Blinkit"}');
  expect(body.questions[0]).toEqual({ type: "choice", name: "category", instructions: "Pick one.", choices: [{ value: "Groceries", description: "Food at home." }, { value: "none", description: "No fit." }] });
  expect(body.questions[1]).toMatchObject({ type: "predicate", name: "is_transfer" });
  expect(result.answers.get("category")).toEqual({ type: "choice", probabilities: new Map([["Groceries", 0.8], ["none", 0.2]]) });
  expect(result.answers.get("is_transfer")).toEqual({ type: "refusal" });
});

test("an HTTP error or an unexpected body throws, so the caller can fall back", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: { code: 402, message: "Insufficient credits" } }, { status: 402 })));
  await expect(decide(openRouter, { route: "test", state: "x", questions })).rejects.toBeInstanceOf(LlmHttpError);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ model: "m", answers: { category: { type: "choice" } }, usage: { input_tokens: 1 } })));
  await expect(decide(openRouter, { route: "test", state: "x", questions })).rejects.toBeInstanceOf(LlmOutputError);
});

test("the top choice and its margin come from the distribution", () => {
  expect(topChoice(new Map([["A", 0.3], ["B", 0.45], ["C", 0.25]]))).toEqual({ value: "B", probability: 0.45, margin: 0.15000000000000002 });
  expect(topChoice(new Map())).toBeNull();
});
