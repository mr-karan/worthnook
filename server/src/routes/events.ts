import type { Hono } from "hono";

import type { AppEnv } from "../app.ts";
import { sameAccess } from "../auth/apps.ts";
import { active } from "../auth/sessions.ts";
import { jsonError } from "../errors.ts";
import { onLedgerChange } from "../repos/command.ts";
import { operation } from "./operation.ts";

const encoder = new TextEncoder();

export function mountEvents(app: Hono<AppEnv>) {
  const streams = new Set<{ owner: string | null }>();
  operation(app, "GET", "/api/v1/events", "events", "Stream ready and committed ledger changes.", null, c => {
    const app = c.get("app");
    // The session, token or app. Null only when the server runs without login. sessionAuth rejects the rest.
    const owner = c.get("sessionId");
    if (c.req.method === "HEAD") return c.body(null);
    if (streams.size >= 64 || [...streams].filter(s => s.owner === owner).length >= 8) {
      return jsonError(c, 503, "stream_limit", "All event streams are in use.");
    }
    const db = c.get("db");
    const signal = c.req.raw.signal;
    const entry = { owner };
    // Read again for every frame, since a stream can outlive the access it was opened with.
    const live = () => app ? sameAccess(db, app) : !owner || active(db, owner);
    let dispose: () => void;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const close = () => {
          dispose();
          controller.close();
        };
        function send(frame: string) {
          if (!live() || !controller.desiredSize) return close();
          controller.enqueue(encoder.encode(frame));
        }
        const unsubscribe = onLedgerChange(db, operation => {
          send(`event: ledger\ndata: ${JSON.stringify({ operation: app ? null : operation ?? null })}\n\n`);
        });
        const timer = setInterval(() => send(": keepalive\n\n"), 15_000);
        timer.unref();
        streams.add(entry);
        dispose = () => {
          clearInterval(timer);
          unsubscribe();
          streams.delete(entry);
          signal.removeEventListener("abort", close);
        };
        if (signal.aborted) return close();
        signal.addEventListener("abort", close);
        send("event: ready\ndata: {}\n\n");
      },
      cancel() { dispose(); },
    }, { highWaterMark: 64 });
    return c.body(stream, 200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    });
  });
}
