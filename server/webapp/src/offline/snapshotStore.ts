/**
 * Storage boundary for encrypted browser snapshots. Keeping this small makes
 * the cache usable in tests without a browser or an IndexedDB polyfill.
 */
export interface SnapshotRecord {
  cacheVersion: number;
  pathDigest: string;
  fetchedAt: number;
  iv: ArrayBuffer;
  lastAccessedAt?: number;
  ciphertext: ArrayBuffer;
}

export interface SnapshotStore {
  get(pathDigest: string): Promise<SnapshotRecord | undefined>;
  put(record: SnapshotRecord): Promise<void>;
  getOrCreateInstallSalt(): Promise<Uint8Array>;
  clear(): Promise<void>;
}

const DATABASE_NAME = "worthnook-offline-snapshots";
const DATABASE_VERSION = 1;
const SNAPSHOTS_STORE = "snapshots";
const METADATA_STORE = "metadata";
const INSTALL_SALT_KEY = "install-salt";
const MAX_SNAPSHOTS = 24;

function isSnapshotRecord(value: unknown): value is SnapshotRecord {
  return typeof value === "object" && value !== null &&
    "cacheVersion" in value && Number.isInteger(value.cacheVersion) &&
    "pathDigest" in value && typeof value.pathDigest === "string" &&
    "fetchedAt" in value && typeof value.fetchedAt === "number" && Number.isFinite(value.fetchedAt) &&
    "iv" in value && value.iv instanceof ArrayBuffer && value.iv.byteLength === 12 &&
    "ciphertext" in value && value.ciphertext instanceof ArrayBuffer && value.ciphertext.byteLength > 0 &&
    (!("lastAccessedAt" in value) ||
      (typeof value.lastAccessedAt === "number" && Number.isFinite(value.lastAccessedAt)));
}

function requestResult<T>(request: IDBRequest<T>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed."));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted."));
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed."));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(SNAPSHOTS_STORE)) {
        database.createObjectStore(SNAPSHOTS_STORE, { keyPath: "pathDigest" });
      }
      if (!database.objectStoreNames.contains(METADATA_STORE)) {
        database.createObjectStore(METADATA_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open offline snapshot storage."));
  });
}

/** Browser adapter. It intentionally stores only encrypted snapshot records;
 * the separate metadata store contains the random, non-secret per-install salt. */
export class IndexedDbSnapshotStore implements SnapshotStore {
  private readonly database = openDatabase();

  async get(pathDigest: string): Promise<SnapshotRecord | undefined> {
    const database = await this.database;
    const transaction = database.transaction(SNAPSHOTS_STORE, "readwrite");
    const store = transaction.objectStore(SNAPSHOTS_STORE);
    const result = await requestResult(store.get(pathDigest));
    const record = isSnapshotRecord(result) && result.pathDigest === pathDigest ? result : undefined;
    if (record) store.put({ ...record, lastAccessedAt: Date.now() });
    else if (result !== undefined) store.delete(pathDigest);
    await transactionDone(transaction);
    return record;
  }

  async put(record: SnapshotRecord): Promise<void> {
    const database = await this.database;
    const transaction = database.transaction(SNAPSHOTS_STORE, "readwrite");
    const store = transaction.objectStore(SNAPSHOTS_STORE);
    const existing = await requestResult(store.getAll());
    if (!Array.isArray(existing) || !existing.every(isSnapshotRecord)) {
      throw new Error("Invalid offline snapshot record.");
    }
    if (!existing.some((item) => item.pathDigest === record.pathDigest) && existing.length >= MAX_SNAPSHOTS) {
      const [oldest] = [...existing].sort((a, b) => (a.lastAccessedAt ?? a.fetchedAt) - (b.lastAccessedAt ?? b.fetchedAt));
      if (oldest) store.delete(oldest.pathDigest);
    }
    store.put({ ...record, lastAccessedAt: Date.now() });
    await transactionDone(transaction);
  }

  async getOrCreateInstallSalt(): Promise<Uint8Array> {
    const database = await this.database;
    const transaction = database.transaction(METADATA_STORE, "readwrite");
    const store = transaction.objectStore(METADATA_STORE);
    const done = transactionDone(transaction);
    const existing = await requestResult(store.get(INSTALL_SALT_KEY));
    if (existing instanceof ArrayBuffer) {
      await done;
      return new Uint8Array(existing);
    }
    const salt = crypto.getRandomValues(new Uint8Array(32));
    store.put(salt.buffer, INSTALL_SALT_KEY);
    await done;
    return salt;
  }

  async clear(): Promise<void> {
    const database = await this.database;
    const transaction = database.transaction(SNAPSHOTS_STORE, "readwrite");
    transaction.objectStore(SNAPSHOTS_STORE).clear();
    await transactionDone(transaction);
  }
}
