import { expect, onTestFinished, test, vi } from "vitest";

import { canonicalCreditCardPaymentsGroupId } from "../canonical_ids.ts";
import * as schema from "../db/schema.ts";
import { send, testApp } from "../test_support.ts";

async function seed() {
  const { app, db } = testApp();
  const group = (await send(app, "POST", "/api/v1/category-groups", { name: "Everyday", sortOrder: 2 })).body.group;
  const category = (await send(app, "POST", "/api/v1/categories", { name: "Groceries", groupId: group.id, hidden: true, sortOrder: 4 })).body.category;
  return { app, db, group, category };
}

test("a category needs a real group, and a group with categories cannot be deleted", async () => {
  const { app, group, category } = await seed();
  expect((await send(app, "POST", "/api/v1/categories", { name: "Fuel", groupId: "nope" })).status).toBe(404);
  const blocked = await send(app, "DELETE", `/api/v1/category-groups/${group.id}`);
  expect(blocked.status).toBe(409);
  expect(blocked.body.code).toBe("group_not_empty");
  await send(app, "DELETE", `/api/v1/categories/${category.id}`);
  expect((await send(app, "DELETE", `/api/v1/category-groups/${group.id}`)).status).toBe(200);
});

test("a sparse rename keeps hidden and sort order", async () => {
  const { app, category, group } = await seed();
  const renamed = await send(app, "PATCH", `/api/v1/categories/${category.id}`, { name: "Food & groceries" });
  expect(renamed.body.category).toMatchObject({ name: "Food & groceries", hidden: true, sortOrder: 4, groupId: group.id });
  const regrouped = await send(app, "PATCH", `/api/v1/category-groups/${group.id}`, { isIncome: true });
  expect(regrouped.body.group).toMatchObject({ name: "Everyday", isIncome: true, sortOrder: 2 });
});

test("deleting a category uncategorises its rows and bills and drops its budgets, target and payee memory", async () => {
  const { app, db, category } = await seed();
  const bank = (await send(app, "POST", "/api/v1/accounts", { name: "Bank" })).body.account.id;
  await send(app, "POST", "/api/v1/transactions", { accountId: bank, amountCents: -100, date: "2026-09-01", payeeName: "Blinkit", categoryId: category.id });
  await send(app, "POST", "/api/v1/bills", { name: "Milk", accountId: bank, categoryId: category.id, amountCents: -900, cadence: "monthly", nextDueDate: "2026-10-01" });
  await send(app, "POST", "/api/v1/budget/assign", { categoryId: category.id, month: "2026-09", assignedCents: 500 });
  await send(app, "PUT", `/api/v1/budget/targets/${category.id}`, { month: "2026-09", target: { kind: "monthly", behavior: "refill", amountCents: 500, dueDay: null } });
  expect(db.select().from(schema.payeeCategories).all()).toHaveLength(1);

  expect((await send(app, "DELETE", `/api/v1/categories/${category.id}`)).status).toBe(200);
  expect(db.select().from(schema.transactions).all().map((r) => r.categoryId)).toEqual([null]);
  expect(db.select().from(schema.recurrences).all().map((r) => r.categoryId)).toEqual([null]);
  expect(db.select().from(schema.budgets).all()).toEqual([]);
  expect(db.select().from(schema.categoryTargets).all()).toEqual([]);
  expect(db.select().from(schema.payeeCategories).all()).toEqual([]);
  const again = await send(app, "DELETE", `/api/v1/categories/${category.id}`);
  expect(again.status).toBe(404);
  expect(again.body.error).toBe("This category was deleted.");
});

test("an existing assignment cannot disappear by moving a category or switching its group to income", async () => {
  const { app, group, category } = await seed();
  const income = (await send(app, "POST", "/api/v1/category-groups", { name: "Income", isIncome: true })).body.group;
  expect((await send(app, "POST", "/api/v1/budget/assign", {
    categoryId: category.id, month: "2026-09", assignedCents: 500,
  })).status).toBe(200);
  expect((await send(app, "PATCH", "/api/v1/category-groups/" + group.id, { isIncome: true })).status).toBe(409);
  expect((await send(app, "PATCH", "/api/v1/categories/" + category.id, { groupId: income.id })).status).toBe(409);
});

const TODAY = "2026-12-15";

