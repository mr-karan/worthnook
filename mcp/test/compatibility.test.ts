import { expect, test } from "vitest";
import { compatibleRelease, loadConfig, type Request } from "../src/api.ts";
import { handleLine, makeHandler, PROTOCOL_VERSION } from "../src/main.ts";

test("stdio configuration keeps the existing server URL normalization", () => {
  expect(loadConfig({ WORTHNOOK_SERVER_URL: "https://worthnook.example/api/v1/" })).toEqual({ server: "https://worthnook.example" });
  expect(() => loadConfig({})).toThrow("WORTHNOOK_SERVER_URL is required");
});

test("stdio keeps initialization local to one connection and uses the shared catalog", async () => {
  const unreachable: Request = async () => { throw new Error("No network in catalog discovery"); };
  const first = makeHandler(unreachable);
  const second = makeHandler(unreachable);
  expect(await first({ jsonrpc: "2.0", id: 1, method: "tools/list" })).toMatchObject({ error: { code: -32000 } });
  await first({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: PROTOCOL_VERSION } });
  await first({ jsonrpc: "2.0", method: "notifications/initialized" });
  expect(await first({ jsonrpc: "2.0", id: 3, method: "tools/list" })).toMatchObject({ result: { tools: expect.any(Array) } });
  expect(await second({ jsonrpc: "2.0", id: 4, method: "tools/list" })).toMatchObject({ error: { code: -32000 } });
});

test("stdio ignores notifications before and after initialization without making REST calls", async () => {
  let requests = 0;
  const request: Request = async () => { requests += 1; throw new Error("A notification must not call REST"); };
  const handler = makeHandler(request);
  for (const initialized of [false, true]) {
    if (initialized) {
      await handler({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: PROTOCOL_VERSION } });
      await handler({ jsonrpc: "2.0", method: "notifications/initialized" });
    }
    for (const method of ["notifications/cancelled", "notifications/roots/list_changed", "tools/call"]) {
      expect(await handler({ jsonrpc: "2.0", method, params: { name: "get_overview" } })).toBeNull();
    }
  }
  expect(requests).toBe(0);
});

test("stdio accepts every patch of its own minor release and refuses any other release", () => {
  for (const version of ["0.2.0", "0.2.9", "0.2.1-rc.1"]) expect(compatibleRelease(version, "0.2.0"), version).toBe(true);
  for (const version of ["0.3.0", "1.2.0", "0.1.9", "0.2", "", "v0.2.0"]) expect(compatibleRelease(version, "0.2.0"), version).toBe(false);
});

test("stdio reports a handler exception as an internal error and only unreadable JSON as a parse error", async () => {
  const failing = async () => { throw new Error("handler bug"); };
  expect(await handleLine(failing, JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list" }))).toEqual({ jsonrpc: "2.0", id: 9, error: { code: -32603, message: "Internal error" } });
  expect(await handleLine(failing, "{not json")).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  expect(await handleLine(async (incoming) => incoming, "{\"ok\":1}")).toEqual({ ok: 1 });
});
