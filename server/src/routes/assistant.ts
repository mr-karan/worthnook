import { randomBytes } from "node:crypto";

import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  APICallError,
  convertToModelMessages,
  createUIMessageStreamResponse,
  stepCountIs,
  streamText,
  toUIMessageStream,
  validateUIMessages,
} from "ai";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { systemPrompt } from "../assistant/prompt.ts";
import { assistantTools, TOOL_APPROVAL } from "../assistant/tools.ts";
import { DomainError } from "../errors.ts";
import { log } from "../log.ts";
import { makeRequest } from "../mcp/api.ts";
import type { AppBindings } from "../request_env.ts";
import { todayInTimezone } from "../time.ts";
import { readJson, registerContracts } from "./_fields.ts";

type AppFetch = (request: globalThis.Request, bindings: AppBindings) => Response | Promise<Response>;

/** Signs each streamed approval request so a forged or edited approval in the returned history is refused before a write runs. Per-process: a restart ends pending approvals. */
const APPROVAL_SECRET = randomBytes(32);
const MAX_STEPS = 8;

// The useChat body. The conversation lives in the browser tab; the server stores none of it.
const chatRequest = z.strictObject({
  id: z.string().min(1).max(128),
  messages: z.array(z.unknown()).min(1).max(200),
  trigger: z.enum(["submit-message", "regenerate-message"]),
  messageId: z.string().max(128).optional(),
});

function streamFailure(error: unknown): string {
  if (APICallError.isInstance(error)) {
    return error.statusCode === undefined
      ? "The model provider could not be reached. Try again."
      : `The model provider refused the request (HTTP ${error.statusCode}). Try again later.`;
  }
  return "The assistant stopped with an error. Try again.";
}

export function assistantRouter(appFetch: AppFetch) {
  const router = new Hono<AppEnv>();

  router.post("/chat", async (c) => {
    const config = c.get("config");
    if (!config.ai.enabled) {
      throw new DomainError("The assistant is off: this server has no AI model. An admin sets WORTHNOOK_MODEL_API_KEY on the server.", 503, "assistant_unavailable");
    }
    const body = chatRequest.parse(await readJson(c));
    // Tool calls are ordinary API requests as this person: their session cookie, through every route's own auth and scope checks.
    const cookie = c.req.header("cookie") ?? "";
    const request = makeRequest({ server: new URL(c.req.url).origin }, async (url, init) => {
      const headers = new Headers(init.headers);
      headers.set("cookie", cookie);
      return appFetch(new globalThis.Request(url.toString(), { ...init, headers }), {});
    });
    const tools = assistantTools(request, body.id);
    const messages = await validateUIMessages({ messages: body.messages, tools });

    const model = createOpenAICompatible({
      name: "worthnook",
      baseURL: config.modelBaseUrl,
      apiKey: config.modelApiKey,
      includeUsage: true,
    }).chatModel(config.modelId);

    const start = Date.now();
    const toolNames: string[] = [];
    // Route, model, timing, tool names and token counts only. Never message,
    // tool argument or tool result text.
    const record = (outcome: string, fields: Record<string, unknown> = {}) =>
      log[outcome === "ok" ? "info" : "warn"]("ai_call", {
        route: "assistant_chat", model: config.modelId, latencyMs: Date.now() - start, outcome, tools: toolNames, ...fields,
      });

    const result = streamText({
      model,
      system: systemPrompt({
        today: todayInTimezone(config.timezone),
        currency: config.defaultCurrency,
        minorDigits: config.currencyMinorDigits,
      }),
      messages: await convertToModelMessages(messages, { tools }),
      tools,
      toolApproval: TOOL_APPROVAL,
      experimental_toolApprovalSecret: APPROVAL_SECRET,
      stopWhen: stepCountIs(MAX_STEPS),
      // An unset cap lets OpenRouter reserve the model's whole output window.
      maxOutputTokens: 2048,
      abortSignal: c.req.raw.signal,
      timeout: config.modelTimeoutMs,
      onToolExecutionStart: ({ toolCall }) => { toolNames.push(toolCall.toolName); },
      onEnd: ({ totalUsage, steps }) => record("ok", {
        steps: steps.length, promptTokens: totalUsage.inputTokens, completionTokens: totalUsage.outputTokens,
      }),
      onError: ({ error }) => record("error", {
        status: APICallError.isInstance(error) ? error.statusCode : undefined,
        error: error instanceof Error ? error.name : "unknown",
      }),
      onAbort: () => record("aborted"),
    });

    return createUIMessageStreamResponse({
      stream: toUIMessageStream({ stream: result.stream, tools, originalMessages: messages, onError: streamFailure }),
      headers: { "cache-control": "no-store" },
    });
  });

  return router;
}

registerContracts("/api/v1/assistant", {
  "POST /chat": {
    summary: "Talk to the ledger assistant",
    body: chatRequest,
    description: "Streams one assistant turn as AI SDK UI message chunks (server-sent events). Needs a browser session and a configured model. The browser sends the whole conversation each turn; the server stores none of it. Reads run at once as the session's user. Each write is a dictated fact from the MCP catalog: the stream asks for the person's approval, and the write runs only when a later turn carries that signed approval. No tool makes a person's judgement: no card-payment conversion, reconciliation or transfer link on a stored row. Creates carry origin mcp.",
    errors: { 503: { description: "This server has no model configured.", codes: ["assistant_unavailable"] } },
    responses: { 200: z.string() },
    responseMediaType: "text/event-stream",
  },
});
