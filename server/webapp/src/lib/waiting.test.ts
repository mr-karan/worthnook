/** @vitest-environment jsdom */
import { QueryClient } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { AUTH_STATUS_KEY } from "@/api/auth";
import { bootstrapKey } from "@/api/ledger";
import type { NewTransaction } from "@/api/transactions";
import { authStatus, bootstrap, mockServer } from "@/test/harness";
import { stubCaches, stubPasskeys } from "@/test/offline";

const username = authStatus.owner!.username;
const lunch: NewTransaction = {
  id: "11111111-1111-4111-8111-111111111111", accountId: "a-hdfc", amountCents: -340_00, date: "2026-12-06", occurredAt: 5,
  categoryId: null, payeeName: "Quiet Cafe", notes: null, transferAccountId: null,
};
const taxi = { ...lunch, id: "22222222-2222-4222-8222-222222222222", payeeName: "Taxi" };

let kept: () => Promise<string>;
let device: ReturnType<typeof stubPasskeys>;
beforeEach(() => { kept = stubCaches(); device = stubPasskeys(); });
afterEach(() => vi.unstubAllGlobals());

/** The app as it starts: nothing in memory, and whatever the device holds. */
async function startApp(person: string | undefined = username) {
  vi.resetModules();
  const app = { ...await import("./waiting"), ...await import("./offlineCopy") };
  await app.syncWaiting(person);
  return { ...app, now: () => renderHook(() => app.useWaiting()).result.current };
}

async function turnedOn() {
  const client = new QueryClient();
  client.setQueryData(AUTH_STATUS_KEY, authStatus);
  client.setQueryData(bootstrapKey, bootstrap);
  const app = await startApp();
  await app.turnOn(client, username);
  await app.syncWaiting(username);
  return app;
}

/** Saves what it is sent, once for each ID. `answers` are what it does instead, in turn. */
function server(...answers: ("lost" | "down" | "refuse")[]) {
  const saved = new Map<string, NewTransaction>();
  let posts = 0;
  mockServer({ "POST /api/v1/transactions": ({ body }: { body: NewTransaction }) => {
    posts += 1;
    const answer = answers.shift();
    if (answer === "down") throw new TypeError("Failed to fetch");
    if (answer === "refuse") return new Response(JSON.stringify({ error: "This account is archived.", code: "invalid" }), { status: 422 });
    if (saved.has(body.id)) return new Response(JSON.stringify({ error: "Exists", code: "transaction_id_conflict" }), { status: 409 });
    saved.set(body.id, body);
    if (answer === "lost") throw new TypeError("Failed to fetch");
    return { transaction: body };
  }, ...Object.fromEntries([lunch.id, taxi.id].map((id) => [`GET /api/v1/transactions/${id}`, () => ({ transaction: { tags: [], ...saved.get(id) } })])) });
  return { saved, posts: () => posts };
}

test("an expense waits without being readable, and is sent as it was made", async () => {
  const app = await turnedOn();
  await app.keepExpense(lunch);
  expect(app.now().ids).toEqual([lunch.id]);
  for (const secret of ["Quiet Cafe", "34000", "a-hdfc"]) expect(await kept()).not.toContain(secret);
  const { saved } = server();
  expect(await app.sendWaiting(new QueryClient())).toBe(1);
  expect(saved.get(lunch.id)).toEqual(lunch);
  expect(app.now()).toMatchObject({ ids: [], open: [] });
  expect(await app.waitingIds()).toEqual([]);
});

test("after the app is closed, the passkey opens what waits", async () => {
  await (await turnedOn()).keepExpense(lunch);
  const app = await startApp();
  expect(app.now()).toMatchObject({ ids: [lunch.id], open: [] });
  const { posts } = server();
  expect(await app.sendWaiting(new QueryClient())).toBe(0);
  expect(posts()).toBe(0);
  device.choose = "theirs";
  await expect(app.unlockWaiting()).rejects.toThrow("Your passkey was not confirmed");
  device.choose = "mine";
  await app.unlockWaiting();
  expect(app.now().open).toEqual([lunch]);
  expect(await app.sendWaiting(new QueryClient())).toBe(1);
});

