import { expect, test } from "vitest";

import { askTools } from "../ai/ask.ts";
import * as schema from "../db/schema.ts";
import { TAG_MAX_CHARS, TAGS_MAX } from "../limits.ts";
import { send, testApp } from "../test_support.ts";

function ledger() {
  const { app, db } = testApp();
  db.insert(schema.accounts).values([{ id: "bank", name: "Bank" }, { id: "card", name: "Card", kind: "credit_card" }]).run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Costs" }).run();
  db.insert(schema.categories).values([{ id: "travel", name: "Travel", groupId: "g" }, { id: "food", name: "Food", groupId: "g" }]).run();
  const call = (method: string, path: string, body?: unknown) => send(app, method, "/api/v1/" + path, body);
  /** Saves a purchase and returns its ID. */
  const buy = async (rupees: number, tags?: string[], more: object = {}) => {
    const { status, body } = await call("POST", "transactions", { accountId: "bank", categoryId: "travel", payeeName: "Shop", amountCents: -rupees * 100, date: "2026-12-10", ...(tags && { tags }), ...more });
    expect(status, JSON.stringify(body)).toBe(201);
    return body.transaction.id as string;
  };
  const tagsOf = async (id: string) => (await call("GET", "transactions/" + id)).body.transaction.tags;
  const tags = async () => (await call("GET", "tags")).body.tags;
  const total = async (query: string) => (await call("GET", "transactions/search?totals=spending&" + query)).body.totals.spendingCents;
  const undoLast = async () => {
    const { body: { changes: [last] } } = await call("GET", "changes?limit=1");
    return call("POST", "changes/undo", { id: last.id });
  };
  return { db, call, buy, tagsOf, tags, total, undoLast };
}

test("a tag has one spelling, whatever the case, spacing or accents it is typed with", async () => {
  const { buy, call, tagsOf, tags } = ledger();
  const first = await buy(100, ["  Goa   2026 ", "Café"]);
  const second = await buy(200, ["GOA 2026", "goa 2026", "CAFÉ"]);
  expect(await tagsOf(first)).toEqual(["Café", "Goa 2026"]);
  expect(await tagsOf(second)).toEqual(["Café", "Goa 2026"]);
  await call("POST", "transactions/bulk-update", { transactionIds: [second], patch: { removeTags: ["café"], addTags: ["goa 2026", "beach"] } });
  expect(await tagsOf(second)).toEqual(["beach", "Goa 2026"]);
  expect(await tags()).toEqual([{ name: "beach", count: 1 }, { name: "Café", count: 1 }, { name: "Goa 2026", count: 2 }]);
  // The only transaction with a tag may respell it.
  await call("PATCH", "transactions/" + first, { tags: ["CAFÉ", "goa 2026"] });
  expect(await tagsOf(first)).toEqual(["CAFÉ", "Goa 2026"]);
  await call("PATCH", "transactions/" + first, { notes: "kept" });
  expect(await tagsOf(first)).toEqual(["CAFÉ", "Goa 2026"]);
  for (const bad of [[" "], ["x".repeat(TAG_MAX_CHARS + 1)], Array.from({ length: TAGS_MAX + 1 }, (_, i) => "t" + i), "Goa"]) {
    expect((await call("PATCH", "transactions/" + first, { tags: bad })).status, JSON.stringify(bad)).toBe(400);
  }
  await call("PATCH", "transactions/" + first, { tags: Array.from({ length: TAGS_MAX }, (_, i) => "t" + i) });
  expect(await call("POST", "transactions/bulk-update", { transactionIds: [second, first], patch: { addTags: ["more"] } })).toMatchObject({ status: 400, body: { code: "too_many_tags" } });
  expect(await tagsOf(second)).toEqual(["beach", "Goa 2026"]);
});

test("search matches any of its tags, leaves out excluded ones and totals what it lists", async () => {
  const { buy, total, call } = ledger();
  await buy(100, ["Goa"]); await buy(20, ["Goa", "Work"], { categoryId: "food" }); await buy(3, ["Kerala"]); await buy(4_000);
  expect(await total("tag=goa")).toBe(120_00);
  expect(await total("tag=Goa&tag=Kerala")).toBe(123_00);
  expect(await total("tag=Goa&excludeTag=work")).toBe(100_00);
  expect(await total("tag=Goa&categoryId=food")).toBe(20_00);
  expect(await total("excludeTag=goa")).toBe(4_003_00);
  expect(await total("tag=nope")).toBe(0);
  expect((await call("GET", "transactions/search?tag=goa")).body.transactions).toHaveLength(2);
});

