import { APICallError } from "ai";

import { reasoningFormatForModel, type AppConfig } from "../config.ts";
import { observedCall } from "./observed.ts";

/** A non-2xx: the model never judged the input, so callers treat it as operational and retryable. */
export class LlmHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "LlmHttpError";
  }
}

interface ChatJsonOptions {
  /** Names the calling feature for the per-call AI log line. */
  route: string;
  system: string;
  user: string;
  /** Provider-enforced shape when available; callers still validate the decoded answer. */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
}

export async function chatJson<T = unknown>(
  config: AppConfig,
  opts: ChatJsonOptions,
): Promise<T> {
  const url = `${stripTrailingSlash(config.modelBaseUrl)}/chat/completions`;
  const messages = [
    { role: "system", content: opts.system },
    { role: "user", content: opts.user },
  ];

  const schema = opts.jsonSchema && supportsJsonSchema(new URL(config.modelBaseUrl)) ? opts.jsonSchema : undefined;
  const request = (responseFormat: Record<string, unknown>, signal: AbortSignal) => fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${config.modelApiKey ?? ""}`,
      accept: "application/json",
    },
    body: JSON.stringify(buildRequest(config, {
      model: config.modelId,
      // OpenRouter reserves the full output window against the balance when unset, so small replies 402.
      ...outputLimit(config.modelBaseUrl, 2048),
      response_format: responseFormat,
      messages,
    })),
    signal,
  });
  return observedCall({
    event: "ai_call",
    name: "LLM request",
    // Bound every call so a hung upstream cannot pin the request.
    timeoutMs: config.modelTimeoutMs,
    fields: { route: opts.route, model: config.modelId },
    send: async (signal) => {
      if (!schema) return request({ type: "json_object" }, signal);
      const r = await request({ type: "json_schema", json_schema: { name: schema.name, schema: schema.schema, strict: true } }, signal);
      return r.status === 400 ? request({ type: "json_object" }, signal) : r;
    },
    httpError: async (r) => new LlmHttpError(r.status, `LLM ${r.status}: ${providerMessage(await r.text()).slice(0, 200)}`),
    read: async (r, note) => {
      const json = (await r.json()) as {
        choices?: { message?: { content?: string } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      note({ promptTokens: json.usage?.prompt_tokens, completionTokens: json.usage?.completion_tokens });
      return parseJsonObject<T>(json.choices?.[0]?.message?.content ?? "");
    },
  });
}

/** OpenAI's newer models refuse `max_tokens`; other providers may know only that name. */
export function outputLimit(baseUrl: string, tokens: number): Record<string, number> {
  return /(^|\.)api\.openai\.com$/.test(new URL(baseUrl).hostname) ? { max_completion_tokens: tokens } : { max_tokens: tokens };
}

function isOpenRouter(url: URL): boolean {
  return /(^|\.)openrouter\.ai$/.test(url.hostname);
}

/** Ollama is recognised by its default port because a self-hosted install has no fixed hostname. */
function supportsJsonSchema(url: URL): boolean {
  return /(^|\.)api\.openai\.com$/.test(url.hostname) || isOpenRouter(url) || url.port === "11434";
}

function buildRequest(config: AppConfig, base: Record<string, unknown>): Record<string, unknown> {
  const format = reasoningFormatForModel(config);
  const effort = config.modelParserReasoningEffort;
  if (!format) {
    // Models that think by default (Claude Haiku 5.5) otherwise spend the output budget on unrequested reasoning.
    const reasoning = isOpenRouter(new URL(config.modelBaseUrl)) ? { reasoning: { effort } } : {};
    return { ...base, ...reasoning, temperature: 0.1 };
  }

  // GPT-5.6 owns sampling through reasoning mode, and OpenRouter exposes no temperature for Luna.
  return format === "openrouter"
    ? { ...base, reasoning: { effort } }
    : { ...base, reasoning_effort: effort };
}

function parseJsonObject<T>(raw: string): T {
  const text = raw.trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new Error(`LLM returned non-JSON: ${text.slice(0, 120)}`);
  }
  try {
    return JSON.parse(text.slice(start, end + 1)) as T;
  } catch (cause) {
    // Refuse malformed JSON such as an Indian-comma 6,275; a hand repair could log a wrong amount.
    throw new Error(`LLM returned malformed JSON: ${text.slice(0, 200)}`, { cause });
  }
}

/** The sentence inside the usual {"error":{"message"}} body, or the body as it came. */
function providerMessage(body: string): string {
  try {
    const message: unknown = JSON.parse(body).error?.message;
    return typeof message === "string" ? message : body;
  } catch {
    return body;
  }
}

/** A sentence for a provider that could not be reached at all, or null if it answered. */
export function connectionProblem(error: unknown, baseUrl: string): string | null {
  // The AI SDK reports a call without an answer as one without a status code.
  const unanswered = APICallError.isInstance(error) ? error.statusCode === undefined
    : error instanceof Error && "code" in error && typeof error.code === "string";
  return unanswered ? `Could not connect to ${new URL(baseUrl).origin}. An owner can check the API address in Settings, under Assistant.` : null;
}

function stripTrailingSlash(s: string): string {
  return s.endsWith("/") ? s.slice(0, -1) : s;
}
