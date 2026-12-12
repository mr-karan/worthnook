import { expect, test } from "vitest";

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
  expect((await send(app, "DELETE", `/api/v1/categories/${category.id}`)).status).toBe(404);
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
