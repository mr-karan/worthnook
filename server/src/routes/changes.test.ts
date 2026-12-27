import { sql } from "drizzle-orm";
import { expect, test } from "vitest";

import type { Db } from "../db/index.ts";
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
