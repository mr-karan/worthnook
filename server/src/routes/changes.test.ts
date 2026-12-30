import { sql } from "drizzle-orm";
import { expect, test } from "vitest";

import { addApp } from "../auth/apps.ts";
import { issueExpenseToken } from "../auth/expense_tokens.ts";
import { createSession } from "../auth/sessions.ts";
import { issueToken } from "../auth/tokens.ts";
import type { Db } from "../db/index.ts";
import { users } from "../db/schema.ts";
import { send, testApp } from "../test_support.ts";

const TABLES = ["settings", "accounts", "category_groups", "categories", "category_targets", "budgets", "transactions", "recurrences", "payee_categories", "bootstrap_receipts", "saved_reports"];
const dump = (db: Db) => JSON.stringify(TABLES.map(table => db.all<object>(sql.raw(`SELECT * FROM ${table}`)).map(row => JSON.stringify(row)).sort()));

test("undo restores a row saved before a column existed, and refuses once the row has moved on", async () => {
  const { app, db } = testApp();
  const post = async (path: string, body: unknown, method = "POST") => (await send(app, method, "/api/v1/" + path, body)).body;
  const { group } = await post("category-groups", { name: "Needs" });
  const { category } = await post("categories", { name: "Rent", groupId: group.id });
  const start = dump(db);
  await send(app, "DELETE", "/api/v1/categories/" + category.id);
  const [{ id }] = (await send(app, "GET", "/api/v1/changes?limit=1")).body.changes;
  db.run(sql`UPDATE changes SET rows = json_remove(rows, '$[0].before.hidden') WHERE id = ${id}`);
  const undone = await post("changes/undo", { id });
  expect(dump(db)).toBe(start);

  await post("categories/" + category.id, { name: "Home" }, "PATCH");
  const refused = await send(app, "POST", "/api/v1/changes/undo", { id: undone.id });
  expect(refused).toMatchObject({ status: 409, body: { code: "change_superseded", row: { table: "categories", name: "Rent" } } });
  expect((await send(app, "GET", "/api/v1/categories")).body.categories).toMatchObject([{ name: "Home" }]);
});

test("undo reaches a target saved before targets had months", async () => {
  const { app, db } = testApp();
  const { body: { group } } = await send(app, "POST", "/api/v1/category-groups", { name: "Needs" });
  const { body: { category } } = await send(app, "POST", "/api/v1/categories", { name: "Travel", groupId: group.id });
  const target = { kind: "monthly", behavior: "set_aside", amountCents: 20_000_00, dueDay: null };
  await send(app, "PUT", "/api/v1/budget/targets/" + category.id, { month: "2026-12", target });
  const start = dump(db);
  await send(app, "PUT", "/api/v1/budget/targets/" + category.id, { month: "2026-12", target: { ...target, amountCents: 1 } });
  const [{ id }] = (await send(app, "GET", "/api/v1/changes?limit=1")).body.changes;
  // 0.5.0 had no end month, and saved no start as null.
  db.run(sql`UPDATE changes SET rows = json_remove(json_set(rows, '$[0].before.startMonth', NULL, '$[0].after.startMonth', NULL), '$[0].before.endMonth', '$[0].after.endMonth') WHERE id = ${id}`);
  expect((await send(app, "POST", "/api/v1/changes/undo", { id })).status).toBe(200);
  expect(dump(db)).toBe(start);
});

test("saving the same values again records no change", async () => {
  const { app } = testApp();
  const { body: { account } } = await send(app, "POST", "/api/v1/accounts", { name: "Bank" });
  const recorded = async () => (await send(app, "GET", "/api/v1/changes")).body.changes.length;
  expect(await recorded()).toBe(1);
  expect((await send(app, "PATCH", "/api/v1/accounts/" + account.id, { name: "Bank" })).status).toBe(200);
  expect(await recorded()).toBe(1);
});

test("history from a newer version still lists, and undoing it is refused", async () => {
  const { app, db } = testApp();
  await send(app, "POST", "/api/v1/accounts", { name: "Bank" });
  const start = dump(db);
  db.run(sql`INSERT INTO changes (operation, rows) VALUES ('newer', '[{"table":"not_here_yet","before":null,"after":{"id":"x"}}]')`);
  expect((await send(app, "GET", "/api/v1/changes")).body.changes).toMatchObject([{ operation: "newer", rowCounts: { not_here_yet: 1 } }, { operation: "create_account" }]);
  expect(await send(app, "POST", "/api/v1/changes/undo", { id: 2 })).toMatchObject({ status: 409, body: { code: "change_from_newer_version" } });
  expect(dump(db)).toBe(start);
});

