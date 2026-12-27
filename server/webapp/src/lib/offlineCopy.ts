import { dehydrate, hydrate, type DehydratedState, type QueryClient } from "@tanstack/react-query";

import { authStatusQuery } from "@/api/auth";
import { LEDGER } from "@/api/ledger";
import type { NewTransaction } from "@/api/transactions";
import { setActiveCurrencyMetadata } from "./money";
import type { AuthStatus } from "./types";

/*
 * A copy of the figures for when the server cannot be reached. It is encrypted to a public key, so it can be renewed
 * without asking anyone. The private key is itself encrypted, with a secret that only the person's passkey can produce.
 * Nothing readable is stored. The copy only shows figures. New expenses can wait here, under the same lock, until the
 * server can be reached. Every other change still needs the server.
 */
const STORE = "worthnook-offline";
const LOCK = "/app/offline/lock";
const COPY = "/app/offline/copy";
const WAITING = "/app/offline/waiting/";

interface Lock {
  /** Who turned it on. Somebody else signing in here removes it. */
  username: string;
  credentialId: string;
  salt: string;
  publicKey: string;
  privateKey: string;
}

const text = new TextEncoder();
const CURVE = { name: "ECDH", namedCurve: "P-256" } as const;
const POINT_BYTES = 65;
// Every key below encrypts one thing once, so its nonce never repeats.
const ONCE = { name: "AES-GCM", iv: new Uint8Array(12) } as const;

type Bytes = Uint8Array<ArrayBuffer>;
const base64 = {
  to: (bytes: ArrayBuffer | Bytes) => btoa(Array.from(new Uint8Array(bytes), (byte) => String.fromCharCode(byte)).join("")),
  from: (value: string): Bytes => Uint8Array.from(atob(value), (char) => char.charCodeAt(0)),
};

export const canLock = () =>
  typeof caches !== "undefined" && typeof PublicKeyCredential !== "undefined" && typeof CompressionStream !== "undefined" && crypto.subtle !== undefined;

async function aesKey(secret: BufferSource, info: string, salt: Bytes) {
  const material = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: text.encode(info) }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const sharedKey = async (publicKey: CryptoKey, privateKey: CryptoKey, ephemeral: Bytes) =>
  aesKey(await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256), "worthnook offline copy", ephemeral);

const piped = async (bytes: Bytes, through: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Response(bytes).body!.pipeThrough(through)).arrayBuffer());

/** Asks for the passkey here on the device. The server takes no part, so this works without it. */
async function askPasskey(salt: Bytes, credentialId?: string) {
  const credential = await navigator.credentials.get({ publicKey: {
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    userVerification: "required",
    allowCredentials: credentialId ? [{ type: "public-key", id: base64.from(credentialId) }] : [],
    extensions: { prf: { eval: { first: text.encode("worthnook offline copy") } } },
  } }).catch(() => null) as PublicKeyCredential | null;
  if (!credential) throw new Error("Your passkey was not confirmed. Try again.");
  const secret = credential.getClientExtensionResults().prf?.results?.first;
  if (!secret) throw new Error("This passkey can sign you in but cannot lock a copy. Use one saved on this device.");
  return { credentialId: base64.to(credential.rawId), key: await aesKey(secret, "worthnook offline lock", salt) };
}

const read = async (path: string) => typeof caches === "undefined" ? undefined : (await caches.open(STORE)).match(path);
const readLock = async () => (await read(LOCK))?.json() as Promise<Lock | undefined>;

/** The private key, once the passkey has opened it. It cannot be read out, and is gone when the app closes. */
let opened: { username: string; key: CryptoKey } | undefined;

export async function turnOn(client: QueryClient, username: string) {
  await assertNothingWaits();
  // A passkey always gives the same secret. The salt makes a new key each time this is turned on.
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const { credentialId, key } = await askPasskey(salt);
  const pair = await crypto.subtle.generateKey(CURVE, true, ["deriveBits"]);
  const lock: Lock = {
    username, credentialId, salt: base64.to(salt),
    publicKey: base64.to(await crypto.subtle.exportKey("raw", pair.publicKey)),
    privateKey: base64.to(await crypto.subtle.encrypt(ONCE, key, await crypto.subtle.exportKey("pkcs8", pair.privateKey))),
  };
  await removeAll();
  await (await caches.open(STORE)).put(LOCK, Response.json(lock));
  await keepCopy(client);
}

async function removeAll() {
  opened = undefined;
  await caches.delete(STORE);
}

/** A new lock could not open what the old one holds, so an expense would be lost. */
async function assertNothingWaits() {
  if ((await waitingIds()).length) throw new Error("Expenses are still waiting to be sent from this browser. Send or delete them first.");
}

export async function turnOff() {
  await assertNothingWaits();
  await removeAll();
}

/**
 * Nobody signed in: the figures go, and the lock waits for the same person. Somebody else signed in: both go, unless
 * the lock still holds expenses that were never sent.
 */
export async function forgetUnless(username: string | undefined) {
  const lock = await readLock().catch(() => undefined);
  if (!lock || lock.username === username) return;
  opened = undefined;
  if (username === undefined || (await waitingIds()).length) await (await caches.open(STORE)).delete(COPY);
  else await removeAll();
}

export const isOn = async (username: string) => (await readLock().catch(() => undefined))?.username === username;

/** When the figures in the copy were read, or undefined if there is no copy to open. */
export async function copyDate(): Promise<number | undefined> {
  const at = (await read(COPY).catch(() => undefined))?.headers.get("x-read-at");
  return at ? Number(at) : undefined;
}

