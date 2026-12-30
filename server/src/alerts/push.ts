import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from "node:crypto";

import { active } from "../auth/sessions.ts";
import type { Db } from "../db/index.ts";
import { log } from "../log.ts";
import { readOwnerSettings, saveOwnerSettings } from "../server_settings.ts";
import type { Alert } from "./alerts.ts";

/*
 * Notifications for browsers and installed web apps (RFC 8030, 8188, 8291 and 8292). The browser's own push service
 * carries them. It sees when one is sent and its size, but only the device can decrypt it.
 */

export interface PushDevice {
  endpoint: string;
  p256dh: string;
  auth: string;
  /** A device gets notifications while this session lasts, so signing out or revoking it ends them. */
  sessionId: string;
  /** Where the app is opened from on that device. */
  origin: string;
}

export type PushSettings = { keys: { x: string; y: string; d: string }; devices: PushDevice[] };

// The server posts to an address the browser names, so only the known push services are allowed.
const SERVICES = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)*notify\.windows\.com)$/;

export function isPushService(endpoint: string): boolean {
  const url = URL.parse(endpoint);
  return url?.protocol === "https:" && url.port === "" && !url.username && !url.password && SERVICES.test(url.hostname);
}

const bytes = (value: string) => Buffer.from(value, "base64url");
const hkdf = (secret: Buffer, salt: Buffer, info: string | Buffer, length: number) => Buffer.from(hkdfSync("sha256", secret, salt, info, length));

/** The body of one message, readable only with the device's private key. */
export function encrypt(message: string, device: Pick<PushDevice, "p256dh" | "auth">, sender = { salt: randomBytes(16), privateKey: undefined as Buffer | undefined }) {
  const ours = createECDH("prime256v1");
  if (sender.privateKey) ours.setPrivateKey(sender.privateKey);
  else ours.generateKeys();
  const point = ours.getPublicKey();
  const theirs = bytes(device.p256dh);
  const secret = hkdf(ours.computeSecret(theirs), bytes(device.auth), Buffer.concat([Buffer.from("WebPush: info\0"), theirs, point]), 32);
  const cipher = createCipheriv("aes-128-gcm",
    hkdf(secret, sender.salt, "Content-Encoding: aes128gcm\0", 16), hkdf(secret, sender.salt, "Content-Encoding: nonce\0", 12));
  const header = Buffer.alloc(5);
  header.writeUInt32BE(4096);
  header[4] = point.length;
  // The 2 marks the last record.
  return Buffer.concat([sender.salt, header, point, cipher.update(message), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
}

const applicationKey = ({ x, y }: PushSettings["keys"]) => Buffer.concat([Buffer.from([4]), bytes(x), bytes(y)]).toString("base64url");

/** Proves to the push service that the message comes from the server the device agreed to. */
function authorization(endpoint: string, keys: PushSettings["keys"], now: number) {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  // `sub` is a contact for the push service. It names the project, so that this server's address stays private.
  const token = part({ typ: "JWT", alg: "ES256" }) + "." + part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: "https://worthnook.app" });
  const key = createPrivateKey({ key: { kty: "EC", crv: "P-256", ...keys }, format: "jwk" });
  return `vapid t=${token}.${sign("sha256", Buffer.from(token), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}, k=${applicationKey(keys)}`;
}

function newKeys(): PushSettings["keys"] {
  const { x, y, d } = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
  return { x: x!, y: y!, d: d! };
}

/** The public key a browser needs to subscribe, made the first time somebody asks. */
export function pushKey(db: Db): string {
  if (!readOwnerSettings(db).push) saveOwnerSettings(db, "push", saved => saved ?? { keys: newKeys(), devices: [] });
  return applicationKey(readOwnerSettings(db).push!.keys);
}

export const pushDevices = (db: Db) => (readOwnerSettings(db).push?.devices ?? []).filter(device => active(db, device.sessionId));

export const deviceOf = (db: Db, sessionId: string) => pushDevices(db).find(device => device.sessionId === sessionId);

const MAX_DEVICES = 50;

export function addDevice(db: Db, device: PushDevice) {
  saveOwnerSettings(db, "push", saved => ({
    keys: saved?.keys ?? newKeys(),
    devices: [...(saved?.devices ?? []).filter(other =>
      other.endpoint !== device.endpoint && other.sessionId !== device.sessionId && active(db, other.sessionId)), device].slice(-MAX_DEVICES),
  }));
}

export function removeDevice(db: Db, matches: (device: PushDevice) => boolean) {
  if (!readOwnerSettings(db).push?.devices.some(matches)) return;
  saveOwnerSettings(db, "push", saved => ({ ...saved!, devices: saved!.devices.filter(device => !matches(device)) }));
}

/** The page that deals with an alert. */
function pageFor({ id }: Alert) {
  if (/^(over(assigned|spent)):/.test(id)) return "budget";
  if (id.startsWith("backup:")) return "settings";
  return id.startsWith("low:") ? "accounts?view=calendar" : "bills";
}

const MAX_LINES = 5;

/** Safari shows this format by itself. In other browsers public/push.js does. */
export const pushBody = (body: string, navigate: string, badge?: number) =>
  JSON.stringify({ web_push: 8030, notification: { title: "Worthnook", body, navigate, app_badge: badge?.toString() } });

export function alertMessage(alerts: Alert[], open: number, origin: string) {
  const lines = alerts.slice(0, MAX_LINES).map(alert => alert.text);
  if (alerts.length > lines.length) lines.push(`And ${alerts.length - lines.length} more.`);
  const pages = new Set(alerts.map(pageFor));
  return pushBody(lines.join("\n"), `${origin}/app/${pages.size === 1 ? [...pages][0] : "overview"}`, open);
}

/** Sends to one device. A device that no longer listens is forgotten. */
export async function pushTo(db: Db, device: PushDevice, message: string): Promise<void> {
  const response = await fetch(device.endpoint, {
    method: "POST",
    headers: { Authorization: authorization(device.endpoint, readOwnerSettings(db).push!.keys, Date.now()), "Content-Encoding": "aes128gcm", TTL: "86400", Urgency: "normal" },
    body: encrypt(message, device), redirect: "error", signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (response?.status === 404 || response?.status === 410) {
    removeDevice(db, other => other.endpoint === device.endpoint);
    log.info("push_device_gone");
    throw new Error("This device no longer accepts notifications");
  }
  if (!response?.ok) throw new Error(response ? `The push service answered ${response.status}` : "Could not reach the push service");
}
