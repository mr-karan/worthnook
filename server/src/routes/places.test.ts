import { expect, test } from "vitest";

import * as schema from "../db/schema.ts";
import { send, testApp } from "../test_support.ts";

const CAFE = { lat: 12.97194, lng: 77.64115, name: "Indiranagar" };
const range = "startDate=2026-12-01&endDate=2026-12-31";

function makeApp() {
  const { app, db } = testApp();
  db.insert(schema.accounts).values([{ id: "bank", name: "Bank" }, { id: "cash", name: "Cash", kind: "cash" }]).run();
  db.insert(schema.categoryGroups).values([{ id: "g", name: "Everyday" }, { id: "inv", name: "Investing", isInvesting: true }]).run();
  db.insert(schema.categories).values([{ id: "food", groupId: "g", name: "Eating out" }, { id: "sip", groupId: "inv", name: "SIP" }]).run();
  const log = async (fields: object) => {
    const res = await send(app, "POST", "/api/v1/transactions", { accountId: "bank", categoryId: "food", payeeName: "Cafe", amountCents: -10000, date: "2026-12-10", ...fields });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body;
  };
  const places = async () => (await send(app, "GET", `/api/v1/reports/places?${range}`)).body;
  return { app, db, log, places };
}

test("purchases a few steps apart are one place, and every place adds up to the total", async () => {
  const { log, places } = makeApp();
  await log({ location: CAFE });
  // About 40 metres away, and a refund.
  await log({ location: { ...CAFE, lat: CAFE.lat + 0.00036 }, amountCents: 2000 });
  await log({ location: { lat: 12.9352, lng: 77.6245, name: "Koramangala" }, payeeName: "Zepto", amountCents: -50000 });
  await log({ amountCents: -700 });
  // None of these is spending.
  await log({ location: CAFE, categoryId: "sip" });
  await log({ location: CAFE, categoryId: null, payeeName: null, transferAccountId: "cash" });
  await log({ location: CAFE, date: "2026-11-30" });
  const body = await places();
  expect(body).toMatchObject({ spendingCents: 58000, count: 3, unplaced: { spendingCents: 700, count: 1 } });
  expect(body.places.map(({ transactions, ...place }: any) => ({ ...place, rows: transactions.length }))).toEqual([
    { lat: 12.9352, lng: 77.6245, name: "Koramangala", payeeName: "Zepto", payeeCount: 1, spendingCents: 50000, count: 1, rows: 1 },
    { lat: expect.closeTo(CAFE.lat, 3), lng: CAFE.lng, name: "Indiranagar", payeeName: "Cafe", payeeCount: 1, spendingCents: 8000, count: 2, rows: 2 },
  ]);
});

test("places on either side of the date line are close", async () => {
  const { log, places } = makeApp();
  await log({ location: { lat: 0, lng: 179.9999 } });
  await log({ location: { lat: 0, lng: -179.9999 } });
  expect((await places()).places).toHaveLength(1);
});

test("a location is rounded, can be changed and removed, and undo brings it back", async () => {
  const { app, log } = makeApp();
  const { transaction } = await log({ location: { lat: 12.971941234, lng: 77.641152345 } });
  expect(transaction.location).toEqual({ lat: 12.97194, lng: 77.64115, name: null });
  const path = `/api/v1/transactions/${transaction.id}`;
  const read = async () => (await send(app, "GET", path)).body.transaction.location;
  await send(app, "PATCH", path, { notes: "x" });
  expect(await read()).not.toBeNull();
  const { body: { changeId } } = await send(app, "PATCH", path, { location: null });
  expect(await read()).toBeNull();
  expect((await send(app, "POST", "/api/v1/changes/undo", { id: changeId })).status).toBe(200);
  expect(await read()).toEqual({ lat: 12.97194, lng: 77.64115, name: null });
});

test("a location must be on Earth and hold nothing else", async () => {
  const { app } = makeApp();
  for (const location of [{ lat: 91, lng: 0 }, { lat: 0, lng: 181 }, { lat: 1 }, { ...CAFE, accuracy: 5 }]) {
    expect((await send(app, "POST", "/api/v1/transactions", { accountId: "bank", amountCents: -1, date: "2026-12-10", location })).status).toBe(400);
  }
});
