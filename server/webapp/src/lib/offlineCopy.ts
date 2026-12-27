import { dehydrate, hydrate, type DehydratedState, type QueryClient } from "@tanstack/react-query";

import { authStatusQuery } from "@/api/auth";
import { LEDGER } from "@/api/ledger";
import { setActiveCurrencyMetadata } from "./money";
import type { AuthStatus } from "./types";

/*
 * A copy of the figures for when the server cannot be reached. It is encrypted to a public key, so it can be renewed
 * without asking anyone. The private key is itself encrypted, with a secret that only the person's passkey can produce.
 * Nothing readable is stored. The copy only shows figures: every change still needs the server.
 */
const STORE = "worthnook-offline";
const LOCK = "/app/offline/lock";
const COPY = "/app/offline/copy";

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

export async function turnOn(client: QueryClient, username: string) {
  // A passkey always gives the same secret. The salt makes a new key each time this is turned on.
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const { credentialId, key } = await askPasskey(salt);
  const pair = await crypto.subtle.generateKey(CURVE, true, ["deriveBits"]);
  const lock: Lock = {
    username, credentialId, salt: base64.to(salt),
    publicKey: base64.to(await crypto.subtle.exportKey("raw", pair.publicKey)),
    privateKey: base64.to(await crypto.subtle.encrypt(ONCE, key, await crypto.subtle.exportKey("pkcs8", pair.privateKey))),
  };
  await turnOff();
  await (await caches.open(STORE)).put(LOCK, Response.json(lock));
  await keepCopy(client);
}

export const turnOff = () => caches.delete(STORE);

/** Nobody signed in: the figures go, and the lock waits for the same person. Somebody else signed in: both go. */
export async function forgetUnless(username: string | undefined) {
  const lock = await readLock().catch(() => undefined);
  if (!lock || lock.username === username) return;
  if (username === undefined) await (await caches.open(STORE)).delete(COPY);
  else await turnOff();
}

export const isOn = async (username: string) => (await readLock().catch(() => undefined))?.username === username;

/** When the figures in the copy were read, or undefined if there is no copy to open. */
export async function copyDate(): Promise<number | undefined> {
  const at = (await read(COPY).catch(() => undefined))?.headers.get("x-read-at");
  return at ? Number(at) : undefined;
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

  const pair = await crypto.subtle.generateKey(CURVE, true, ["deriveBits"]);
  const point = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const theirs = await crypto.subtle.importKey("raw", base64.from(lock.publicKey), CURVE, false, []);
  const plain = await piped(text.encode(JSON.stringify(state)), new CompressionStream("gzip"));
  const sealed = new Uint8Array(await crypto.subtle.encrypt(ONCE, await sharedKey(theirs, pair.privateKey, point), plain));
  const bytes = new Uint8Array(point.length + sealed.length);
  bytes.set(point);
  bytes.set(sealed, point.length);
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
  const { key } = await askPasskey(base64.from(lock.salt), lock.credentialId);
  let state: DehydratedState;
  try {
    const own = await crypto.subtle.importKey("pkcs8", await crypto.subtle.decrypt(ONCE, key, base64.from(lock.privateKey)), CURVE, false, ["deriveBits"]);
    const bytes = new Uint8Array(await saved.arrayBuffer());
    const point = bytes.slice(0, POINT_BYTES);
    const theirs = await crypto.subtle.importKey("raw", point, CURVE, false, []);
    const plain = await crypto.subtle.decrypt(ONCE, await sharedKey(theirs, own, point), bytes.slice(POINT_BYTES));
    state = JSON.parse(new TextDecoder().decode(await piped(new Uint8Array(plain), new DecompressionStream("gzip")))) as DehydratedState;
  } catch {
    throw new Error("The saved copy could not be opened. It will be replaced when the server can be reached.");
  }
  const status = state.queries.find((query) => isStatus(query.queryKey))?.state.data as AuthStatus;
  setActiveCurrencyMetadata(status.currencyCode, status.minorDigits);
  hydrate(client, state);
}
