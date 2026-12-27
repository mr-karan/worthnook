import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { send, testApp } from "../test_support.ts";
import { encrypt, isPushService } from "./push.ts";
import { sendNewAlerts } from "./send.ts";

const noon = new Date("2026-12-26T12:00:00Z");
const path = "/api/v1/auth/push";
const buffer = (value: string) => Buffer.from(value, "base64url");

interface Sent { url: string; headers: Headers; body: Buffer }
const sent: Sent[] = [];
let answer: (url: string) => Response | Promise<Response>;

beforeEach(() => {
  vi.useFakeTimers({ now: noon, toFake: ["Date"] });
  sent.length = 0;
  answer = () => new Response(null, { status: 201 });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    sent.push({ url, headers: new Headers(init.headers), body: Buffer.from(init.body as Uint8Array) });
    return answer(url);
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** A browser's side of a subscription. */
function browser(endpoint: string) {
  const keys = createECDH("prime256v1");
  const point = keys.generateKeys(), auth = randomBytes(16);
  const derive = (secret: Buffer, salt: Buffer, info: string | Buffer, length: number) => Buffer.from(hkdfSync("sha256", secret, salt, info, length));
  return {
    subscription: { endpoint, p256dh: point.toString("base64url"), auth: auth.toString("base64url") },
    read(body: Buffer) {
      const salt = body.subarray(0, 16), theirs = body.subarray(21, 86), data = body.subarray(86);
      const secret = derive(keys.computeSecret(theirs), auth, Buffer.concat([Buffer.from("WebPush: info\0"), point, theirs]), 32);
      const open = createDecipheriv("aes-128-gcm", derive(secret, salt, "Content-Encoding: aes128gcm\0", 16), derive(secret, salt, "Content-Encoding: nonce\0", 12));
      open.setAuthTag(data.subarray(-16));
      const text = Buffer.concat([open.update(data.subarray(0, -16)), open.final()]);
      expect(text.at(-1)).toBe(2);
      return JSON.parse(text.subarray(0, -1).toString()).notification;
    },
  };
}

async function household(overrides: Parameters<typeof testApp>[0] = {}) {
  const { app, db } = testApp({ requireAuth: true, ...overrides });
  const signIn = async (route: string) =>
    ({ authorization: "Bearer " + (await send(app, "POST", "/api/v1/auth/" + route, { username: "owner", password: "fixture passphrase" })).body.token });
  const owner = await signIn("setup");
  const post = async (route: string, body: object) => (await send(app, "POST", "/api/v1/" + route, body, owner)).body;
  const accountId = (await post("accounts", { name: "Bank", kind: "checking", openingBalanceCents: 10_000_00 })).account.id;
  const late = (name: string) => post("bills", { name, accountId, amountCents: -100_00, cadence: "monthly", nextDueDate: "2026-12-20" });
  return { app, db, owner, signIn, late };
}

test("the encryption matches the worked example in RFC 8291", () => {
  const body = encrypt("When I grow up, I want to be a watermelon", {
    p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg",
  }, { salt: buffer("DGv6ra1nlYgDCS1FRnbzlw"), privateKey: buffer("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw") });
  expect(body.toString("base64url")).toBe("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
});

test("only the browsers' own push services can be addressed", () => {
  for (const host of ["fcm.googleapis.com", "web.push.apple.com", "updates.push.services.mozilla.com", "wns2-ln2p.notify.windows.com"]) {
    expect(isPushService(`https://${host}/send/abc`), host).toBe(true);
  }
  for (const url of ["http://web.push.apple.com/a", "https://127.0.0.1/a", "https://web.push.apple.com.evil.example/a", "https://evilpush.apple.com/a",
    "https://fcm.googleapis.com:8443/a", "https://user@fcm.googleapis.com/a", "https://fcm.googleapis.com@10.0.0.1/a", "nonsense"]) {
    expect(isPushService(url), url).toBe(false);
  }
});

test("a signed-in browser gets a test, then each alert once, signed and readable only there", async () => {
  const { app, db, owner, late } = await household();
  const phone = browser("https://web.push.apple.com/phone");
  const { body: { publicKey, endpoint } } = await send(app, "GET", path, undefined, owner);
  expect(endpoint).toBeNull();
  expect((await send(app, "PUT", path, phone.subscription, owner)).status).toBe(200);
  expect((await send(app, "GET", path, undefined, owner)).body).toEqual({ publicKey, endpoint: phone.subscription.endpoint });
  expect((await send(app, "POST", path + "/test", undefined, owner)).body).toEqual({ error: null });
  expect(phone.read(sent[0]!.body).body).toBe("Notifications are on for this device.");

  const [, token, key] = sent[0]!.headers.get("authorization")!.match(/^vapid t=(.+), k=(.+)$/)!;
  expect(key).toBe(publicKey);
  const [head, claims, signature] = token!.split(".");
  const point = buffer(publicKey);
  const jwk = { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") };
  expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" }, buffer(signature!))).toBe(true);
  expect(JSON.parse(buffer(claims!).toString())).toEqual({ aud: "https://web.push.apple.com", exp: noon.getTime() / 1000 + 12 * 3600, sub: "https://worthnook.app" });

  await late("School");
  await sendNewAlerts(db, {}, noon);
  await sendNewAlerts(db, {}, noon);
  expect(sent).toHaveLength(2);
  expect(phone.read(sent[1]!.body)).toEqual({
    title: "Worthnook", body: "School, ₹100, was due on 20 Dec.", navigate: "http://localhost/app/bills", app_badge: "1",
  });
  expect((await send(app, "DELETE", path, undefined, owner)).body).toEqual({ deleted: true });
  await late("Rent");
  await sendNewAlerts(db, {}, noon);
  expect(sent).toHaveLength(2);
});

test("a device stops getting notifications when it signs out or its address is gone", async () => {
  const { app, db, owner, signIn, late } = await household();
  const second = await signIn("login");
  await send(app, "PUT", path, browser("https://web.push.apple.com/gone").subscription, owner);
  await send(app, "PUT", path, browser("https://fcm.googleapis.com/kept").subscription, second);
  answer = url => new Response(null, { status: url.endsWith("gone") ? 410 : 201 });
  await late("School");
  await sendNewAlerts(db, {}, noon);
  expect(sent.map(({ url }) => url)).toEqual(["https://web.push.apple.com/gone", "https://fcm.googleapis.com/kept"]);
  expect((await send(app, "GET", path, undefined, owner)).body.endpoint).toBeNull();
  await send(app, "POST", "/api/v1/auth/logout", {}, second);
  await late("Rent");
  await sendNewAlerts(db, {}, noon);
  expect(sent).toHaveLength(2);
});

test("an alert that reached nobody is tried again, and one that reached somebody is not", async () => {
  const { app, db, owner, late } = await household();
  const config = { telegram: { botToken: "123:secret", chatId: "42" } };
  await send(app, "PUT", path, browser("https://web.push.apple.com/phone").subscription, owner);
  await late("School");
  answer = () => new Response(null, { status: 500 });
  await expect(sendNewAlerts(db, config, noon)).rejects.toThrow("500");
  answer = url => url.includes("telegram") ? Response.json({}) : new Response(null, { status: 500 });
  await sendNewAlerts(db, config, noon);
  expect(sent).toHaveLength(4);
  await sendNewAlerts(db, config, noon);
  expect(sent).toHaveLength(4);
});

test("agents, strangers, other addresses and the demo are refused", async () => {
  const { app, owner } = await household();
  const phone = browser("https://web.push.apple.com/phone").subscription;
  const { body: { token } } = await send(app, "POST", "/api/v1/tokens", { name: "Agent", scope: "full" }, owner);
  expect(token).toMatch(/^wnk_/);
  expect((await send(app, "PUT", path, phone, { authorization: "Bearer " + token })).status).toBe(403);
  expect((await send(app, "PUT", path, phone)).status).toBe(401);
  for (const wrong of [{ endpoint: "https://10.0.0.1/a" }, { p256dh: "A".repeat(87) }, { auth: "short" }, { extra: 1 }]) {
    expect((await send(app, "PUT", path, { ...phone, ...wrong }, owner)).status, JSON.stringify(wrong)).toBe(400);
  }
  expect((await send(app, "POST", path + "/test", undefined, owner)).status).toBe(409);
  const demo = await household({ demo: { username: "dev", password: "devpassword" } });
  expect((await send(demo.app, "PUT", path, phone, demo.owner)).body.code).toBe("demo");
  expect(sent).toEqual([]);
});
