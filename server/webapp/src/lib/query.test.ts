/** @vitest-environment jsdom */
import { webcrypto } from "node:crypto";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider, onlineManager, useQuery } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";

import { useCreateTransaction } from "@/api/transactions";
import { SessionProvider, useSession } from "@/hooks/useSession";

import { api, createApiClient } from "./api";
import { queryClient } from "./query";
import { OfflineSnapshotCache } from "@/offline/snapshots";
import type { SnapshotRecord, SnapshotStore } from "@/offline/snapshotStore";

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(QueryClientProvider, { client: queryClient }, createElement(SessionProvider, null, children));

test("an offline write fails at once and is never replayed on reconnect", async () => {
  vi.stubGlobal("fetch", vi.fn(async () =>
    new Response(JSON.stringify({ user: { id: "p1", name: "Dev", username: "dev" } }))));
  const writes: string[] = [];
  const unreachable = createApiClient({
    fetch: async (input, init) => {
      writes.push(`${init?.method ?? "GET"} ${String(input)}`);
      throw new TypeError("Failed to fetch");
    },
  });
  vi.spyOn(api, "post").mockImplementation((path, body) => unreachable.post(path, body));

  const { result } = renderHook(
    () => ({ create: useCreateTransaction(), session: useSession().session }),
    { wrapper },
  );
  await waitFor(() => expect(result.current.session.kind).toBe("signedIn"));

  onlineManager.setOnline(false);
  act(() => result.current.create.mutate({ accountId: "cash", amountCents: -135, date: "2026-10-02" }));

  await waitFor(() => expect(result.current.create.status).toBe("error"), { timeout: 2_000 });
  expect(result.current.create.isPaused).toBe(false);
  expect(result.current.create.error?.message).toBe("Offline. Nothing was saved. Reconnect and try again.");
  expect(writes).toEqual(["POST /api/v1/transactions"]);

  onlineManager.setOnline(true);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(writes).toEqual(["POST /api/v1/transactions"]);
  expect(result.current.create.status).toBe("error");
});

class MemorySnapshotStore implements SnapshotStore {
  readonly records = new Map<string, SnapshotRecord>();
  async get(pathDigest: string) { return this.records.get(pathDigest); }
  async put(record: SnapshotRecord) { this.records.set(record.pathDigest, record); }
  async getOrCreateInstallSalt() { return new Uint8Array(32); }
  async clear() { this.records.clear(); }
}

test.each([false, true])("reconnect refreshes a mounted read, including a fresh offline snapshot (snapshot=%s)", async (snapshot) => {
  vi.stubGlobal("crypto", webcrypto);
  const cache = new OfflineSnapshotCache({ store: new MemorySnapshotStore(), origin: "https://worthnook.test" });
  const key = "test-snapshot-key";
  const path = "/api/v1/accounts";
  await cache.replace({ key, path }, { accounts: [{ balanceCents: 100 }] });
  let offline = snapshot;
  let reads = 0;
  const transport = createApiClient({
    snapshotCache: cache,
    snapshotKey: { read: () => key, ensure: () => key },
    dispatchEvent: () => undefined,
    fetch: async () => {
      reads++;
      if (offline) throw new TypeError("Network unavailable");
      return new Response(JSON.stringify({ accounts: [{ balanceCents: 200 }] }));
    },
  });
  onlineManager.setOnline(!snapshot);
  const { result } = renderHook(() => useQuery({
    queryKey: ["accounts"],
    staleTime: snapshot ? 30_000 : 0,
    queryFn: () => transport.get<{ accounts: Array<{ balanceCents: number }> }>(path),
  }), { wrapper: ({ children }) => createElement(QueryClientProvider, { client: queryClient }, children) });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(reads).toBe(1);
  expect(result.current.data?.accounts[0]?.balanceCents).toBe(snapshot ? 100 : 200);
  if (snapshot) expect(result.current.isStale).toBe(false);
  onlineManager.setOnline(false);
  offline = false;
  onlineManager.setOnline(true);
  await waitFor(() => expect(reads).toBe(2));
  await waitFor(() => expect(result.current.data?.accounts[0]?.balanceCents).toBe(200));
});
