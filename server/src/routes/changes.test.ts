import { sql } from "drizzle-orm";
import { expect, test } from "vitest";

import type { Db } from "../db/index.ts";
import { send, testApp } from "../test_support.ts";

const TABLES = ["settings", "accounts", "category_groups", "categories", "category_targets", "budgets", "transactions", "recurrences", "payee_categories", "bootstrap_receipts"];
const dump = (db: Db) => JSON.stringify(TABLES.map(table => db.all<object>(sql.raw(`SELECT * FROM ${table}`)).map(row => JSON.stringify(row)).sort()));

test("no ledger write leaves an old answer looking current", async () => {
  const { app, db } = testApp();
  const r = random(11);
  const make = async (tool: string, args: object) => send(app, "POST", "/api/v1/changes", { requestId: crypto.randomUUID(), steps: [{ tool, args }] });
  for (const kind of ["checking", "credit_card", "savings"]) await make("create_account", { body: { name: kind, kind, openingBalanceCents: 5000_00 } });
  const { body: { group } } = await send(app, "POST", "/api/v1/category-groups", { name: "Needs" });
  for (const name of ["Rent", "Food", "Fuel"]) await make("create_category", { body: { name, groupId: group.id } });
  const query: Record<string, string> = {
    budget_plan: "?month=2026-12", preview_auto_assign: "?month=2026-12", get_month: "?month=2026-12", period_report: "?startDate=2026-11-01&endDate=2026-12-31",
    search_transactions: "?totals=register&limit=200&startDate=2026-01-01&endDate=2027-12-31", list_changes: "?limit=100",
  };
  const table: Record<string, string> = { get_account: "accounts", review_account: "accounts", get_transaction: "transactions" };
  const reads = operations(app).filter(op => op.method === "GET" && !/^\/api\/v1\/(auth|tokens|health|events)\b/.test(op.path));
  const seen = new Map<string, { etag: string; body: unknown }>();
  /** Asks again with the last tag. A 304 is right only when a full answer still matches the last one. */
  const compare = async (after: string) => {
    for (const op of reads) {
      const id = table[op.name] && db.all<{ id: string }>(sql.raw(`SELECT id FROM ${table[op.name]} LIMIT 1`))[0]?.id;
      if (op.param && !id) continue;
      const url = op.path.replace(/:\w+/, id || "") + (query[op.name] ?? "");
      const last = seen.get(url);
      const read = (tag?: string) => send(app, "GET", url, undefined, tag ? { "if-none-match": tag } : {});
      const res = await read(last?.etag);
      if (last && res.status === 304) expect((await read()).body, `${op.name} after ${after}`).toEqual(last.body);
      else {
        const etag = res.headers.get("etag")!;
        expect([res.status, (await read(etag)).status], `${op.name} after ${after}`).toEqual([200, 304]);
        seen.set(url, { etag, body: res.body });
      }
    }
  };
  await compare("setup");
  for (const { name: tool, method, path } of operations(app)) {
    if (method === "GET" || /\/(ai|auth|tokens|changes)\b|\/budget\/(preview|compare)$/.test(path)) continue;
    // The generator also makes writes the server refuses.
    let made = { status: 0, body: {} as { id?: number | null } };
    for (let i = 0; i < 200 && !(made.status === 200 && made.body.id); i++) {
      if (tool.startsWith("delete_") || i % 5 === 4) await make("create_transaction", (await randomStep(app, db, ["create_transaction"], r)).args);
      if (tool === "delete_category_group" || tool.endsWith("bill")) await make(tool.endsWith("bill") ? "create_bill" : "create_category_group", (await randomStep(app, db, [tool.endsWith("bill") ? "create_bill" : "create_category_group"], r)).args);
      if (tool === "clear_target") await make("set_target", (await randomStep(app, db, ["set_target"], r)).args);
      made = await make(tool, (await randomStep(app, db, [tool], r)).args);
    }
    expect(made.body.id, tool + " never saved").toBeTruthy();
    await compare(tool);
    if (tool.startsWith("delete_")) {
      await send(app, "POST", "/api/v1/changes/undo", { id: made.body.id });
      await compare("undoing " + tool);
    }
  }
  await send(app, "POST", "/api/v1/changes/preview", { steps: [await randomStep(app, db, ["create_account"], r)] });
  await compare("a preview, which rolls back");
}, 60_000);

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
