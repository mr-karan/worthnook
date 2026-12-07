import { useMutation } from "@tanstack/react-query";

import { api, send } from "@/lib/api";

export type CategorySource = "payee_memory" | "dictionary" | "model";

/** A draft for a person to review; nothing is written until they save it. */
export interface QuickEntryDraft {
  amountCents: number;
  isIncome: boolean;
  payeeName: string | null;
  payeeSource: "payee_memory" | "model" | null;
  accountHint: string | null;
  accountId: string | null;
  categoryHint: string | null;
  categoryId: string | null;
  categorySource: CategorySource | null;
  notes: string | null;
  date: string;
  confidence: number;
  confidenceLevel: "high" | "medium" | "low";
  amountGrounding: "grounded" | "ungrounded";
}

export function useParseQuickEntry() {
  return useMutation({
    mutationFn: (text: string) => api.post<QuickEntryDraft>("/api/v1/ai/parse", { text }),
  });
}

export interface AskMessage {
  role: "user" | "assistant";
  content: string;
}

/** One server-sent event from POST /ai/ask. */
export type AskEvent =
  | { type: "tool"; name: string; label: string }
  | { type: "delta"; text: string }
  | { type: "done"; tools: string[] }
  | { type: "error"; message: string };

function isAskEvent(value: unknown): value is AskEvent {
  if (typeof value !== "object" || value === null) return false;
  const event = value as Record<string, unknown>;
  switch (event.type) {
    case "tool": return typeof event.name === "string" && typeof event.label === "string";
    case "delta": return typeof event.text === "string";
    case "done": return Array.isArray(event.tools);
    case "error": return typeof event.message === "string";
    default: return false;
  }
}

/** Splits a text/event-stream into events; `data:` lines of one event join with newlines, and partial chunks carry over. */
export async function* readAskEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<AskEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const parse = (block: string): AskEvent | null => {
    const data = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, "")).join("\n");
    if (data === "") return null;
    try {
      const value: unknown = JSON.parse(data);
      return isAskEvent(value) ? value : null;
    } catch {
      return null;
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n?/g, "\n");
      let end: number;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const event = parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
        if (event) yield event;
      }
    }
    const last = parse(buffer);
    if (last) yield last;
  } finally {
    reader.releaseLock();
  }
}

export async function* askLedger(messages: AskMessage[], signal?: AbortSignal): AsyncGenerator<AskEvent> {
  const res = await send("/api/v1/ai/ask", { method: "POST", body: JSON.stringify({ messages }), signal });
  if (!res.body) throw new Error("The server sent no answer.");
  yield* readAskEvents(res.body);
}
