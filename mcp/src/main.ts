#!/usr/bin/env bun
import { createInterface } from "node:readline";
import { assertHealth, loadConfig, makeRequest, type Request } from "./api.ts";
import { makeHandler as makeCoreHandler, modernMetadata, rpcError, rpcId, rpcMessageSchema } from "../../server/src/mcp/protocol.ts";
export { MODERN_PROTOCOL_VERSION, PROTOCOL_VERSION } from "../../server/src/mcp/protocol.ts";

export function makeHandler(request: Request) {
  const dispatch = makeCoreHandler(request);
  let initialized = false;
  return async (incoming: unknown): Promise<unknown> => {
    const parsed = rpcMessageSchema.safeParse(incoming);
    if (!parsed.success) return dispatch(incoming);
    const message = parsed.data;
    if (!modernMetadata(message)) {
      if (message.method === "initialize") initialized = false;
      else if (message.method === "notifications/initialized" && message.id === undefined) initialized = true;
      else if (message.id !== undefined && message.method !== "ping" && !initialized) {
        return rpcError(-32000, "Send initialize and notifications/initialized before tools",
          typeof message.id === "string" || typeof message.id === "number" ? message.id : null);
      }
    }
    return dispatch(incoming);
  };
}

/** Maps one stdio line to its reply. -32700 only for non-JSON text, -32603 when the handler throws. */
export async function handleLine(handler: (incoming: unknown) => Promise<unknown>, line: string): Promise<unknown> {
  let incoming: unknown;
  try { incoming = JSON.parse(line); }
  catch { return rpcError(-32700, "Parse error", null); }
  try { return await handler(incoming); }
  catch (error) {
    process.stderr.write(`worthnook-mcp: handler error: ${error instanceof Error ? error.message : String(error)}\n`);
    return rpcError(-32603, "Internal error", rpcId(incoming));
  }
}

export async function serve(): Promise<void> {
  const config = loadConfig();
  const request = makeRequest(config);
  await assertHealth(request);
  const handler = makeHandler(request);
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    const response = await handleLine(handler, line);
    if (response !== null) process.stdout.write(`${JSON.stringify(response)}\n`);
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  serve().catch((error: unknown) => {
    process.stderr.write(`worthnook-mcp: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
