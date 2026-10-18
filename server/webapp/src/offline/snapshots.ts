import {
  IndexedDbSnapshotStore,
  type SnapshotRecord,
  type SnapshotStore,
} from "./snapshotStore";

const SNAPSHOT_CACHE_VERSION = 1;
const KEY_CONTEXT = "worthnook/browser-offline-snapshot/v1";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface SnapshotIdentity {
  key: string;
  path: string;
}

export interface SnapshotCacheOptions {
  store: SnapshotStore;
  origin: string;
  now?: () => number;
}

export interface CachedSnapshot<T> {
  value: T;
  fetchedAt: number;
}

function arrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** A syntactically valid origin with no real meaning, used whenever a base
    URL is needed but no real one is available or relevant. */
const PLACEHOLDER_ORIGIN = "https://worthnook.invalid";

function currentOrigin(): string {
  return typeof location === "undefined" ? PLACEHOLDER_ORIGIN : location.origin;
}

function normalizeSnapshotAddress(path: string, origin = currentOrigin()): string {
  const server = new URL(origin);
  const request = new URL(path, PLACEHOLDER_ORIGIN);
  request.hash = "";
  request.searchParams.sort();
  return `${server.protocol}//${server.host}${request.pathname}${request.search}`;
}

export async function snapshotPathDigest(path: string, origin = currentOrigin()): Promise<string> {
  const encoded = encoder.encode(normalizeSnapshotAddress(path, origin));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoded));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function deriveEncryptionKey(keyMaterial: string, salt: Uint8Array, origin: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", encoder.encode(keyMaterial), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: arrayBuffer(salt),
      info: encoder.encode(`${KEY_CONTEXT}|${origin}`),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

function snapshotAdditionalData(pathDigest: string, fetchedAt: number): ArrayBuffer {
  return arrayBuffer(encoder.encode(`${SNAPSHOT_CACHE_VERSION}:${pathDigest}:${fetchedAt}`));
}

export async function encryptSnapshot(
  value: unknown,
  keyMaterial: string,
  salt: Uint8Array,
  origin: string,
  pathDigest: string,
  fetchedAt: number,
): Promise<Pick<SnapshotRecord, "iv" | "ciphertext">> {
  const json = JSON.stringify(value);
  if (json === undefined) throw new Error("Offline snapshots must be JSON values.");
  const key = await deriveEncryptionKey(keyMaterial, salt, origin);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: snapshotAdditionalData(pathDigest, fetchedAt) },
    key,
    encoder.encode(json),
  );
  return { iv: arrayBuffer(iv), ciphertext };
}

/** Throws on a wrong key, altered metadata/ciphertext, or a different request path. */
export async function decryptSnapshot<T>(
  record: SnapshotRecord,
  keyMaterial: string,
  salt: Uint8Array,
  origin: string,
  pathDigest: string,
): Promise<T> {
  if (record.cacheVersion !== SNAPSHOT_CACHE_VERSION || record.pathDigest !== pathDigest) {
    throw new Error("Offline snapshot cache version or address does not match.");
  }
  const key = await deriveEncryptionKey(keyMaterial, salt, origin);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: new Uint8Array(record.iv),
      additionalData: snapshotAdditionalData(pathDigest, record.fetchedAt),
    },
    key,
    record.ciphertext,
  );
  return JSON.parse(decoder.decode(plaintext)) as T;
}

export class OfflineSnapshotCache {
  private readonly options: SnapshotCacheOptions;
  private readonly now: () => number;

  constructor(options: SnapshotCacheOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  async replace(identity: SnapshotIdentity, value: unknown): Promise<void> {
    const pathDigest = await snapshotPathDigest(identity.path, this.options.origin);
    const salt = await this.options.store.getOrCreateInstallSalt();
    const fetchedAt = this.now();
    const encrypted = await encryptSnapshot(
      value,
      identity.key,
      salt,
      this.options.origin,
      pathDigest,
      fetchedAt,
    );
    await this.options.store.put({
      cacheVersion: SNAPSHOT_CACHE_VERSION,
      pathDigest,
      fetchedAt,
      ...encrypted,
    });
  }

  async read<T>(identity: SnapshotIdentity): Promise<CachedSnapshot<T> | undefined> {
    const pathDigest = await snapshotPathDigest(identity.path, this.options.origin);
    const record = await this.options.store.get(pathDigest);
    if (!record) return undefined;
    try {
      const salt = await this.options.store.getOrCreateInstallSalt();
      return {
        value: await decryptSnapshot<T>(record, identity.key, salt, this.options.origin, pathDigest),
        fetchedAt: record.fetchedAt,
      };
    } catch {
      // A wrong key and tampering are cache misses, never user-visible data.
      return undefined;
    }
  }

  clear(): Promise<void> {
    return this.options.store.clear();
  }
}

let browserCache: OfflineSnapshotCache | undefined;

export function getBrowserSnapshotCache(): OfflineSnapshotCache | undefined {
  if (typeof indexedDB === "undefined" || typeof crypto === "undefined") return undefined;
  browserCache ??= new OfflineSnapshotCache({
    store: new IndexedDbSnapshotStore(),
    origin: currentOrigin(),
  });
  return browserCache;
}

/** Best effort only: a new snapshot key already makes old records unreadable. */
export async function purgeOfflineSnapshots(): Promise<void> {
  try {
    await getBrowserSnapshotCache()?.clear();
  } catch {
    // Unavailable storage cannot grant access without the encryption key.
  }
}
