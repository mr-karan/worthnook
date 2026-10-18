import { describe, expect, test } from "vitest";

import {
  OfflineSnapshotCache,
  decryptSnapshot,
  encryptSnapshot,
  snapshotPathDigest,
} from "./snapshots";
import type { SnapshotRecord, SnapshotStore } from "./snapshotStore";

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

describe("offline snapshots", () => {
  const origin = "https://app.worthnook.test";
  const identity = {
    key: "a-high-entropy-snapshot-key",
    path: "/api/v1/reports/period?endDate=2026-08-31&startDate=2026-08-01",
  };

  test("encrypts and decrypts JSON snapshots without storing plaintext", async () => {
    const store = new MemorySnapshotStore();
    const cache = new OfflineSnapshotCache({ store, origin, now: () => 123_456 });
    const value = { total: 42_000, categories: ["Food"] };

    await cache.replace(identity, value);
    const record = [...store.records.values()][0]!;

    expect(record.fetchedAt).toBe(123_456);
    expect(new TextDecoder().decode(record.ciphertext)).not.toContain("Food");
    await expect(cache.read<typeof value>(identity)).resolves.toEqual({ value, fetchedAt: 123_456 });
  });

  test("rejects wrong authentication material and a different request path", async () => {
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const digest = await snapshotPathDigest(identity.path, origin);
    const encrypted = await encryptSnapshot({ secret: "expense" }, identity.key, salt, origin, digest, 1);
    const record: SnapshotRecord = {
      cacheVersion: 1,
      pathDigest: digest,
      fetchedAt: 1,
      ...encrypted,
    };
    const otherDigest = await snapshotPathDigest("/api/v1/transactions", origin);

    await expect(decryptSnapshot(record, "rotated-snapshot-key", salt, origin, digest)).rejects.toThrow();
    await expect(decryptSnapshot(record, identity.key, salt, origin, otherDigest)).rejects.toThrow();
  });

  test("rejects a snapshot whose fetched time was altered", async () => {
    const store = new MemorySnapshotStore();
    const cache = new OfflineSnapshotCache({ store, origin, now: () => 123_456 });

    await cache.replace(identity, { total: 42_000 });
    const record = [...store.records.values()][0]!;
    record.fetchedAt += 1;

    await expect(
      decryptSnapshot(record, identity.key, store.salt, origin, record.pathDigest),
    ).rejects.toThrow();
    await expect(cache.read(identity)).resolves.toBeUndefined();
  });

  test("normalizes equivalent request query ordering into one cache address", async () => {
    const first = await snapshotPathDigest(
      "/api/v1/reports/period?endDate=2026-08-31&startDate=2026-08-01",
      origin,
    );
    const second = await snapshotPathDigest(
      "/api/v1/reports/period?startDate=2026-08-01&endDate=2026-08-31",
      origin,
    );

    expect(first).toBe(second);
  });
});
