import { log } from "../log.ts";

/// One call to an AI provider, with its deadline, outcome and the single log
/// line every AI call writes. The line carries route, model, timing, status,
/// outcome and counts only: never a prompt, a body or a transcript.

type CallOutcome = "ok" | "timeout" | "transport_error" | "http_error" | "output_error";

interface ObservedCall<T> {
  event: "ai_call" | "ai_decision";
  /** Names the call in the timeout error, as in "LLM request timed out after 30000ms". */
  name: string;
  timeoutMs: number;
  /** Fields of the log line known before the call: route, model, sizes. */
  fields: Record<string, unknown>;
  /** Sends the request. Every fetch it makes takes `signal`, so the deadline covers the whole call. */
  send: (signal: AbortSignal) => Promise<Response>;
  /** The error for a non-2xx answer. It may quote the provider; the log line never does. */
  httpError: (response: Response) => Promise<Error>;
  /** Reads a 2xx answer; a throw is an output error. `note` adds counts to the log line, even when it then throws. */
  read: (response: Response, note: (fields: Record<string, unknown>) => void) => Promise<T>;
}

export async function observedCall<T>(call: ObservedCall<T>): Promise<T> {
  const start = Date.now();
  let outcome: CallOutcome = "ok";
  let status: number | undefined;
  const noted: Record<string, unknown> = {};
  try {
    let response: Response;
    try {
      response = await call.send(AbortSignal.timeout(call.timeoutMs));
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        outcome = "timeout";
        throw new Error(`${call.name} timed out after ${call.timeoutMs}ms`);
      }
      outcome = "transport_error";
      throw error;
    }
    status = response.status;
    if (!response.ok) {
      outcome = "http_error";
      throw await call.httpError(response);
    }
    try {
      return await call.read(response, (fields) => Object.assign(noted, fields));
    } catch (error) {
      outcome = "output_error";
      throw error;
    }
  } finally {
    log[outcome === "ok" ? "info" : "warn"](call.event, {
      ...call.fields, latencyMs: Date.now() - start, outcome, status, ...noted,
    });
  }
}
