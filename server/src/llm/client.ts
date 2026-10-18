import {
  reasoningFormatForModel,
  type AppConfig,
  type ModelReasoningEffort,
} from "../config.ts";
import { observedCall } from "./observed.ts";

/// The server's shared OpenAI-compatible /chat/completions client. It holds
/// model credentials and supplies one trusted model choice for all callers.

/// Thrown when the HTTP call succeeded but the body was not usable JSON. Callers retry with a
/// corrective nudge, unlike transport and timeout errors.
export class LlmOutputError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "LlmOutputError";
  }
}

/// Thrown on a non-2xx (402 out of credits, 429, 5xx). The model never judged the input, so
/// callers treat it as operational and retryable, unlike LlmOutputError.
export class LlmHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "LlmHttpError";
  }
}

export interface ChatJsonOptions {
  /** Names the calling feature for the per-call AI log line (e.g. "sms_parse"). */
  route: string;
  system: string;
  user: string;
  history?: { role: string; content: string }[];
  /// Multimodal: the user message is sent as text plus an image part (`image/<mime>;base64,<data>`).
  imageBase64?: string;
  imageMimeType?: string;
  temperature?: number;
  /// Cap the completion size. Critical on OpenRouter: an unset max_tokens reserves the model's
  /// full output window against your balance, so requests 402 even for a ~100-token reply.
  maxTokens?: number;
  /** Override the server's parser default for an exceptional extraction call. */
  reasoningEffort?: ModelReasoningEffort;
  /** Provider-enforced shape when available; callers still validate the decoded answer. */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
}

export async function chatJson<T = unknown>(
  config: AppConfig,
  opts: ChatJsonOptions,
): Promise<T> {
  const url = `${stripTrailingSlash(config.modelBaseUrl)}/chat/completions`;
  const userContent: unknown = opts.imageBase64
    ? [
        { type: "text", text: opts.user },
        {
          type: "image_url",
          image_url: {
            url: `data:${opts.imageMimeType ?? "image/jpeg"};base64,${opts.imageBase64}`,
          },
        },
      ]
    : opts.user;
  const messages: { role: string; content: unknown }[] = [
    { role: "system", content: opts.system },
    ...(opts.history ?? []).map((h) => ({ role: h.role, content: h.content })),
    { role: "user", content: userContent },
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
      max_tokens: opts.maxTokens ?? 2048,
      response_format: responseFormat,
      messages,
    }, opts)),
    signal,
  });
  return observedCall({
    event: "ai_call",
    name: "LLM request",
    // Bound every call so a hung upstream cannot pin the request; generous because vision calls are slow.
    timeoutMs: config.modelTimeoutMs,
    fields: { route: opts.route, model: config.modelId },
    send: async (signal) => {
      if (!schema) return request({ type: "json_object" }, signal);
      const r = await request({ type: "json_schema", json_schema: { name: schema.name, schema: schema.schema, strict: true } }, signal);
      return r.status === 400 ? request({ type: "json_object" }, signal) : r;
    },
    httpError: async (r) => new LlmHttpError(r.status, `LLM ${r.status}: ${(await r.text()).slice(0, 200)}`),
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

/// Endpoints known to enforce `response_format: json_schema`: Ollama's OpenAI route, recognised by
/// its default port since a self-hosted install has no fixed hostname.
function supportsJsonSchema(url: URL): boolean {
  return /(^|\.)api\.openai\.com$|(^|\.)openrouter\.ai$/.test(url.hostname) || url.port === "11434";
}

function buildRequest(
  config: AppConfig,
  base: Record<string, unknown>,
  opts: ChatJsonOptions,
): Record<string, unknown> {
  const format = reasoningFormatForModel(config);
  if (!format) {
    return { ...base, temperature: opts.temperature ?? 0.1 };
  }

  // GPT-5.6 owns sampling through reasoning mode, and OpenRouter exposes no temperature for Luna.
  const effort = opts.reasoningEffort ?? config.modelParserReasoningEffort;
  return format === "openrouter"
    ? { ...base, reasoning: { effort } }
    : { ...base, reasoning_effort: effort };
}

function parseJsonObject<T>(raw: string): T {
  const text = raw.trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new LlmOutputError(`LLM returned non-JSON: ${text.slice(0, 120)}`);
  }
  try {
    return JSON.parse(text.slice(start, end + 1)) as T;
  } catch (cause) {
    // Malformed JSON (e.g. an Indian-comma 6,275) is recoverable by re-prompting on LlmOutputError.
    // Never hand-repair it: rewriting 6,275 to 6275 could log a wrong amount.
    throw new LlmOutputError(
      `LLM returned malformed JSON: ${text.slice(0, 200)}`,
      { cause },
    );
  }
}

function stripTrailingSlash(s: string): string {
  return s.endsWith("/") ? s.slice(0, -1) : s;
}
