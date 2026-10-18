import { afterEach, expect, test, vi } from "vitest";

import { IndexedDbSnapshotStore, type SnapshotRecord } from "./snapshotStore";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function browserStore(records = new Map<string, unknown>()) {
  const request = (result: unknown) => {
    const operation: { result: unknown; onsuccess?: () => void; onerror?: () => void } = { result };
    queueMicrotask(() => operation.onsuccess?.());
    return operation;
  };
  const database = {
    transaction: () => ({
      set oncomplete(handler: () => void) { queueMicrotask(handler); },
      onabort: undefined,
      onerror: undefined,
      objectStore: () => ({
        get: (key: string) => request(records.get(key)),
        getAll: () => request([...records.values()]),
        put: (value: SnapshotRecord) => { records.set(value.pathDigest, value); },
        delete: (key: string) => { records.delete(key); },
      }),
    }),
  };
  const openRequest: { result: typeof database; onsuccess?: () => void; onerror?: () => void } = { result: database };
  vi.stubGlobal("indexedDB", { open: () => {
    queueMicrotask(() => openRequest.onsuccess?.());
    return openRequest;
  } });
  return new IndexedDbSnapshotStore();
}
function makeRecord(index: number): SnapshotRecord {
  return {
    cacheVersion: 1, pathDigest: `path-${index}`, fetchedAt: index,
    iv: new ArrayBuffer(12), ciphertext: new ArrayBuffer(1), lastAccessedAt: index,
  };
}

test("the browser snapshot store evicts the least recently used record at its cap", async () => {
  let now = 100;
  vi.spyOn(Date, "now").mockImplementation(() => ++now);
  const records = new Map<string, unknown>();
  const store = browserStore(records);
  for (let index = 0; index < 24; index++) await store.put(makeRecord(index));
  await store.get("path-0");
  await store.put(makeRecord(24));
  expect(records.size).toBe(24);
  expect(records.has("path-0")).toBe(true);
  expect(records.has("path-1")).toBe(false);
  expect(records.has("path-24")).toBe(true);
});

test.each([
  null,
  {},
  { ...makeRecord(0), cacheVersion: "1" },
  { ...makeRecord(0), pathDigest: "wrong-path" },
  { ...makeRecord(0), fetchedAt: NaN },
  { ...makeRecord(0), iv: new Uint8Array(12) },
  { ...makeRecord(0), iv: new ArrayBuffer(1) },
  { ...makeRecord(0), ciphertext: "plaintext" },
  { ...makeRecord(0), lastAccessedAt: "yesterday" },
])("an invalid IndexedDB value is discarded instead of trusted: %s", async (value) => {
  const records = new Map<string, unknown>([["path-0", value]]);
  const store = browserStore(records);
  expect(await store.get("path-0")).toBeUndefined();
  expect(records.has("path-0")).toBe(false);
});

test("invalid IndexedDB eviction metadata cannot be used as a snapshot record", async () => {
  const records = new Map<string, unknown>([["broken", { pathDigest: "broken" }]]);
  const store = browserStore(records);
  await expect(store.put(makeRecord(1))).rejects.toThrow("Invalid offline snapshot record.");
  expect(records.has("path-1")).toBe(false);
});