test("tagging everything a search matches covers every page, needs the right count and is one change to undo", async () => {
  const { db, buy, call, tagsOf, tags } = ledger();
  const food = await buy(5, ["Work"], { categoryId: "food" });
  const at = { accountId: "bank", categoryId: "travel", amountCents: -100, date: "2026-12-11", createdAt: 1, updatedAt: 1 };
  db.insert(schema.transactions).values(Array.from({ length: 450 }, (_, i) => ({ ...at, id: "t" + i, tags: i < 10 ? ["Goa"] : [] }))).run();
  const search = "transactions/search?categoryId=travel&startDate=2026-12-01&endDate=2026-12-31";
  const filters = { categoryId: ["travel"], startDate: "2026-12-01", endDate: "2026-12-31" };
  const tagAll = (body: object) => call("POST", "transactions/tag-matching", { filters, count: 450, ...body });
  expect((await call("GET", search + "&totals=register&limit=1")).body.totals.entryCount).toBe(450);

  // One more transaction arrived after the person read the count.
  expect(await tagAll({ count: 449, addTags: ["goa"] })).toMatchObject({ status: 409, body: { code: "count_changed", count: 450 } });
  expect(await tags()).toEqual([{ name: "Goa", count: 10 }, { name: "Work", count: 1 }]);

  const { body } = await tagAll({ addTags: ["goa", "Trip"] });
  expect(body).toEqual({ count: 450, changedCount: 450, changeId: expect.any(Number) });
  expect(await tags()).toEqual([{ name: "Goa", count: 450 }, { name: "Trip", count: 450 }, { name: "Work", count: 1 }]);
  expect(await tagsOf(food)).toEqual(["Work"]);
  expect((await tagAll({ addTags: ["trip"] })).body).toEqual({ count: 450, changedCount: 0, changeId: null });

  expect((await call("POST", "changes/undo", { id: body.changeId })).status).toBe(200);
  expect(await tags()).toEqual([{ name: "Goa", count: 10 }, { name: "Work", count: 1 }]);

  // The filter may be the tag that goes.
  expect((await call("POST", "transactions/tag-matching", { filters: { tag: "goa" }, count: 10, removeTags: ["GOA"] })).body.changedCount).toBe(10);
  expect(await tags()).toEqual([{ name: "Work", count: 1 }]);
});

test("tagging everything saves nothing if one transaction cannot take the tag or the request is wrong", async () => {
  const { buy, call, tags, tagsOf } = ledger();
  const plain = await buy(100);
  await buy(200, Array.from({ length: TAGS_MAX }, (_, i) => "t" + i));
  const before = await tags();
  const tagAll = (body: object) => call("POST", "transactions/tag-matching", { filters: {}, count: 2, addTags: ["more"], ...body });
  expect(await tagAll({})).toMatchObject({ status: 400, body: { code: "too_many_tags" } });
  for (const bad of [{ addTags: [] }, { addTags: undefined }, { filters: undefined }, { count: undefined }, { count: 0 }, { filters: { colour: "red" } }, { filters: { limit: "1" } },
    { filters: { startDate: "2026-12-31", endDate: "2026-12-01" } }, { filters: { filterType: "nope" } }]) {
    expect((await tagAll(bad)).status, JSON.stringify(bad)).toBe(400);
  }
  expect(await tagsOf(plain)).toEqual([]);
  expect(await tags()).toEqual(before);
});

