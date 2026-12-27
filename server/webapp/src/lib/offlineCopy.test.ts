import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { AUTH_STATUS_KEY } from "@/api/auth";
import { bootstrapKey, budgetKey } from "@/api/ledger";
import { authStatus, bootstrap } from "@/test/harness";
import { stubCaches, stubPasskeys } from "@/test/offline";
import { copyDate, forgetUnless, isOn, keepCopy, openCopy, turnOn } from "./offlineCopy";

let kept: () => Promise<string>;
let device: ReturnType<typeof stubPasskeys>;
const username = authStatus.owner!.username;
const READ_AT = Date.UTC(2026, 11, 27, 8, 32);

beforeEach(() => { kept = stubCaches(); device = stubPasskeys(); });
afterEach(() => vi.unstubAllGlobals());

function signedIn() {
  const client = new QueryClient();
  client.setQueryData(AUTH_STATUS_KEY, authStatus);
  client.setQueryData(bootstrapKey, bootstrap, { updatedAt: READ_AT });
  client.setQueryData(["access", "u", "/api/v1/auth/passkeys"], { passkeys: ["secret-name"] });
  return client;
}

test("nothing is kept until the person turns it on", async () => {
  await keepCopy(signedIn());
  expect(await kept()).toBe("");
  expect(await copyDate()).toBeUndefined();
});

test("the passkey opens the same figures in a new app, and nothing else on the device can read them", async () => {
  await turnOn(signedIn(), username);
  const stored = await kept();
  for (const readable of ["HDFC Savings", "Dining out", "4000000", "ledger", "bootstrap"]) expect(stored).not.toContain(readable);
  expect(await copyDate()).toBe(READ_AT);

  const later = new QueryClient();
  await openCopy(later);
  expect(later.getQueryData(bootstrapKey)).toEqual(bootstrap);
  expect(later.getQueryState(bootstrapKey)!.dataUpdatedAt).toBe(READ_AT);
  expect(later.getQueryData(AUTH_STATUS_KEY)).toEqual(authStatus);
  expect(later.getQueryCache().findAll({ queryKey: ["access"] })).toEqual([]);
});

test("renewing the copy never asks for the passkey", async () => {
  const client = signedIn();
  await turnOn(client, username);
  client.setQueryData(bootstrapKey, { ...bootstrap, today: "2026-12-07" }, { updatedAt: READ_AT + 1000 });
  await keepCopy(client);
  expect(device.asked).toBe(1);
  const later = new QueryClient();
  await openCopy(later);
  expect(later.getQueryData(bootstrapKey)).toMatchObject({ today: "2026-12-07" });
});

test("a figure that a change has made old is left out", async () => {
  const client = signedIn();
  client.setQueryData(budgetKey("2026-11"), bootstrap.budget);
  await turnOn(client, username);
  await client.invalidateQueries({ queryKey: budgetKey("2026-11") });
  await keepCopy(client);
  const later = new QueryClient();
  await openCopy(later);
  expect(later.getQueryData(budgetKey("2026-11"))).toBeUndefined();
  expect(later.getQueryData(bootstrapKey)).toBeTruthy();
});

test("another passkey, or none, opens nothing", async () => {
  await turnOn(signedIn(), username);
  device.choose = "theirs";
  const later = new QueryClient();
  await expect(openCopy(later)).rejects.toThrow("Your passkey was not confirmed. Try again.");
  expect(later.getQueryCache().getAll()).toEqual([]);
});

test("a changed copy is refused", async () => {
  await turnOn(signedIn(), username);
  const store = await caches.open("worthnook-offline");
  const copy = (await store.match("/app/offline/copy"))!;
  const bytes = new Uint8Array(await copy.arrayBuffer());
  bytes[bytes.length - 20]! ^= 1;
  await store.put("/app/offline/copy", new Response(bytes, { headers: copy.headers }));
  await expect(openCopy(new QueryClient())).rejects.toThrow("The saved copy could not be opened.");
});

test("a passkey that cannot make a key says so and keeps nothing", async () => {
  stubPasskeys(false);
  await expect(turnOn(signedIn(), username)).rejects.toThrow("This passkey can sign you in but cannot lock a copy.");
  expect(await kept()).toBe("");
});

test("turning it on again never uses the same key twice", async () => {
  const lock = async () => (await (await caches.open("worthnook-offline")).match("/app/offline/lock"))!.json() as Promise<{ salt: string }>;
  await turnOn(signedIn(), username);
  const first = await lock();
  await turnOn(signedIn(), username);
  expect((await lock()).salt).not.toBe(first.salt);
});

test("signing out deletes the figures, and somebody else signing in deletes everything", async () => {
  const client = signedIn();
  await turnOn(client, username);
  await forgetUnless(username);
  expect(await copyDate()).toBe(READ_AT);
  await forgetUnless(undefined);
  expect(await copyDate()).toBeUndefined();
  expect(await isOn(username)).toBe(true);
  await keepCopy(client);
  expect(await copyDate()).toBe(READ_AT);
  await forgetUnless("somebody-else");
  expect(await kept()).toBe("");
});

test("signing out while the copy is being written leaves no figures behind", async () => {
  const client = signedIn();
  await turnOn(client, username);
  const writing = keepCopy(client);
  client.setQueryData(AUTH_STATUS_KEY, { ...authStatus, loggedIn: false, owner: undefined });
  await writing;
  expect(await copyDate()).toBeUndefined();
});
