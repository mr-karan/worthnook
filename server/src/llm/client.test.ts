import { afterEach, expect, test, vi } from "vitest";

import type { AppConfig } from "../config.ts";
import { chatJson } from "./client.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function config(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    modelBaseUrl: "https://openrouter.ai/api/v1",
    modelId: "openai/gpt-5.6-luna",
    modelApiKey: "test-key",
    modelTimeoutMs: 60_000,
    modelParserReasoningEffort: "none",
    ...overrides,
  } as AppConfig;
}

test("Luna parsers use OpenRouter reasoning none and omit temperature", async () => {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] })),
  );
  vi.stubGlobal("fetch", fetchMock);

  await chatJson(config(), { route: "test", system: "system", user: "user" });

  const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  const body = JSON.parse(String(init.body));
  expect(body.reasoning).toEqual({ effort: "none" });
  expect(body).not.toHaveProperty("temperature");
});

test("a direct OpenAI Luna request uses reasoning_effort", async () => {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] })),
  );
  vi.stubGlobal("fetch", fetchMock);

  await chatJson(
    config({ modelBaseUrl: "https://api.openai.com/v1" }),
    { route: "test", system: "system", user: "user", reasoningEffort: "low" },
  );

  const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  const body = JSON.parse(String(init.body));
  expect(body.reasoning_effort).toBe("low");
  expect(body).not.toHaveProperty("temperature");
});

// Production's "low" rollout raises the parser default itself; assert the AppConfig effort reaches the wire on both transports.
test("a configured parser default of low reaches OpenRouter as a nested reasoning object", async () => {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] })),
  );
  vi.stubGlobal("fetch", fetchMock);

  await chatJson(config({ modelParserReasoningEffort: "low" }), {
    route: "test",
    system: "system",
    user: "user",
  });

  const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  const body = JSON.parse(String(init.body));
  expect(body.reasoning).toEqual({ effort: "low" });
  expect(body).not.toHaveProperty("temperature");
});

test("a configured parser default of low reaches direct OpenAI as reasoning_effort", async () => {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] })),
  );
  vi.stubGlobal("fetch", fetchMock);

  await chatJson(
    config({
      modelBaseUrl: "https://api.openai.com/v1",
      modelParserReasoningEffort: "low",
    }),
    { route: "test", system: "system", user: "user" },
  );

  const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  const body = JSON.parse(String(init.body));
  expect(body.reasoning_effort).toBe("low");
  expect(body).not.toHaveProperty("temperature");
});

test.each([
  ["https://openrouter.ai/api/v1", { effort: "low" }],
  ["https://other.example/v1", undefined],
])("a non-GPT model on %s sends reasoning only through OpenRouter and keeps temperature", async (baseUrl, reasoning) => {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] })),
  );
  vi.stubGlobal("fetch", fetchMock);

  await chatJson(
    config({ modelBaseUrl: baseUrl, modelId: "anthropic/claude-haiku-5.5", modelParserReasoningEffort: "low" }),
    { route: "test", system: "system", user: "user" },
  );

  const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  const body = JSON.parse(String(init.body));
  expect(body.reasoning).toEqual(reasoning);
  expect(body.temperature).toBe(0.1);
});

test.each([
  ["https://api.openai.com/v1", "json_schema"],
  ["https://openrouter.ai/api/v1", "json_schema"],
  ["http://localhost:11434/v1", "json_schema"],
  ["https://other.example/v1", "json_object"],
])("schema output uses %s provider capability", async (baseUrl, type) => {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ choices: [{ message: { content: '{"value":1}' } }] })),
  );
  vi.stubGlobal("fetch", fetchMock);
  const schema = { type: "object", properties: { value: { type: "number" } }, required: ["value"], additionalProperties: false };
  expect(await chatJson(config({ modelBaseUrl: baseUrl }), {
    route: "test", system: "system", user: "user", jsonSchema: { name: "test_value", schema },
  })).toEqual({ value: 1 });
  const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  const body = JSON.parse(String(init.body));
  expect(body.response_format).toEqual(type === "json_schema"
    ? { type, json_schema: { name: "test_value", schema, strict: true } }
    : { type });
});

test("a structured-output 400 retries exactly once as json_object", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response("unsupported json_schema", { status: 400 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: '{"value":2}' } }] })));
  vi.stubGlobal("fetch", fetchMock);
  expect(await chatJson(config(), {
    route: "test", system: "system", user: "user",
    jsonSchema: { name: "value", schema: { type: "object" } },
  })).toEqual({ value: 2 });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String((fetchMock.mock.calls[1]![1] as RequestInit).body)).response_format).toEqual({ type: "json_object" });
});
