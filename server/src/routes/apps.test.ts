import { expect, test } from "vitest";

import { createSession, hashToken } from "../auth/sessions.ts";
import { apps, changes, payeeCategories, users } from "../db/schema.ts";
import { onLedgerChange } from "../repos/command.ts";
import { send, testApp } from "../test_support.ts";

const path = "/api/v1/tokens/apps";
const bearer = (token: string) => ({ authorization: "Bearer " + token });

function household(requireAuth = true) {
  const { app, db } = testApp({ requireAuth });
  const person = (username: string, role: "owner" | "member") => {
    const { id } = db.insert(users).values({ id: crypto.randomUUID(), name: username, username, role }).returning().get();
    return bearer(createSession(db, id).token);
  };
  return { app, db, owner: person("asha", "owner"), member: person("ravi", "member") };
}

test("an owner adds an app, sees its token once, changes what it may do, and removes it", async () => {
  const { app, db, owner } = household();
  const access = { transactions: "change", bills: "read" };
  const added = await send(app, "POST", path, { name: "Bill calendar", access }, owner);
  expect(added).toMatchObject({ status: 201, body: { app: { name: "Bill calendar", access, paused: false, expiresAt: null, lastUsedAt: null } } });
  expect(added.headers.get("cache-control")).toBe("no-store");
  const { token, app: { id, prefix } } = added.body;
  expect(token).toMatch(/^wnk_app_[\w-]{43}$/);
  expect(prefix).toBe(token.slice(0, 14));
  expect(db.select().from(apps).get()!.tokenHash).toBe(hashToken(token));
  const list = (await send(app, "GET", path, undefined, owner)).body;
  expect(list.apps).toMatchObject([{ id, access }]);
  for (const secret of [token, "tokenHash"]) expect(JSON.stringify(list)).not.toContain(secret);
  const item = `${path}/${id}`;
  expect((await send(app, "PATCH", item, { name: "Calendar", access: { bills: "read" }, paused: true }, owner)).body.app)
    .toMatchObject({ name: "Calendar", access: { bills: "read" }, paused: true });
  expect((await send(app, "DELETE", item, undefined, owner)).body).toEqual({ id, deleted: true });
  expect((await send(app, "DELETE", item, undefined, owner)).status).toBe(404);
  expect((await send(app, "PATCH", item, { paused: false }, owner)).status).toBe(404);
});

test.each([
  [{}], [{ bills: "write" }], [{ everything: "read" }], [{ bills: "read", passwords: "read" }], [{ payees: "change" }], [{ reports: "change" }], ["full"], [["bills"]],
])("access %j is refused", async access => {
  const { app, db, owner } = household();
  expect((await send(app, "POST", path, { name: "App", access }, owner)).status).toBe(400);
  expect(db.select().from(apps).all()).toEqual([]);
});

test("only an owner's own session manages apps, even on an open server", async () => {
  for (const requireAuth of [true, false]) {
    const { app, owner, member } = household(requireAuth);
    const input = { name: "App", access: { bills: "read" } };
    const { token } = (await send(app, "POST", path, input, owner)).body;
    const full = (await send(app, "POST", "/api/v1/tokens", { name: "Agent", scope: "full" }, owner)).body.token;
    for (const [who, status] of [[{}, 401], [member, 403], [bearer(token), 403], [bearer(full), 403]] as const) {
      expect((await send(app, "GET", path, undefined, who)).status).toBe(status);
      expect((await send(app, "POST", path, input, who)).status).toBe(status);
    }
  }
});


/** An app and an owner writing to one ledger, by turns. */
async function shared() {
  const { app, db, owner, member } = household();
  const as = (who: Record<string, string>) => async (method: string, url: string, body?: unknown) => {
    const reply = await send(app, method, "/api/v1/" + url, body, who);
    expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
    return reply.body;
  };
  const access = { transactions: "change", accounts: "change", plan: "change", bills: "change" } as const;
  const { app: { id }, token } = (await send(app, "POST", path, { name: "Helper", access }, owner)).body;
  const person = as(owner);
  const { account } = await person("POST", "accounts", { name: "Bank" });
  const { group } = await person("POST", "category-groups", { name: "Needs" });
  const buy = (payeeName: string, more = {}) => ({ accountId: account.id, payeeName, amountCents: -100_00, date: "2026-07-01", ...more });
  const payees = async () => (await person("GET", "transactions/search")).transactions.map((row: any) => row.payeeName).sort();
  const did = async (query = "") => (await person("GET", `tokens/apps/${id}/changes${query}`)).changes;
  return { app, db, id, owner: person, helper: as(bearer(token)), member, group, buy, payees, did, undo: () => person("POST", `tokens/apps/${id}/undo`) };
}