/** Three categories with nothing in them and a bank account, in the middle of a month. */
function household() {
  vi.useFakeTimers({ now: new Date(TODAY + "T09:00:00Z") });
  onTestFinished(() => { vi.useRealTimers(); });
  const { app, db } = testApp();
  db.insert(schema.accounts).values({ id: "bank", name: "Bank", openingBalanceCents: 1_000_00 }).run();
  db.insert(schema.categoryGroups).values([{ id: "home", name: "Home" }, { id: "fun", name: "Fun" }, { id: "away", name: "Away" }]).run();
  db.insert(schema.categories).values([["c", "Cinema"], ["a", "Arcade"], ["b", "Bowling"]].map(([id, name]) => ({ id: id!, name: name!, groupId: "fun" }))).run();
  db.insert(schema.categories).values([{ id: "rent", name: "Rent", groupId: "home" }, { id: "trip", name: "Trip", groupId: "away" }]).run();
  const call = (method: string, path: string, body?: unknown) => send(app, method, "/api/v1/" + path, body);
  const plan = async (month = "2026-12") => (await call("GET", "budget/plan?month=" + month)).body;
  const row = async (id: string, month?: string) => (await plan(month)).groups.flatMap((g: any) => g.categories).find((c: any) => c.categoryId === id);
  const order = async () => (await plan()).groups.map((g: any) => [g.groupId, ...g.categories.map((c: any) => c.categoryId)].join(" "));
  const spend = async (date: string, categoryId: string, amountCents: number): Promise<string> =>
    (await call("POST", "transactions", { accountId: "bank", date, categoryId, amountCents })).body.transaction.id;
  return { app, db, call, plan, row, order, spend };
}

test("a category moves by one command that Undo takes back, and lists show the same order as Plan", async () => {
  const { db, call, order } = household();
  const inFun = async () => (await call("GET", "bootstrap")).body.categories.filter((c: any) => c.groupId === "fun").map((c: any) => c.id).join(" ");
  expect(await order()).toEqual(["home rent", "fun c a b", "away trip"]);
  const { status, body } = await call("POST", "categories/b/move", { beforeId: "a" });
  expect([status, body]).toEqual([200, { moved: true, id: "b", changeId: expect.any(Number) }]);
  expect(await order()).toEqual(["home rent", "fun c b a", "away trip"]);
  expect(await inFun()).toBe("c b a");
  expect(db.select().from(schema.changes).all()).toHaveLength(1);
  // A new one goes last once a group has an order.
  const added = (await call("POST", "categories", { name: "Aquarium", groupId: "fun" })).body.category.id;
  expect(await inFun()).toBe("c b a " + added);
  await call("DELETE", "categories/" + added);

  await call("POST", "categories/c/move", { beforeId: null });
  expect((await order())[1]).toBe("fun b a c");
  // Moving where it already is changes nothing, so there is nothing to undo.
  expect((await call("POST", "categories/c/move", { beforeId: null })).body.changeId).toBeNull();
  await call("POST", "changes/undo", { id: body.changeId });

  // One that comes from another group goes last.
  await call("PATCH", "categories/rent", { groupId: "fun" });
  expect((await order()).find((line: string) => line.startsWith("fun"))).toMatch(/ rent$/);
});

test("undoing a move puts the order back", async () => {
  const { call, order } = household();
  const { changeId } = (await call("POST", "categories/b/move", { beforeId: "c" })).body;
  expect((await order())[1]).toBe("fun b c a");
  expect((await call("POST", "changes/undo", { id: changeId })).status).toBe(200);
  expect((await order())[1]).toBe("fun c a b");
});

test("groups move among each other, and card payments and other groups are refused", async () => {
  const { db, call, order } = household();
  await call("POST", "accounts", { name: "Visa", kind: "credit_card" });
  const { body } = await call("POST", "category-groups/away/move", { beforeId: "home" });
  expect((await order()).map((line: string) => line.split(" ")[0]).slice(0, 3)).toEqual(["away", "home", "fun"]);
  await call("POST", "category-groups/home/move", { beforeId: null });
  expect((await order()).map((line: string) => line.split(" ")[0])).toEqual(["away", "fun", "home", canonicalCreditCardPaymentsGroupId()]);
  expect(body.changeId).toEqual(expect.any(Number));
  expect(await call("POST", "category-groups/home/move", { beforeId: canonicalCreditCardPaymentsGroupId() })).toMatchObject({ status: 409, body: { code: "order_changed" } });
  expect(await call("POST", `category-groups/${canonicalCreditCardPaymentsGroupId()}/move`, { beforeId: null })).toMatchObject({ status: 409, body: { code: "card_payment_category" } });
  // A neighbour from another group, or one deleted meanwhile, is no place to go.
  expect(await call("POST", "categories/a/move", { beforeId: "rent" })).toMatchObject({ status: 409, body: { code: "order_changed" } });
  expect((await call("POST", "categories/a/move", { beforeId: "b", extra: 1 })).status).toBe(400);
  expect(db.select().from(schema.categories).all().find(c => c.id === "a")!.sortOrder).toBe(0);
});