test("a lost answer or a server that is still down never loses an expense or saves it twice", async () => {
  const app = await turnedOn();
  await app.keepExpense(lunch);
  await app.keepExpense(taxi);
  const { saved } = server("down", "lost");
  const client = new QueryClient();
  expect(await app.sendWaiting(client)).toBe(0);
  expect(await app.sendWaiting(client)).toBe(0);
  expect([...saved.keys()]).toEqual([lunch.id]);
  expect(app.now().ids).toEqual([lunch.id, taxi.id]);
  const both = await Promise.all([app.sendWaiting(client), app.sendWaiting(client)]);
  expect(both).toEqual([2, 0]);
  expect([...saved.values()]).toEqual([lunch, taxi]);
  expect(await app.waitingIds()).toEqual([]);
});

test("an expense changed after its first try was saved stays, and says so", async () => {
  const app = await turnedOn();
  const { saved } = server();
  saved.set(lunch.id, { ...lunch, amountCents: -300_00 });
  await app.keepExpense(lunch);
  const client = new QueryClient();
  expect(await app.sendWaiting(client)).toBe(0);
  expect(app.now().open).toEqual([{ ...lunch, problem: "Already saved with other details. Correct it in Activity, then delete it here." }]);
  expect(await app.waitingIds()).toEqual([lunch.id]);
  saved.set(lunch.id, lunch);
  expect(await app.sendWaiting(client, true)).toBe(1);
  expect(await app.waitingIds()).toEqual([]);
});

test("an expense deleted in another tab is not sent by this one", async () => {
  const app = await turnedOn();
  await app.keepExpense(lunch);
  await app.keepExpense(taxi);
  await app.deleteWaiting(lunch.id);
  const { saved } = server();
  expect(await app.sendWaiting(new QueryClient())).toBe(1);
  expect([...saved.keys()]).toEqual([taxi.id]);
  expect(app.now()).toMatchObject({ ids: [], open: [] });
});

test("a refused expense stays with the reason, and does not hold up the next", async () => {
  const app = await turnedOn();
  await app.keepExpense(lunch);
  await app.keepExpense(taxi);
  const { saved, posts } = server("refuse");
  const client = new QueryClient();
  expect(await app.sendWaiting(client)).toBe(1);
  expect(app.now().open).toEqual([{ ...lunch, problem: "This account is archived." }]);
  await app.sendWaiting(client);
  expect(posts()).toBe(2);
  expect(await app.sendWaiting(client, true)).toBe(1);
  expect(saved.get(lunch.id)).toEqual(lunch);
});

test("signing out, somebody else signing in and turning it off cannot lose an expense", async () => {
  const app = await turnedOn();
  await app.keepExpense(lunch);
  await expect(app.turnOff()).rejects.toThrow("Send or delete them first.");
  await expect(app.turnOn(new QueryClient(), "somebody-else")).rejects.toThrow("Send or delete them first.");
  await app.syncWaiting(undefined);
  expect(app.now()).toMatchObject({ ids: [], open: [] });
  await app.syncWaiting("somebody-else");
  expect(app.now()).toMatchObject({ ids: [], open: [] });
  await expect(app.keepExpense(taxi)).rejects.toThrow("Could not keep this expense");
  const asked = device.asked;
  await app.syncWaiting(username);
  expect(app.now()).toMatchObject({ ids: [lunch.id], open: [] });
  await app.unlockWaiting();
  expect(device.asked).toBe(asked + 1);
  expect(app.now().open).toEqual([lunch]);
  await app.dropWaiting(lunch.id);
  await app.syncWaiting("somebody-else");
  expect(await kept()).toBe("");
});

test("without offline figures nothing can wait", async () => {
  const app = await startApp();
  await expect(app.keepExpense(lunch)).rejects.toThrow("Could not keep this expense");
  expect(await kept()).toBe("");
});