test("renaming a tag follows into transactions and reports, deleting it withholds a report's total, and undo takes back either", async () => {
  const { buy, call, tags, tagsOf, undoLast } = ledger();
  const flight = await buy(100, ["Goa"]);
  await buy(20, ["goa", "Work"]);
  const { body: { report: { id } } } = await call("POST", "reports/saved", { name: "Trip", filters: { tag: ["GOA"], excludeTag: ["Work"] } });
  const read = async () => (await call("GET", "reports/saved/" + id)).body;
  expect(await read()).toMatchObject({ gone: [], totals: { spendingCents: 100_00 } });

  expect((await call("PATCH", "tags", { tag: "goa", name: "GOA 2026" })).body).toEqual({ tag: "GOA 2026", changedCount: 2, changeId: expect.any(Number) });
  // Nothing changed, so there is no change to undo.
  expect((await call("PATCH", "tags", { tag: "goa 2026", name: "GOA 2026" })).body).toEqual({ tag: "GOA 2026", changedCount: 0, changeId: null });
  expect(await read()).toMatchObject({ report: { filters: { tag: ["GOA 2026"] } }, totals: { spendingCents: 100_00 } });
  await undoLast();
  expect(await tagsOf(flight)).toEqual(["Goa"]);
  expect((await read()).totals.spendingCents).toBe(100_00);

  // Another tag's name merges the two, in the spelling already there.
  const { body: merged } = await call("PATCH", "tags", { tag: "Work", name: "goa" });
  expect(merged).toMatchObject({ tag: "Goa", changedCount: 1 });
  expect(await tags()).toEqual([{ name: "Goa", count: 2 }]);
  expect((await call("POST", "changes/undo", { id: merged.changeId })).body.undoes).toBe(merged.changeId);
  expect(await tags()).toEqual([{ name: "Goa", count: 2 }, { name: "Work", count: 1 }]);

  expect((await call("DELETE", "tags?tag=goa")).body).toEqual({ deleted: true, tag: "Goa", changedCount: 2, changeId: expect.any(Number) });
  expect(await read()).toMatchObject({ totals: null, gone: [{ filter: "tag", name: "GOA" }] });
  expect((await call("GET", "transactions/" + flight)).status).toBe(200);
  await undoLast();
  expect((await read()).totals.spendingCents).toBe(100_00);
  expect(await call("DELETE", "tags?tag=nope")).toMatchObject({ status: 404, body: { code: "tag_not_found" } });
  expect(await call("POST", "reports/saved", { name: "Bad", filters: { tag: ["nope"] } })).toMatchObject({ status: 400, body: { code: "report_filter_gone" } });
});

test("undoing a delete brings the tags back, in the ledger's spelling of today", async () => {
  const { buy, call, tagsOf, tags, undoLast } = ledger();
  const old = await buy(100, ["goa"]);
  await call("DELETE", "transactions/" + old);
  expect(await tags()).toEqual([]);
  await undoLast();
  expect(await tagsOf(old)).toEqual(["goa"]);
  await call("DELETE", "transactions/" + old);
  const { body: { changes: [deleted] } } = await call("GET", "changes?limit=1");
  await buy(200, ["Goa"]);
  await call("POST", "changes/undo", { id: deleted.id });
  expect(await tagsOf(old)).toEqual(["Goa"]);
  expect(await tags()).toEqual([{ name: "Goa", count: 2 }]);
});

test("a transfer keeps the tags of the leg they were put on", async () => {
  const { buy, call, tagsOf } = ledger();
  const sent = await buy(100, ["Goa"], { categoryId: null, transferAccountId: "card" });
  expect(await tagsOf(sent)).toEqual(["Goa"]);
  const bought = await buy(300, ["Goa"]);
  await call("POST", `transactions/${bought}/convert-to-transfer`, { counterpartAccountId: "card" });
  expect(await tagsOf(bought)).toEqual(["Goa"]);
});

test("the built-in assistant's tools never carry a tag or a report's name to the model", async () => {
  const { db, buy, call } = ledger();
  await buy(100, ["Secret trip"]);
  await call("POST", "reports/saved", { name: "Hidden plan", filters: {} });
  const tools = askTools(db, "2026-12-15", "2026-12") as Record<string, { execute?: (input: object, options: never) => unknown }>;
  const inputs: Record<string, object> = { search_transactions: { startDate: "2026-01-01", endDate: "2026-12-31" } };
  const answers = await Promise.all(Object.entries(tools).map(([name, tool]) => tool.execute!(inputs[name] ?? {}, undefined as never)));
  expect(JSON.stringify(answers)).toContain("Shop");
  expect(JSON.stringify(answers)).not.toMatch(/Secret trip|Hidden plan/);
});