test("a category that holds money or still has something to pay cannot be hidden", async () => {
  const { call, spend } = household();
  const hide = (id: string) => call("PATCH", "categories/" + id, { hidden: true });
  await call("POST", "budget/assign", { categoryId: "a", month: "2026-12", assignedCents: 50_00 });
  expect(await hide("a")).toMatchObject({ status: 409, body: { code: "category_in_use", error: "Move ₹50 out of “Arcade” before hiding it." } });
  await spend("2026-12-02", "b", -20_00);
  expect((await hide("b")).body.error).toBe("“Bowling” is overspent by ₹20. Cover it before hiding it.");
  await call("POST", "budget/assign", { categoryId: "c", month: "2027-01", assignedCents: 5_00 });
  expect((await hide("c")).body.error).toBe("“Cinema” has money assigned in a later month. Take it back before hiding it.");
  await call("POST", "bills", { name: "Landlord", accountId: "bank", categoryId: "rent", amountCents: -900_00, cadence: "monthly", nextDueDate: "2027-02-01" });
  expect((await hide("rent")).body.error).toBe("“Landlord” in Bills uses “Rent”. Choose another category for it before hiding this one.");
  // One that is already hidden can still be renamed whatever is in it.
  expect((await hide("trip")).status).toBe(200);
  await spend("2026-12-03", "trip", -1_00);
  expect((await call("PATCH", "categories/trip", { name: "Travel", hidden: true })).status).toBe(200);
});

test("a hidden category stays in past months and reports, asks for nothing, and comes back when money reaches it", async () => {
  const { app, call, plan, row, spend } = household();
  await call("POST", "budget/assign", { categoryId: "a", month: "2026-11", assignedCents: 30_00 });
  await spend("2026-11-05", "a", -30_00);
  await call("PUT", "budget/targets/a", { month: "2026-12", target: { kind: "monthly", behavior: "set_aside", amountCents: 40_00, dueDay: null } });
  expect((await plan()).underfundedCents).toBe(40_00);
  const before = await plan("2026-11");
  const { changeId } = (await call("PATCH", "categories/a", { hidden: true })).body;

  expect(await row("a", "2026-11")).toEqual({ ...before.groups.find((g: any) => g.groupId === "fun").categories.find((c: any) => c.categoryId === "a"), hidden: true });
  expect(await row("a")).toMatchObject({ hidden: true, tucked: true, target: null, targetProgress: null });
  expect(await row("a", "2026-10")).toMatchObject({ tucked: true });
  const now = await plan();
  expect([now.underfundedCents, now.targetsNeededCents, now.readyToAssign]).toEqual([0, 0, 970_00]);
  const launch = (await call("GET", "bootstrap")).body;
  expect(launch.categories.map((c: any) => c.id)).not.toContain("a");
  expect(launch.hiddenCategories.map((c: any) => c.name)).toEqual(["Arcade"]);
  expect((await call("GET", "budget/snapshot")).body.categories.map((c: any) => c.id)).not.toContain("a");
  expect((await call("GET", "reports/period?startDate=2026-11-01&endDate=2026-11-30")).body.categories).toMatchObject([{ name: "Arcade", spendingCents: 30_00 }]);
  // Copying last month would put money where nobody looks.
  await call("POST", "budget/auto-assign", { month: "2026-12", strategy: "assigned_last_month" });
  expect((await row("a")).assignedCents).toBe(0);

  const late = await spend("2026-12-10", "a", -7_00);
  const surfaced = await row("a");
  expect(surfaced).toMatchObject({ hidden: true, availableCents: -7_00, status: "overspent" });
  expect(surfaced).not.toHaveProperty("tucked");
  expect((await call("GET", "budget/snapshot")).body.categories.map((c: any) => c.id)).toContain("a");
  expect((await plan()).groups.flatMap((g: any) => g.categories).reduce((sum: number, c: any) => sum + c.availableCents, 0)).toBe((await plan()).readyToAssignParts.availableCents);

  await send(app, "DELETE", "/api/v1/transactions/" + late);
  expect((await call("POST", "changes/undo", { id: changeId })).status).toBe(200);
  expect(await row("a")).toMatchObject({ target: { amountCents: 40_00 }, status: "underfunded" });
  expect(await row("a")).not.toHaveProperty("hidden");
});
