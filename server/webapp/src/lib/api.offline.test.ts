import { describe, expect, test, vi } from "vitest";

import {
  OFFLINE_SNAPSHOT_EVENT,
  ONLINE_GET_EVENT,
  createApiClient,
  ApiError,
} from "./api";
import { OfflineSnapshotCache } from "@/offline/snapshots";
import type { SnapshotRecord, SnapshotStore } from "@/offline/snapshotStore";

const origin = "https://app.worthnook.test";
const key = "a-high-entropy-snapshot-key";

class MemorySnapshotStore implements SnapshotStore {
  readonly records = new Map<string, SnapshotRecord>();
  readonly salt = crypto.getRandomValues(new Uint8Array(32));

  async get(pathDigest: string): Promise<SnapshotRecord | undefined> {
    return this.records.get(pathDigest);
  }

  async put(record: SnapshotRecord): Promise<void> {
    this.records.set(record.pathDigest, record);
  }

  async getOrCreateInstallSalt(): Promise<Uint8Array> {
    return this.salt;
  }

  async clear(): Promise<void> {
    this.records.clear();
  }
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function clientFor(
  fetcher: typeof fetch,
  cache = new OfflineSnapshotCache({ store: new MemorySnapshotStore(), origin, now: () => 100 }),
  events: Array<{ type: string; fetchedAt?: number }> = [],
) {
  return {
    cache,
    events,
    client: createApiClient({
      fetch: fetcher,
      snapshotCache: cache,
      snapshotKey: { read: () => key, ensure: () => key },
      dispatchEvent: (type, detail) => events.push({ type, fetchedAt: detail?.fetchedAt }),
    }),
  };
}

describe("API offline read boundary", () => {
  test("a successful authenticated JSON GET is cached and a network exception falls back", async () => {
    const fetcher = vi.fn<typeof fetch>();
    fetcher.mockResolvedValueOnce(jsonResponse({ balance: 42_000 }));
    fetcher.mockRejectedValueOnce(new TypeError("network down"));
    const { client, events, cache } = clientFor(fetcher);

    await expect(client.get<{ balance: number }>("/api/v1/accounts")).resolves.toEqual({ balance: 42_000 });
    await vi.waitFor(async () => expect(await cache.read({ key, path: "/api/v1/accounts" })).toBeDefined());
    await expect(client.get<{ balance: number }>("/api/v1/accounts")).resolves.toEqual({ balance: 42_000 });

    expect(events).toEqual([
      { type: ONLINE_GET_EVENT, fetchedAt: undefined },
      { type: OFFLINE_SNAPSHOT_EVENT, fetchedAt: 100 },
    ]);
  });

  test("requests ride the session cookie and send no API key", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ ok: true }));
    const { client } = clientFor(fetcher);
    await client.post("/api/v1/transactions", { amountMinor: 1 });
    const init = fetcher.mock.calls[0]?.[1];
    expect(init?.credentials).toBe("same-origin");
    expect(new Headers(init?.headers).has("x-api-key")).toBe(false);
  });

  test("without a snapshot key an offline read has nothing to decrypt", async () => {
    const fetcher = vi.fn<typeof fetch>();
    fetcher.mockResolvedValueOnce(jsonResponse({ balance: 42_000 }));
    fetcher.mockRejectedValueOnce(new TypeError("network down"));
    let current: string | null = key;
    const cache = new OfflineSnapshotCache({ store: new MemorySnapshotStore(), origin, now: () => 100 });
    const client = createApiClient({
      fetch: fetcher,
      snapshotCache: cache,
      snapshotKey: { read: () => current, ensure: () => key },
      dispatchEvent: () => undefined,
    });
    await client.get("/api/v1/accounts");
    await vi.waitFor(async () => expect(await cache.read({ key, path: "/api/v1/accounts" })).toBeDefined());
    current = null;
    await expect(client.get("/api/v1/accounts")).rejects.toMatchObject({ status: 0 });
  });

  test.each([401, 403, 404, 409, 500])("HTTP %i never falls back to cached data", async (status) => {
    const fetcher = vi.fn<typeof fetch>();
    fetcher.mockResolvedValueOnce(jsonResponse({ balance: 42_000 }));
    fetcher.mockResolvedValueOnce(jsonResponse({ error: "server response" }, status));
    const { client } = clientFor(fetcher);

    await client.get("/api/v1/accounts");
    await expect(client.get("/api/v1/accounts")).rejects.toMatchObject({ status } satisfies Partial<ApiError>);
  });

  test("invalid JSON and explicit aborts never fall back", async () => {
    const fetcher = vi.fn<typeof fetch>();
    fetcher.mockResolvedValueOnce(jsonResponse({ balance: 42_000 }));
    fetcher.mockResolvedValueOnce(new Response("not JSON", { status: 200 }));
    const { client } = clientFor(fetcher);

    await client.get("/api/v1/accounts");
    await expect(client.get("/api/v1/accounts")).rejects.toThrow();

    const aborted = new Error("cancelled");
    aborted.name = "AbortError";
    const abortFetcher = vi.fn<typeof fetch>().mockRejectedValue(aborted);
    const abortClient = clientFor(abortFetcher).client;
    await expect(abortClient.get("/api/v1/overview")).rejects.toBe(aborted);
  });

  test("search cursor pages and suggestion requests cannot fill the offline snapshot store", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ transactions: [] }))
      .mockRejectedValueOnce(new TypeError("offline"));
    const { client } = clientFor(fetcher);
    await client.get("/api/v1/transactions/search?cursor=next&totals=register");
    await expect(client.get("/api/v1/transactions/search?cursor=next&totals=register")).rejects.toMatchObject({ status: 0 });
  });

  test("mutations remain online-only even when a snapshot exists", async () => {
    const fetcher = vi.fn<typeof fetch>();
    fetcher.mockResolvedValueOnce(jsonResponse({ balance: 42_000 }));
    fetcher.mockRejectedValueOnce(new TypeError("network down"));
    const { client } = clientFor(fetcher);

    await client.get("/api/v1/accounts");
    await expect(client.post("/api/v1/transactions", { amountMinor: 1 })).rejects.toMatchObject({
      status: 0,
      message: "Offline. Nothing was saved. Reconnect and try again.",
    } satisfies Partial<ApiError>);
  });

  test.each(["post", "patch", "put", "del"] satisfies Array<"post" | "patch" | "put" | "del">)("a successful %s with unreadable JSON stays unknown and never uses a snapshot", async (method) => {
    const path = "/api/v1/accounts";
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("not JSON", { status: 200 }));
    const { client, cache, events } = clientFor(fetcher);
    await cache.replace({ key, path }, { balance: 42_000 });
    const response = method === "del" ? client.del(path) : client[method](path, { name: "Fixture account" });
    await expect(response).rejects.toMatchObject({ status: 0, message: expect.stringContaining("may or may not have been saved") });
    expect((await cache.read({ key, path }))?.value).toEqual({ balance: 42_000 });
    expect(events).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test("an HTTP field refusal keeps its status and details with a snapshot present", async () => {
    const path = "/api/v1/accounts";
    const { client, cache } = clientFor(vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ error: "Name is required.", code: "invalid_request" }, 400)));
    await cache.replace({ key, path }, { balance: 42_000 });
    await expect(client.post(path, { name: "" })).rejects.toMatchObject({ status: 400, details: { code: "invalid_request" }, message: "Name is required." });
    expect((await cache.read({ key, path }))?.value).toEqual({ balance: 42_000 });
  });

  test("malformed and aborted GETs neither replace nor return an older snapshot", async () => {
    const path = "/api/v1/accounts";
    const aborted = new Error("cancelled");
    aborted.name = "AbortError";
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("not JSON", { status: 200 })).mockRejectedValueOnce(aborted);
    const { client, cache, events } = clientFor(fetcher);
    await cache.replace({ key, path }, { balance: 42_000 });
    await expect(client.get(path)).rejects.not.toBeInstanceOf(ApiError);
    await expect(client.get(path)).rejects.toBe(aborted);
    expect((await cache.read({ key, path }))?.value).toEqual({ balance: 42_000 });
    expect(events).toEqual([]);
  });
});