test("undoing an app keeps what others did, and lists what it could not undo", async () => {
  const { id, owner, helper, group, buy, payees, did, undo } = await shared();
  await owner("POST", "transactions", buy("Mine"));
  await helper("POST", "transactions", buy("Untouched"));
  const { transaction: edited } = await helper("POST", "transactions", buy("Edited"));
  const { category } = await helper("POST", "categories", { name: "Pets", groupId: group.id });
  const { category: unused } = await helper("POST", "categories", { name: "Unused", groupId: group.id });
  await owner("PATCH", "transactions/" + edited.id, { notes: "Checked" });
  await owner("PATCH", "transactions/" + edited.id, { amountCents: -90_00 });
  await owner("POST", "transactions", buy("Vet", { categoryId: category.id }));
  const { undone, kept } = await undo();
  expect(undone).toBe(2);
  expect(kept).toMatchObject([
    { operation: "create_category", code: "projection_invalid", reason: "Something added later depends on it.", rows: [{ name: "Pets" }] },
    { operation: "create_transaction", code: "change_superseded", rows: [{ name: "Edited" }] },
  ]);
  expect(await payees()).toEqual(["Edited", "Mine", "Vet"]);
  expect((await owner("GET", "categories")).categories.map((row: any) => row.id)).toEqual([category.id]);
  const list = await did();
  expect(list.map((change: any) => [change.operation, change.undone])).toEqual([
    ["create_category", true], ["create_category", false], ["create_transaction", false], ["create_transaction", true],
  ]);
  expect(list[0]).toMatchObject({ actor: "Helper", accessId: id, rowCounts: { categories: 1 }, rows: [{ table: "categories", name: "Unused", before: null }] });
  expect(list[0].rows[0].after).toMatchObject({ groupId: unused.groupId });
  expect(await did(`?limit=1&before=${list[0].id}`)).toEqual([list[1]]);
});

test("a change with several rows is undone whole or not at all", async () => {
  const { owner, helper, buy, undo, db } = await shared();
  const ids = [];
  for (const name of ["One", "Two", "Three"]) ids.push((await owner("POST", "transactions", buy(name))).transaction.id);
  await helper("POST", "transactions/bulk-update", { transactionIds: ids, patch: { cleared: false } });
  await helper("POST", "transactions/bulk-update", { transactionIds: ids, patch: { cleared: true } });
  // Each of its rows in turn is the one that moved on.
  for (const id of ids) {
    await owner("PATCH", "transactions/" + id, { cleared: false });
    const before = db.select().from(changes).all().length;
    expect((await undo()).undone).toBe(0);
    expect((await owner("GET", "transactions/search")).transactions.filter((row: any) => row.cleared).length).toBe(2);
    expect(db.select().from(changes).all().length).toBe(before);
    await owner("PATCH", "transactions/" + id, { cleared: true });
  }
  expect(await undo()).toEqual({ undone: 2, kept: [] });
});

test("undoing an app brings back nothing that no longer fits: a missing category, or amounts in another currency", async () => {
  const { owner, helper, group, buy, payees, undo } = await shared();
  const { category } = await owner("POST", "categories", { name: "Pets", groupId: group.id });
  const { category: other } = await owner("POST", "categories", { name: "Trips", groupId: group.id });
  const { transaction } = await owner("POST", "transactions", buy("Vet", { categoryId: category.id }));
  await helper("DELETE", "transactions/" + transaction.id);
  await owner("DELETE", "categories/" + category.id);
  expect((await undo()).kept).toMatchObject([{ operation: "delete_transaction", code: "projection_invalid" }]);
  expect(await payees()).toEqual([]);
  const target = { kind: "monthly", behavior: "set_aside", amountCents: 500_00, dueDay: null };
  await owner("PUT", "budget/targets/" + other.id, { month: "2026-07", target });
  await helper("DELETE", `budget/targets/${other.id}?month=2026-07`);
  await owner("DELETE", "accounts/" + transaction.accountId);
  await owner("PATCH", "settings", { currencyCode: "JPY" });
  expect((await undo()).kept).toMatchObject([{ operation: "clear_target", code: "currency_locked" }, { operation: "delete_transaction" }]);
});