/** Encrypts to the lock's public key. Each call makes a new key, so nothing links two of them. */
async function seal(lock: Lock, value: unknown): Promise<Bytes> {
  const pair = await crypto.subtle.generateKey(CURVE, true, ["deriveBits"]);
  const point = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const theirs = await crypto.subtle.importKey("raw", base64.from(lock.publicKey), CURVE, false, []);
  const plain = await piped(text.encode(JSON.stringify(value)), new CompressionStream("gzip"));
  const sealed = new Uint8Array(await crypto.subtle.encrypt(ONCE, await sharedKey(theirs, pair.privateKey, point), plain));
  const bytes = new Uint8Array(point.length + sealed.length);
  bytes.set(point);
  bytes.set(sealed, point.length);
  return bytes;
}

async function unseal(own: CryptoKey, response: Response): Promise<unknown> {
  const bytes = new Uint8Array(await response.arrayBuffer());
  const point = bytes.slice(0, POINT_BYTES);
  const theirs = await crypto.subtle.importKey("raw", point, CURVE, false, []);
  const plain = await crypto.subtle.decrypt(ONCE, await sharedKey(theirs, own, point), bytes.slice(POINT_BYTES));
  return JSON.parse(new TextDecoder().decode(await piped(new Uint8Array(plain), new DecompressionStream("gzip"))));
}

export const isUnlocked = () => opened !== undefined;

/** Asks for the passkey, unless it already opened the lock since the app started. */
async function openLock(lock: Lock): Promise<CryptoKey> {
  if (opened?.username === lock.username) return opened.key;
  const { key } = await askPasskey(base64.from(lock.salt), lock.credentialId);
  const own = await crypto.subtle.decrypt(ONCE, key, base64.from(lock.privateKey))
    .then((bytes) => crypto.subtle.importKey("pkcs8", bytes, CURVE, false, ["deriveBits"]))
    .catch(() => { throw new Error("This passkey does not open what is saved here."); });
  opened = { username: lock.username, key: own };
  return own;
}

/** Replaces the copy with what the app holds now, if the person turned this on. */
export async function keepCopy(client: QueryClient) {
  const status = client.getQueryData(authStatusQuery.queryKey);
  const username = signedInAs(status);
  if (!username) return;
  const lock = await readLock().catch(() => undefined);
  if (lock?.username !== username) return;
  const state = dehydrate(client, {
    shouldDehydrateMutation: () => false,
    shouldDehydrateQuery: ({ queryKey, state }) => state.status === "success" && !state.isInvalidated
      && (queryKey[0] === LEDGER || isStatus(queryKey)),
  });
  const ledger = state.queries.filter((query) => query.queryKey[0] === LEDGER);
  if (!ledger.length) return;
  const readAt = Math.min(...ledger.map((query) => query.state.dataUpdatedAt));

  const bytes = await seal(lock, state);
  const store = await caches.open(STORE);
  await store.put(COPY, new Response(bytes, { headers: { "x-read-at": String(readAt) } }));
  // Signed out, or handed to somebody else, while this was being encrypted.
  if (signedInAs(client.getQueryData(authStatusQuery.queryKey)) !== username) await store.delete(COPY);
}

const isStatus = (key: readonly unknown[]) => key.join() === authStatusQuery.queryKey.join();
const signedInAs = (status: AuthStatus | undefined) => status?.loggedIn ? status.user?.username ?? status.owner?.username : undefined;

/** Asks for the passkey, then puts the copy in the app as if the server had just answered. */
export async function openCopy(client: QueryClient) {
  const lock = await readLock();
  const saved = await read(COPY);
  if (!lock || !saved) throw new Error("There is no saved copy on this device.");
  const own = await openLock(lock);
  let state: DehydratedState;
  try {
    state = await unseal(own, saved) as DehydratedState;
  } catch {
    throw new Error("The saved copy could not be opened. It will be replaced when the server can be reached.");
  }
  const status = state.queries.find((query) => isStatus(query.queryKey))?.state.data as AuthStatus;
  setActiveCurrencyMetadata(status.currencyCode, status.minorDigits);
  hydrate(client, state);
}

export async function waitingIds(): Promise<string[]> {
  if (typeof caches === "undefined" || !await caches.has(STORE)) return [];
  const requests = await (await caches.open(STORE)).keys();
  return requests.map(({ url }) => new URL(url).pathname).filter((path) => path.startsWith(WAITING)).map((path) => path.slice(WAITING.length));
}

/** Keeps an expense until the server can be reached. */
export async function putWaiting(username: string, expense: NewTransaction) {
  const lock = await readLock();
  if (lock?.username !== username) throw new Error("Could not keep this expense on the device.");
  // Without this a browser that runs out of space may delete it.
  await navigator.storage?.persist?.().catch(() => false);
  await (await caches.open(STORE)).put(WAITING + expense.id, new Response(await seal(lock, expense)));
}

export async function openWaiting(): Promise<NewTransaction[]> {
  const lock = await readLock();
  if (!lock) return [];
  const own = await openLock(lock);
  const expenses = await Promise.all((await waitingIds()).map(async (id) => {
    const sealed = await read(WAITING + id);
    return sealed && await unseal(own, sealed) as NewTransaction;
  }));
  return expenses.filter((expense) => expense !== undefined);
}

export const deleteWaiting = async (id: string) => (await caches.open(STORE)).delete(WAITING + id);