test("a step with wrong arguments is refused by name and saves nothing", async () => {
  const { app, db } = testApp();
  const start = dump(db);
  const steps = [{ tool: "create_account", args: { body: { name: "Bank" } } }, { tool: "create_account", args: { body: { name: "" } } }];
  for (const [path, body] of [["changes/preview", { steps }], ["changes", { requestId: crypto.randomUUID(), steps }]] as const) {
    expect(await send(app, "POST", "/api/v1/" + path, body)).toMatchObject({ status: 400, body: { code: "validation_failed", issues: [{ path: "steps.1.args.body.name" }] } });
  }
  expect(dump(db)).toBe(start);
});

test("a change list cannot reach sign-in or token administration", async () => {
  const { app } = testApp();
  for (const tool of ["create_token", "revoke_token", "change_password", "logout"]) {
    expect((await send(app, "POST", "/api/v1/changes/preview", { steps: [{ tool }] })).body).toMatchObject({ code: "unknown_step" });
  }
});

/** A signed-in household of two, with every kind of token. Each entry sends requests as that caller. */
async function household() {
  const { app, db } = testApp({ requireAuth: true });
  const as = (token: string) => (method: string, path: string, body?: unknown) => send(app, method, "/api/v1/" + path, body, { authorization: "Bearer " + token });
  const person = (name: string, role: "owner" | "member") => as(createSession(db, db.insert(users).values({ id: name, name, username: name.toLowerCase(), role }).returning().get().id).token);
  const asha = person("Asha", "owner"), ravi = person("Ravi", "member");
  const { body: { account } } = await asha("POST", "accounts", { name: "Bank" });
  const spend = async (who: typeof asha, payeeName: string) =>
    (await who("POST", "transactions", { accountId: account.id, amountCents: -100, date: "2026-09-01", payeeName })).body.transaction.id as string;
  return {
    db, spend, asha, ravi,
    agent: as(issueToken(db, { name: "Claude", scope: "full" }).token),
    reader: as(issueToken(db, { name: "Reader", scope: "read-only" }).token),
    app: as(addApp(db, { name: "App", access: { transactions: "change", accounts: "change", plan: "change", bills: "change", payees: "read", reports: "read" } }).token),
    expenses: as(issueExpenseToken(db, { name: "Adds", userId: "Asha", accountIds: [account.id], maxAmountCents: 100_00 }).token),
  };
}

test("everyone in the household sees every change, and anyone who may change the ledger can undo any of them", async () => {
  const { db, spend, asha, ravi, agent, reader, app, expenses } = await household();
  await spend(asha, "Grocer");
  await spend(ravi, "Cafe");
  await spend(agent, "Metro");
  const seen = [{ actor: "Claude", undone: false, rows: [{ name: "Metro" }] }, { actor: "Ravi", rows: [{ name: "Cafe" }] }, { actor: "Asha", rows: [{ name: "Grocer" }] }];
  for (const who of [asha, ravi, agent, reader]) expect((await who("GET", "changes?limit=3")).body.changes).toMatchObject(seen);
  for (const who of [app, expenses]) expect((await who("GET", "changes")).status).toBe(403);

  const [metro, cafe, grocer] = (await asha("GET", "changes?limit=3")).body.changes;
  const start = dump(db);
  for (const who of [reader, app, expenses]) expect((await who("POST", "changes/undo", { id: metro.id })).status).toBe(403);
  expect(dump(db)).toBe(start);
  // A member undoes an owner's change, an owner a member's, and an owner an agent's.
  for (const [who, change] of [[ravi, grocer], [asha, cafe], [asha, metro]] as const) expect((await who("POST", "changes/undo", { id: change.id })).status).toBe(200);
  expect(db.all(sql`SELECT * FROM transactions`)).toEqual([]);
  expect((await reader("GET", "changes?limit=6")).body.changes).toMatchObject([
    { actor: "Asha", undoes: metro.id, undone: false }, { actor: "Asha", undoes: cafe.id }, { actor: "Ravi", undoes: grocer.id },
    { id: metro.id, undone: true }, { id: cafe.id, undone: true }, { id: grocer.id, undone: true },
  ]);
});

