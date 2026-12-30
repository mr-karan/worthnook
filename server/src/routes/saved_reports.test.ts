import { expect, test } from "vitest";

import * as schema from "../db/schema.ts";
import { send, testApp } from "../test_support.ts";

/** Two everyday categories, a project paid from two accounts, and a trip with a refund. */
function ledger() {
  const { app, db } = testApp();
  db.insert(schema.accounts).values([{ id: "bank", name: "Bank" }, { id: "old", name: "Old bank", archived: true }]).run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Costs" }).run();
  db.insert(schema.categories).values(["food", "travel", "interiors", "furniture"].map(id => ({ id, name: id[0]!.toUpperCase() + id.slice(1), groupId: "g" }))).run();
  const add = (id: string, date: string, categoryId: string | null, amountCents: number, payeeName: string, accountId = "bank") =>
    db.insert(schema.transactions).values({ id, date, categoryId, amountCents, payeeName, accountId }).run();
  add("tiles", "2025-03-04", "interiors", -90_000_00, "Tile shop", "old");
  add("sofa", "2025-06-02", "furniture", -40_000_00, "Sofa shop", "old");
  add("paint", "2026-12-01", "interiors", -10_000_00, "Painter");
  add("flight", "2026-12-10", "travel", -20_000_00, "Airline");
  add("refund", "2026-12-12", "travel", 5_000_00, "Airline");
  add("cafe", "2026-12-12", "food", -1_000_00, "Cafe");
  const call = async (method: string, path: string, body?: unknown) => send(app, method, "/api/v1/" + path, body);
  const save = async (name: string, filters: object) => {
    const { status, body } = await call("POST", "reports/saved", { name, filters });
    expect(status, JSON.stringify(body)).toBe(201);
    return body.report.id as string;
  };
  const read = async (id: string) => (await call("GET", "reports/saved/" + id)).body;
  return { app, db, call, save, read, add };
}

test("a trip and a long project each total what they list, and follow the ledger", async () => {
  const { call, save, read, add } = ledger();
  const trip = await save("Goa", { startDate: "2026-12-10", endDate: "2026-12-14" });
  const house = await save("House", { categoryId: ["interiors", "furniture"], startDate: "2025-01-01" });
  expect((await read(trip)).totals).toMatchObject({ spendingCents: 16_000_00, refundsCents: 5_000_00, count: 3,
    categories: [{ name: "Travel", spendingCents: 15_000_00 }, { name: "Food", spendingCents: 1_000_00 }], periods: [{}, { spendingCents: 0 }, {}] });
  expect((await read(house)).totals).toMatchObject({ spendingCents: 140_000_00, count: 3, startDate: "2025-03-04", endDate: "2026-12-01" });
  add("lamp", "2027-02-01", "interiors", -2_000_00, "Lamp shop");
  expect((await read(house)).totals).toMatchObject({ spendingCents: 142_000_00, endDate: "2027-02-01" });
  expect((await call("GET", "reports/saved")).body.reports).toMatchObject([{ name: "Goa", spendingCents: 16_000_00, count: 3, startDate: expect.any(String), endDate: expect.any(String) }, { name: "House", spendingCents: 142_000_00, count: 4 }]);
});

test("renaming or archiving keeps a report whole, and deleting what it filters by withholds the total until undone", async () => {
  const { call, save, read } = ledger();
  const only = await save("Interiors", { categoryId: ["interiors"] });
  const both = await save("House", { categoryId: ["interiors", "furniture"] });
  const except = await save("Without interiors", { excludeCategoryId: ["interiors"] });
  const account = await save("Old bank", { accountId: ["old"] });
  // Only a category with nothing left in it can be hidden.
  await call("POST", "budget/assign", { categoryId: "interiors", month: "2026-12", assignedCents: 10_000_00 });
  expect((await call("PATCH", "categories/interiors", { name: "Home interiors", hidden: true })).status).toBe(200);
  await call("PATCH", "accounts/bank", { archived: true });
  expect((await read(only)).totals.spendingCents).toBe(100_000_00);
  expect((await read(only)).totals.categories).toMatchObject([{ name: "Home interiors" }]);

  await call("DELETE", "categories/interiors");
  const { body: { changes: [deleted] } } = await call("GET", "changes?limit=1");
  for (const [id, filter] of [[only, "categoryId"], [both, "categoryId"], [except, "excludeCategoryId"]] as const) {
    expect(await read(id)).toMatchObject({ totals: null, gone: [{ filter, value: "interiors", name: "Home interiors" }] });
  }
  expect((await call("GET", "reports/saved")).body.reports.map((row: any) => row.spendingCents)).toEqual([null, null, 130_000_00, null]);
  // A name can change while a filter is gone. New filters must be real.
  expect((await call("PATCH", "reports/saved/" + only, { name: "Rooms" })).status).toBe(200);
  expect(await call("PATCH", "reports/saved/" + only, { filters: { categoryId: ["interiors"] } })).toMatchObject({ status: 400, body: { code: "report_filter_gone" } });
  await call("POST", "changes/undo", { id: deleted.id });
  expect((await read(only)).totals.spendingCents).toBe(100_000_00);

  await call("DELETE", "accounts/old");
  expect(await read(account)).toMatchObject({ totals: null, gone: [{ filter: "accountId", name: "Old bank" }] });
});

test("a payee filter follows the name, and is gone once no transaction has it", async () => {
  const { call, save, read } = ledger();
  const id = await save("Flights", { filterPayee: ["Airline"] });
  await call("PATCH", "transactions/refund", { payeeName: "Airline Ltd" });
  expect((await read(id)).totals.spendingCents).toBe(20_000_00);
  await call("PATCH", "transactions/flight", { payeeName: "Airline Ltd" });
  expect(await read(id)).toMatchObject({ totals: null, gone: [{ filter: "filterPayee", value: "Airline", name: "Airline" }] });
});

test("an empty period totals zero, which is not the same as a gone filter", async () => {
  const { save, read } = ledger();
  expect(await read(await save("March", { categoryId: ["food"], startDate: "2026-03-01", endDate: "2026-03-31" })))
    .toMatchObject({ gone: [], totals: { spendingCents: 0, count: 0, startDate: null, periods: [] } });
});

test("a report keeps its filters as sent, and refuses a taken name, an unknown filter and backward dates", async () => {
  const { call, save } = ledger();
  const filters = { query: "tile", accountId: ["old"], uncategorised: true };
  const id = await save("House", filters);
  expect((await call("PATCH", "reports/saved/" + id, { name: "Home" })).body.report).toMatchObject({ name: "Home", filters });
  expect(await call("POST", "reports/saved", { name: " home ", filters: {} })).toMatchObject({ status: 409, body: { code: "report_name_taken", id } });
  expect((await call("PATCH", "reports/saved/" + id, { name: "HOME" })).status).toBe(200);
  for (const bad of [{ metric: "income" }, { categoryId: [] }, { startDate: "2026-12-02", endDate: "2026-12-01" }, { categoryId: ["nope"] }]) {
    expect((await call("POST", "reports/saved", { name: "Bad", filters: bad })).status, JSON.stringify(bad)).toBe(400);
  }
  expect((await call("DELETE", "reports/saved/" + id)).body).toEqual({ deleted: true, id });
  expect((await call("GET", "reports/saved/" + id)).status).toBe(404);
});
