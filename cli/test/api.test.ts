import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, apiRequest, loadHousehold, normalizeServerUrl } from "../src/api.ts";

const config = { server: "http://localhost:8787", apiKey: "secret", json: false };

describe("server URL normalization", () => {
  it("accepts a host root or an existing API prefix", () => {
    expect(normalizeServerUrl("https://money.example/api/v1/")).toBe("https://money.example");
    expect(normalizeServerUrl("http://127.0.0.1:8787/")).toBe("http://127.0.0.1:8787");
  });

  it("rejects credential-bearing and non-http URLs", () => {
    expect(() => normalizeServerUrl("https://user:secret@money.example")).toThrow(/credentials/);
    expect(() => normalizeServerUrl("ftp://money.example")).toThrow(/http/);
  });
});

describe("household discovery and optional auth", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("omits x-api-key when the server has auth disabled", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ currencyCode: "JPY", minorDigits: 0, timezone: "Asia/Tokyo" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(loadHousehold({ server: "http://localhost:8787/api/v1", json: false })).resolves.toEqual({
      currencyCode: "JPY",
      minorDigits: 0,
      timezone: "Asia/Tokyo",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [input, init] = fetchMock.mock.calls[0] as unknown as [unknown, RequestInit | undefined];
    expect(String(input)).toBe("http://localhost:8787/api/v1/users");
    expect(new Headers(init?.headers).has("x-api-key")).toBe(false);
  });

  it("refuses a server that publishes no usable timezone", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ currencyCode: "INR", minorDigits: 2, timezone: "Mars/Olympus" }), { status: 200 }),
    ));
    await expect(loadHousehold(config)).rejects.toThrow(/timezone/);
  });

  it("sends a configured API key", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await apiRequest(config, "/health");
    const [, init] = fetchMock.mock.calls[0] as unknown as [unknown, RequestInit | undefined];
    expect(new Headers(init?.headers).get("x-api-key")).toBe("secret");
  });
});

describe("error classification", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the server's code and extra fields on a refusal", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ error: "Unauthorized: log in.", code: "unauthorized", requestId: "r1" }), { status: 401 }),
    ));
    const err = await apiRequest(config, "/accounts").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    if (!(err instanceof ApiError)) return;
    expect(err.status).toBe(401);
    expect(err.code).toBe("unauthorized");
    expect(err.message).toBe("Unauthorized: log in.");
    expect(err.details).toEqual({ requestId: "r1" });
  });

  it("marks a read with no response as unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("connection refused"); }));
    const err = await apiRequest(config, "/accounts").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    if (!(err instanceof ApiError)) return;
    expect(err.code).toBe("unreachable");
    expect(err.status).toBe(0);
  });

  it("marks a write with no response as outcome_unknown and names the attempted id", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("socket hang up"); }));
    const err = await apiRequest(config, "/transactions", {
      method: "POST",
      body: { id: "tx-chosen", amountCents: -100 },
      ledgerWrite: true,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    if (!(err instanceof ApiError)) return;
    expect(err.code).toBe("outcome_unknown");
    expect(err.message).toMatch(/may have committed/);
    expect(err.details).toEqual({ transactionId: "tx-chosen" });
  });

  it("treats an uncommitted POST failure as unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("socket hang up"); }));
    const err = await apiRequest(config, "/ai/quick-entry/parse", { method: "POST", body: {} }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    if (!(err instanceof ApiError)) return;
    expect(err.code).toBe("unreachable");
    expect(err.message).not.toMatch(/may have committed/);
  });

  it("treats a response body that drops mid-read like a lost connection", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => { throw new TypeError("terminated"); },
    })));
    const err = await apiRequest(config, "/transactions", { method: "POST", body: {}, ledgerWrite: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    if (!(err instanceof ApiError)) return;
    expect(err.code).toBe("outcome_unknown");
  });
});