test("undoing a purchase never brings back a remembered category that is gone, and leaves the purchase whole", async () => {
  const { db, owner, helper, group, buy, payees, undo } = await shared();
  const add = async (name: string) => (await owner("POST", "categories", { name, groupId: group.id })).category.id as string;
  const first = await add("Food"), second = await add("Treats");
  const remembered = () => db.select().from(payeeCategories).all().map(row => row.categoryId);
  await owner("POST", "transactions", buy("Baker", { categoryId: first }));
  expect(remembered()).toEqual([first]);
  await helper("POST", "transactions", buy("Baker", { categoryId: second }));
  await owner("DELETE", "categories/" + first);
  expect(await undo()).toMatchObject({ undone: 0, kept: [{ operation: "create_transaction", code: "projection_invalid" }] });
  expect(await payees()).toEqual(["Baker", "Baker"]);
  expect(remembered()).toEqual([second]);
});

test("undoing an app again only reaches what is not undone, and one change of it can be redone", async () => {
  const { owner, helper, buy, payees, did, undo } = await shared();
  const { transaction } = await helper("POST", "transactions", buy("First"));
  await helper("PATCH", "transactions/" + transaction.id, { payeeName: "Second" });
  await helper("PATCH", "transactions/" + transaction.id, { payeeName: "Third" });
  // The owner undoes one by hand.
  await owner("POST", "changes/undo", { id: (await did())[0].id });
  const left = async () => (await owner("GET", "tokens/apps")).apps[0].changesLeft;
  expect(await left()).toBe(2);
  expect(await undo()).toEqual({ undone: 2, kept: [] });
  expect(await undo()).toEqual({ undone: 0, kept: [] });
  expect(await left()).toBe(0);
  const [last] = (await owner("GET", "changes?limit=1")).changes;
  const { id } = await owner("POST", "changes/undo", { id: last.id });
  expect(await payees()).toEqual(["First"]);
  expect((await did()).map((change: any) => change.undone)).toEqual([true, true, false]);
  await owner("POST", "changes/undo", { id });
  expect(await payees()).toEqual([]);
  await helper("POST", "transactions", buy("Later"));
  expect(await undo()).toEqual({ undone: 1, kept: [] });
});

test("undoing an app tells open pages once, after everything is saved, and not when nothing was undone", async () => {
  const { db, helper, buy, undo } = await shared();
  for (const name of ["One", "Two", "Three"]) await helper("POST", "transactions", buy(name));
  const heard: unknown[] = [];
  onLedgerChange(db, operation => heard.push([operation, db.$client.inTransaction]));
  await undo();
  await undo();
  expect(heard).toEqual([["undo_app", false]]);
});

test("only an owner sees or undoes what an app did, and only by the ID of an app", async () => {
  const { app, id, db, owner, helper, member, buy, payees } = await shared();
  await helper("POST", "transactions", buy("Kept"));
  for (const [method, action] of [["GET", "changes"], ["POST", "undo"]] as const) {
    expect((await send(app, method, `${path}/${id}/${action}`, undefined, member)).status).toBe(403);
    expect((await send(app, method, `${path}/nope/${action}`, undefined, bearer("x"))).status).toBe(401);
    await expect(owner(method, `tokens/apps/nope/${action}`)).rejects.toThrow("app_not_found");
  }
  expect(await payees()).toEqual(["Kept"]);
  // Another app with the same name is another app.
  const other = (await owner("POST", "tokens/apps", { name: "Helper", access: { bills: "read" } })).app;
  expect(await owner("POST", `tokens/apps/${other.id}/undo`)).toEqual({ undone: 0, kept: [] });
  expect(db.select().from(apps).all().length).toBe(2);
});