test("undo refuses an entry somebody changed again, names it, and works once the later change is undone", async () => {
  const { db, spend, asha, ravi } = await household();
  const id = await spend(asha, "Grocer");
  await asha("PATCH", "transactions/" + id, { amountCents: -200 });
  await ravi("PATCH", "transactions/" + id, { amountCents: -300 });
  const [later, earlier] = (await asha("GET", "changes?limit=2")).body.changes;
  const before = dump(db);
  const undo = (change: { id: number }) => asha("POST", "changes/undo", { id: change.id });
  expect(await undo(earlier)).toMatchObject({ status: 409, body: { code: "change_superseded", counts: { transactions: 1 }, blockers: [{ table: "transactions", id, payeeName: "Grocer", amountCents: -300 }],
    error: "Ravi changed 1 entry since then. Undo those changes first." } });
  expect(await ravi("POST", "changes/undo", { id: earlier.id })).toMatchObject({ body: { error: "You changed 1 entry since then. Undo those changes first." } });
  expect(dump(db)).toBe(before);
  expect((await asha("GET", "changes?limit=1")).body.changes).toMatchObject([{ id: later.id, undone: false }]);

  expect((await undo(later)).status).toBe(200);
  const { body: redo } = await undo(earlier);
  const amount = () => db.all<{ cents: number }>(sql`SELECT amount_cents AS cents FROM transactions`)[0]!.cents;
  expect(amount()).toBe(-100);
  // Undoing the undo brings the change back, and the list says so.
  expect((await undo(redo)).status).toBe(200);
  expect(amount()).toBe(-200);
  expect((await asha("GET", "changes")).body.changes.find((change: { id: number }) => change.id === earlier.id)).toMatchObject({ undone: false });
});

test("deleting and editing together return the change to undo, which puts back every row", async () => {
  const { db, spend, asha } = await household();
  const { body: { group } } = await asha("POST", "category-groups", { name: "Needs" });
  const { body: { category } } = await asha("POST", "categories", { name: "Food", groupId: group.id });
  const transactionIds = [await spend(asha, "Grocer"), await spend(asha, "Cafe")];
  const before = dump(db);
  const { body: edited } = await asha("POST", "transactions/bulk-update", { transactionIds, patch: { categoryId: category.id } });
  const { body: deleted } = await asha("DELETE", "transactions/" + transactionIds[0]);
  for (const { changeId } of [deleted, edited]) expect((await asha("POST", "changes/undo", { id: changeId })).status).toBe(200);
  expect(dump(db)).toBe(before);
});

test("an undo that several people stand in the way of blames nobody", async () => {
  const { spend, asha, ravi } = await household();
  const transactionIds = [await spend(asha, "Grocer"), await spend(asha, "Cafe")];
  const { body: { changeId } } = await asha("POST", "transactions/bulk-update", { transactionIds, patch: { cleared: false } });
  await asha("PATCH", "transactions/" + transactionIds[0], { cleared: true });
  await ravi("PATCH", "transactions/" + transactionIds[1], { cleared: true });
  expect((await asha("POST", "changes/undo", { id: changeId })).body.error).toBe("2 entries were changed since then. Undo those changes first.");
});

test("undoing a deleted category puts it back between its neighbours, and its history entry starts with it", async () => {
  const { db, spend, asha } = await household();
  const { body: { group } } = await asha("POST", "category-groups", { name: "Needs" });
  const ids: string[] = [];
  for (const name of ["Rent", "Food", "Fuel"]) ids.push((await asha("POST", "categories", { name, groupId: group.id })).body.category.id);
  const food = ids[1]!;
  for (let i = 0; i < 6; i++) await asha("PATCH", "transactions/" + await spend(asha, "Grocer"), { categoryId: food });
  await asha("POST", "budget/assign", { categoryId: food, month: "2026-12", assignedCents: 500 });
  await asha("PUT", "budget/targets/" + food, { month: "2026-12", target: { kind: "monthly", behavior: "refill", amountCents: 500, dueDay: null } });
  const names = async () => (await asha("GET", "budget/plan?month=2026-12")).body.groups[0].categories.map((row: { categoryName: string }) => row.categoryName);
  const before = dump(db);
  const { body: { changeId } } = await asha("DELETE", "categories/" + food);
  expect(await names()).toEqual(["Rent", "Fuel"]);
  const [change] = (await asha("GET", "changes?limit=1")).body.changes;
  expect(change).toMatchObject({ rowCounts: { transactions: 6, budgets: 1, category_targets: 1 }, rows: [{ table: "categories", name: "Food", after: null }, {}, {}, {}, {}] });
  expect((await asha("POST", "changes/undo", { id: changeId })).status).toBe(200);
  expect(await names()).toEqual(["Rent", "Food", "Fuel"]);
  expect(dump(db)).toBe(before);
});

test("an edited entry in the history has its payee and amount", async () => {
  const { spend, asha } = await household();
  await asha("PATCH", "transactions/" + await spend(asha, "Grocer"), { cleared: false });
  expect((await asha("GET", "changes?limit=1")).body.changes[0].rows).toEqual([
    { table: "transactions", key: { id: expect.any(String) }, name: "Grocer", amountCents: -100, before: { cleared: 1 }, after: { cleared: 0 } }]);
});
