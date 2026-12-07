import { describe, expect, test } from "vitest";

import { readAskEvents, type AskEvent } from "./ai";

function stream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

async function collect(chunks: string[]): Promise<AskEvent[]> {
  const events: AskEvent[] = [];
  for await (const event of readAskEvents(stream(chunks))) events.push(event);
  return events;
}

const sse = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;

describe("reading the Ask stream", () => {
  test("yields tool, delta and done events in order", async () => {
    const events = await collect([
      sse({ type: "tool", name: "budget_plan", label: "budget_plan(2026-12)" }),
      sse({ type: "delta", text: "You have " }),
      sse({ type: "delta", text: "₹12,500 to assign." }),
      sse({ type: "done", tools: ["budget_plan"] }),
    ]);
    expect(events).toEqual([
      { type: "tool", name: "budget_plan", label: "budget_plan(2026-12)" },
      { type: "delta", text: "You have " },
      { type: "delta", text: "₹12,500 to assign." },
      { type: "done", tools: ["budget_plan"] },
    ]);
  });

  test("joins an event split across network chunks, and a multi-byte character split mid-way", async () => {
    const whole = sse({ type: "delta", text: "₹500" });
    const bytes = new TextEncoder().encode(whole);
    const cut = whole.indexOf("₹") + 7;
    const encoded = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, cut));
        controller.enqueue(bytes.slice(cut, cut + 1));
        controller.enqueue(bytes.slice(cut + 1));
        controller.close();
      },
    });
    const events: AskEvent[] = [];
    for await (const event of readAskEvents(encoded)) events.push(event);
    expect(events).toEqual([{ type: "delta", text: "₹500" }]);
  });

  test("skips malformed and unknown events but keeps a final event with no trailing blank line", async () => {
    const events = await collect([
      "data: not json\n\n",
      sse({ type: "mystery" }),
      ": keep-alive comment\n\n",
      'data: {"type":"error","message":"The model provider rejected the request."}',
    ]);
    expect(events).toEqual([{ type: "error", message: "The model provider rejected the request." }]);
  });

  test("reads CRLF line endings", async () => {
    const events = await collect([`data: ${JSON.stringify({ type: "done", tools: [] })}\r\n\r\n`]);
    expect(events).toEqual([{ type: "done", tools: [] }]);
  });
});
