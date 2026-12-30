import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createSession, hashToken } from "../auth/sessions.ts";
import { issueToken } from "../auth/tokens.ts";
import { canonicalCreditCardPaymentsGroupId } from "../canonical_ids.ts";
import * as schema from "../db/schema.ts";
import { send, testApp } from "../test_support.ts";

const TODAY = "2026-12-27", tokensPath = "/api/v1/tokens/expenses";
const bearer = (token: string) => ({ authorization: "Bearer " + token });
const minutes = (n: number) => vi.advanceTimersByTime(n * 60_000);

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(TODAY + "T10:00:00Z")); });
afterEach(() => { vi.useRealTimers(); });

async function household(requireAuth = true) {
  const { app, db } = testApp({ requireAuth });
  const member = (name: string, role: "owner" | "member") => db.insert(schema.users).values({ id: name, name, username: name, role }).returning().get().id;
  const owner = bearer(createSession(db, member("asha", "owner")).token), partner = bearer(createSession(db, member("ravi", "member")).token);
  db.insert(schema.accounts).values([{ id: "bank", name: "Bank" }, { id: "card", name: "Card", kind: "credit_card" }, { id: "secret", name: "Hidden savings" }, { id: "old", name: "Old", archived: true }]).run();
  db.insert(schema.categoryGroups).values([{ id: "g", name: "Needs" }, { id: "fun", name: "Fun" }, { id: "pay", name: "Pay", isIncome: true }, { id: "sip", name: "Funds", isInvesting: true }, { id: canonicalCreditCardPaymentsGroupId(), name: "Credit card payments" }]).run();
  db.insert(schema.categories).values([{ id: "food", name: "Food", groupId: "g" }, { id: "gifts", name: "Gifts", groupId: "g" }, { id: "gifts2", name: "Gifts", groupId: "fun" }, { id: "gone", name: "Unused", groupId: "g", hidden: true },
    { id: "salary", name: "Salary", groupId: "pay" }, { id: "index", name: "Index fund", groupId: "sip" }, { id: "envelope", name: "Card envelope", groupId: canonicalCreditCardPaymentsGroupId() }]).run();
  const asOwner = (method: string, path: string, body?: unknown) => send(app, method, path, body, owner);
  /** Issues an access and returns its ID and what it can call. */
  const issue = async (input: object = {}) => {
    const { status, body } = await asOwner("POST", tokensPath, { name: "Muse (Asha)", userId: "asha", accountIds: ["bank", "card"], maxAmountCents: 20_000_00, ...input });
    expect(status, JSON.stringify(body)).toBe(201);
    const auth = bearer(body.token);
    const call = (method: string, path: string, more?: unknown) => send(app, method, "/api/v1/expenses" + path, more, auth);
    return { id: body.id as string, body, auth, add: (more: object = {}) => call("POST", "", { amountCents: 450_00, payee: "Swiggy", ...more }), undo: (id: string) => call("DELETE", "/" + id), choices: () => call("GET", "/choices") };
  };
  const rows = () => db.select().from(schema.transactions).all();
  return { app, db, asOwner, owner, partner, issue, rows };
}

test.each([true, false])("the token reaches its three operations and nothing else, with sign-in %s", async requireAuth => {
  const { app, asOwner, issue, rows } = await household(requireAuth);
  const access = await issue();
  expect(access.body.token).toMatch(/^wnk_add_[\w-]{43}$/);
  const allowed = new Set(["GET /api/v1/expenses/choices", "POST /api/v1/expenses", "DELETE /api/v1/expenses/:id", "POST /api/v1/mcp/add", "GET /api/v1/mcp/add", "DELETE /api/v1/mcp/add"]);
  const routes = app.routes.filter(route => route.path.startsWith("/api/") && route.method !== "ALL");
  expect(routes.length).toBeGreaterThan(80);
  const seen = new Set<string>();
  for (const { method, path } of routes) {
    const name = `${method} ${path}`.replace(/\/$/, "");
    if (allowed.has(name)) { seen.add(name); continue; }
    const sample = path.replace(/:\w+(\{.*?\})?/g, "sample").replace(/\*/g, "sample");
    const response = await app.request(sample, { method, headers: { ...access.auth, "content-type": "application/json" }, ...(method === "GET" ? {} : { body: "{}" }) });
    expect(response.status, name).toBe(403);
  }
  expect([...seen].sort()).toEqual([...allowed].sort());
  for (const [method, path] of [["HEAD", "/api/v1/accounts"], ["PUT", "/api/v1/expenses"], ["POST", "/api/v1/expenses/choices"], ["GET", "/api/v1/expenses/choices/"], ["GET", "/api/v1/expenses"], ["GET", "/api/v1/nothing"], ["POST", "/api/v1/mcp/add/"]] as const) {
    expect((await app.request(path, { method, headers: access.auth })).status, method + " " + path).toBe(403);
  }
  // As a cookie it is no credential at all.
  expect((await send(app, "GET", "/api/v1/expenses/choices", undefined, { cookie: "worthnook_session=" + access.body.token })).status).toBe(401);

  await asOwner("PATCH", tokensPath + "/" + access.id, { paused: true });
  expect(await access.add()).toMatchObject({ status: 403, body: { code: "token_paused" } });
  await asOwner("PATCH", tokensPath + "/" + access.id, { paused: false });
  expect((await access.choices()).status).toBe(200);
  await asOwner("DELETE", tokensPath + "/" + access.id);
  expect((await access.choices()).status).toBe(401);
  expect(rows()).toEqual([]);
});

test("the token stops with its expiry and with its person", async () => {
  const { db, asOwner, issue } = await household();
  const short = await issue({ expiresAt: Date.now() + 60_000 }), ravi = await issue({ userId: "ravi" });
  expect((await short.choices()).status).toBe(200);
  minutes(1);
  expect((await short.choices()).status).toBe(401);
  db.update(schema.users).set({ disabled: true }).where(eq(schema.users.id, "ravi")).run();
  expect((await ravi.choices()).status).toBe(401);
  db.update(schema.users).set({ disabled: false }).where(eq(schema.users.id, "ravi")).run();
  expect((await ravi.choices()).status).toBe(200);
  await asOwner("DELETE", "/api/v1/auth/members/ravi");
  expect((await ravi.choices()).status).toBe(401);
});

test("only an owner manages these tokens, no other access can use the operations and the secret is stored as a hash", async () => {
  const { app, db, owner, partner, asOwner, issue } = await household();
  const { id, body } = await issue();
  const full = bearer(issueToken(db, { name: "Full", scope: "full" }).token), read = bearer(issueToken(db, { name: "Read", scope: "read-only" }).token);
  for (const auth of [partner, full, read]) for (const [method, path] of [["GET", ""], ["POST", ""], ["PATCH", "/" + id], ["DELETE", "/" + id], ["POST", `/${id}/undo`]] as const) {
    expect((await send(app, method, tokensPath + path, method === "GET" ? undefined : {}, auth)).status, method + path).toBe(403);
  }
  for (const auth of [owner, full, read]) {
    expect((await send(app, "GET", "/api/v1/expenses/choices", undefined, auth)).status).toBe(403);
    expect((await send(app, "POST", "/api/v1/expenses", { amountCents: 1, payee: "x" }, auth)).status).toBe(403);
    expect((await send(app, "POST", "/api/v1/mcp/add", {}, auth)).status).toBe(403);
  }
  expect((await send(app, "POST", "/api/v1/mcp/add", {})).status).toBe(401);
  // A list of changes cannot carry an expense past its limits.
  expect(await asOwner("POST", "/api/v1/changes/preview", { steps: [{ tool: "add_expense", args: {} }] })).toMatchObject({ status: 400, body: { code: "unknown_step" } });
  const stored = db.select().from(schema.expenseTokens).get()!;
  expect(stored.tokenHash).toBe(hashToken(body.token));
  const list = (await asOwner("GET", tokensPath)).body;
  expect(list.tokens).toMatchObject([{ id, name: "Muse (Asha)", person: "asha", accountIds: ["bank", "card"], addedToday: 0 }]);
  expect(JSON.stringify([stored, list])).not.toContain(body.token);
  expect(JSON.stringify(list)).not.toContain(stored.tokenHash);
  for (const bad of [{ accountIds: [] }, { accountIds: ["bank", "bank"] }, { accountIds: ["old"] }, { accountIds: ["nope"] }, { maxAmountCents: 0 }, { maxAmountCents: undefined }, { userId: "nobody" }, { expiresAt: Date.now() - 1 }, { scope: "full" }]) {
    expect((await asOwner("POST", tokensPath, { name: "Bad", userId: "asha", accountIds: ["bank"], maxAmountCents: 1, ...bad })).status, JSON.stringify(bad)).toBe(400);
  }
});

test("the choices name its accounts, the spending categories and the tags, and no money", async () => {
  const { db, issue } = await household();
  db.insert(schema.transactions).values({ id: "t", accountId: "secret", categoryId: "food", payeeName: "Private clinic", amountCents: -987_65, date: "2026-12-01", tags: ["Goa"] }).run();
  const access = await issue({ accountIds: ["card", "bank"] });
  const { body } = await access.choices();
  expect(body).toEqual({
    today: TODAY, currencyCode: "INR", minorDigits: 2, accounts: [{ id: "card", name: "Card" }, { id: "bank", name: "Bank" }], tags: ["Goa"],
    categories: expect.arrayContaining([{ id: "food", name: "Food", group: "Needs" }, { id: "gifts2", name: "Gifts", group: "Fun" }]),
  });
  expect(body.categories).toHaveLength(3);
  expect(JSON.stringify(body)).not.toMatch(/clinic|98765|Hidden/);
});

test("an expense is filed by name, with the usual account, category and day filled in, and teaches the ledger nothing", async () => {
  const { db, asOwner, issue, rows } = await household();
  await asOwner("POST", "/api/v1/transactions", { accountId: "bank", categoryId: "food", payeeName: "Swiggy", amountCents: -1_00, date: "2026-11-01", tags: ["Goa"] });
  const access = await issue();
  const { status, body } = await access.add();
  expect(status).toBe(200);
  expect(body).toEqual({ repeated: false, summary: "₹450 at Swiggy on 2026-12-27, from Bank, Food.",
    expense: { id: expect.any(String), amountCents: 450_00, date: TODAY, payee: "Swiggy", note: null, tags: [], account: "Bank", category: "Food" } });
  const other = await access.add({ amountCents: 90_50, payee: "Corner shop", account: " CARD ", category: "food", date: "2026-12-20", note: "milk", tags: ["goa"] });
  expect(other.body.summary).toBe("₹90.50 at Corner shop on 2026-12-20, from Card, Food.");
  expect(rows().find(row => row.id === other.body.expense.id)).toMatchObject({ accountId: "card", categoryId: "food", amountCents: -90_50, notes: "milk", tags: ["Goa"], cleared: true, origin: "manual", transferGroupId: null });
  expect((await access.add({ amountCents: 5_00, payee: "New place" })).body.expense.category).toBeNull();
  expect(db.select().from(schema.payeeCategories).all().map(row => row.normalizedPayee)).toEqual(["swiggy"]);
  // The details say who added it, by the name it had then.
  await asOwner("PATCH", tokensPath + "/" + access.id, { name: "Renamed" });
  expect((await asOwner("GET", "/api/v1/transactions/" + body.expense.id)).body.addedBy).toBe("Muse (Asha)");
  expect((await asOwner("GET", "/api/v1/transactions/" + rows()[0]!.id)).body.addedBy).toBeNull();
  expect((await asOwner("GET", "/api/v1/changes?limit=3")).body.changes[0]).toMatchObject({ actor: "Muse (Asha)", operation: "add_expense", accessId: access.id });
  expect((await asOwner("GET", tokensPath)).body.tokens[0]).toMatchObject({ addedToday: 3, lastUsedAt: expect.any(Number) });
});

test("an uncategorised purchase that looks like a card payment stays a purchase", async () => {
  const { db, asOwner, issue, rows } = await household();
  db.insert(schema.transactions).values({ id: "credit", accountId: "card", payeeName: "Payment received", amountCents: 7_000_00, date: TODAY }).run();
  const like = { payee: "CREDIT CARD PAYMENT Card", amountCents: 7_000_00 };
  const access = await issue();
  expect((await access.add(like)).status).toBe(200);
  expect(rows().every(row => row.transferGroupId === null)).toBe(true);
  // The same purchase logged with full access is the one that turns into a transfer.
  await asOwner("POST", "/api/v1/transactions", { accountId: "bank", payeeName: like.payee, amountCents: -7_000_00, date: TODAY });
  expect(rows().some(row => row.transferGroupId !== null)).toBe(true);
});

test("what it cannot place or may not add is refused, with the choices, and nothing is saved", async () => {
  const { asOwner, issue, rows } = await household();
  const access = await issue();
  const cases: Array<[object, number, string]> = [
    [{ account: "Hidden savings" }, 400, "unknown_account"], [{ account: "secret" }, 400, "unknown_account"], [{ account: "Old" }, 400, "unknown_account"],
    [{ category: "Groceries" }, 400, "unknown_category"], [{ category: "Gifts" }, 400, "unknown_category"], [{ category: "Salary" }, 400, "unknown_category"], [{ category: "index" }, 400, "unknown_category"], [{ category: "envelope" }, 400, "unknown_category"], [{ category: "gone" }, 400, "unknown_category"],
    [{ tags: ["Typo"] }, 400, "unknown_tag"], [{ amountCents: 20_000_01 }, 400, "amount_too_large"],
    [{ date: "2026-12-28" }, 400, "date_out_of_range"], [{ date: "2026-10-27" }, 400, "date_out_of_range"],
    [{ amountCents: 0 }, 400, "validation_failed"], [{ amountCents: -5 }, 400, "validation_failed"], [{ amountCents: 1.5 }, 400, "validation_failed"], [{ payee: " " }, 400, "validation_failed"], [{ note: "x".repeat(201) }, 400, "validation_failed"],
    [{ accountId: "bank" }, 400, "validation_failed"], [{ transferAccountId: "card" }, 400, "validation_failed"], [{ date: "2026-02-30" }, 400, "validation_failed"],
  ];
  for (const [more, status, code] of cases) expect(await access.add(more), JSON.stringify(more)).toMatchObject({ status, body: { code } });
  const refused = (await access.add({ account: "Hidden savings" })).body;
  expect(refused.choices).toEqual([{ id: "bank", name: "Bank" }, { id: "card", name: "Card" }]);
  expect(JSON.stringify(refused)).not.toContain("Hidden");
  expect(rows()).toEqual([]);

  // Taken off the access after it was created.
  await asOwner("PATCH", tokensPath + "/" + access.id, { accountIds: ["card"] });
  expect(await access.add({ account: "Bank" })).toMatchObject({ status: 400, body: { code: "unknown_account" } });
  expect((await access.add({ category: "gifts2", date: "2026-10-28" })).body.expense).toMatchObject({ account: "Card", category: "Gifts" });
  await asOwner("PATCH", "/api/v1/accounts/card", { archived: true, adjustmentCents: 45000 });
  expect(await access.add({ payee: "Late" })).toMatchObject({ status: 409, body: { code: "no_account" } });
});

test("a retry saves nothing new, a likely duplicate is asked about and a second ticket can be added", async () => {
  const { asOwner, issue, rows } = await household();
  const asha = await issue(), ravi = await issue({ name: "Muse (Ravi)", userId: "ravi" });
  const first = (await asha.add()).body;
  minutes(9);
  expect((await asha.add({ payee: "  swiggy " })).body).toMatchObject({ repeated: true, expense: { id: first.expense.id }, summary: expect.stringMatching(/^Already saved: /) });
  expect(await ravi.add({ payee: "Swiggy order" })).toMatchObject({ status: 409, body: { code: "already_logged", date: TODAY, error: expect.not.stringMatching(/Asha|Bank/) } });
  expect((await ravi.add({ date: "2026-12-26" })).body.code).toBe("already_logged");
  expect((await ravi.add({ date: "2026-12-25" })).status).toBe(200);
  minutes(2);
  expect((await asha.add()).body.code).toBe("already_logged");
  expect(rows()).toHaveLength(2);

  const ticket = (await asha.add({ another: true })).body;
  expect(ticket.repeated).toBe(false);
  expect((await asha.add({ another: true })).body).toMatchObject({ repeated: true, expense: { id: ticket.expense.id } });
  expect(rows()).toHaveLength(3);
  // "No, 450": what was undone does not stand in the way.
  await asha.undo(ticket.expense.id);
  expect((await asha.add({ another: true })).body.repeated).toBe(false);
  // A transfer of the same amount is not an expense.
  await asOwner("POST", "/api/v1/transactions", { accountId: "bank", transferAccountId: "card", amountCents: -77_00, date: TODAY });
  expect((await asha.add({ amountCents: 77_00 })).status).toBe(200);
});

test("each access has 30 tries a day, refused ones included, and pausing or time does not reset another's", async () => {
  const { issue } = await household();
  const asha = await issue(), ravi = await issue({ userId: "ravi" });
  await asha.add();
  for (let i = 0; i < 29; i++) expect((await asha.add({ category: "Nope" })).status).toBe(400);
  expect(await asha.add({ amountCents: 1_00 })).toMatchObject({ status: 429, body: { code: "daily_limit" } });
  expect((await ravi.add({ amountCents: 2_00 })).status).toBe(200);
  vi.setSystemTime(new Date("2026-12-28T00:00:01Z"));
  expect((await asha.add({ amountCents: 1_00 })).status).toBe(200);
});

test("an access undoes its own expense for 7 days, unless somebody has changed it", async () => {
  const { db, asOwner, issue, rows } = await household();
  const asha = await issue(), ravi = await issue({ userId: "ravi" });
  const { id } = (await asha.add()).body.expense;
  const own = (await asOwner("POST", "/api/v1/transactions", { accountId: "bank", categoryId: "food", amountCents: -5_00, date: TODAY })).body.transaction.id;
  for (const [who, target] of [[ravi, id], [asha, own], [asha, "nope"]] as const) expect(await who.undo(target)).toMatchObject({ status: 404, body: { code: "expense_not_found" } });
  expect(rows()).toHaveLength(2);
  expect((await asha.undo(id)).body).toEqual({ id, undone: true });
  expect((await asha.undo(id)).status).toBe(200);
  expect(rows().map(row => row.id)).toEqual([own]);

  const changed = (await asha.add({ amountCents: 9_00 })).body.expense.id;
  await asOwner("PATCH", "/api/v1/transactions/" + changed, { notes: "with Ravi" });
  expect(await asha.undo(changed)).toMatchObject({ status: 409, body: { code: "expense_changed" } });
  const late = (await asha.add({ amountCents: 11_00 })).body.expense.id;
  minutes(7 * 24 * 60 + 1);
  expect(await asha.undo(late)).toMatchObject({ status: 409, body: { code: "expense_too_old" } });
  expect(rows()).toHaveLength(3);
  // The person can take back the agent's undo like any other change.
  const undo = db.select().from(schema.changes).where(sql`undoes IS NOT NULL`).get()!;
  expect(undo.accessId).toBe(asha.id);
  expect((await asOwner("POST", "/api/v1/changes/undo", { id: undo.id })).status).toBe(200);
  expect(rows().map(row => row.id)).toContain(id);
});

test("a refused undo never tells an access about other rows", async () => {
  const { db, asOwner, issue } = await household();
  const asha = await issue();
  const { id } = (await asha.add()).body.expense;
  await asOwner("PATCH", "/api/v1/transactions/" + id, { notes: "with Ravi" });
  expect(Object.keys((await asha.undo(id)).body).sort()).toEqual(["code", "error"]);
  const next = (await asha.add({ amountCents: 9_00 })).body.expense.id;
  db.insert(schema.transactions).values({ id: "private", accountId: "missing", date: TODAY, amountCents: -1 }).run();
  const { status, body } = await asha.undo(next);
  expect({ status, body }).toEqual({ status: 409, body: { code: "expense_changed", error: "This expense can't be undone here. Change it in the app." } });
});

test("undoing everything an access added is one change, leaves other expenses and names those changed since", async () => {
  const { asOwner, issue, rows } = await household();
  const asha = await issue(), ravi = await issue({ userId: "ravi" });
  const ids: string[] = [];
  for (const rupees of [1, 2, 3, 4]) ids.push((await asha.add({ amountCents: rupees * 100, payee: "Shop " + rupees })).body.expense.id);
  const kept = (await ravi.add({ amountCents: 50_00 })).body.expense.id;
  await asOwner("PATCH", "/api/v1/transactions/" + ids[1], { categoryId: "food" });
  await asOwner("DELETE", "/api/v1/transactions/" + ids[2]);
  const { body } = await asOwner("POST", `${tokensPath}/${asha.id}/undo`);
  expect(body).toEqual({ undone: 2, kept: [{ id: ids[1], date: TODAY, payeeName: "Shop 2", amountCents: -200 }], changeId: expect.any(Number) });
  expect(rows().map(row => row.id).sort()).toEqual([ids[1], kept].sort());
  expect((await asOwner("POST", `${tokensPath}/${asha.id}/undo`)).body).toMatchObject({ undone: 0, changeId: null });
  await asOwner("POST", "/api/v1/changes/undo", { id: body.changeId });
  expect(rows()).toHaveLength(4);
  expect((await asOwner("POST", tokensPath + "/nope/undo")).status).toBe(404);
});

test("the MCP address offers the three tools to the official client, and the other addresses do not", async () => {
  vi.useRealTimers();
  const { app, issue, rows } = await household();
  const access = await issue();
  const client = new Client({ name: "contract-test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://localhost/api/v1/mcp/add"), {
    requestInit: { headers: access.auth }, fetch: async (input, init) => app.request(new Request(String(input), init)),
  }));
  try {
    expect((await client.listTools()).tools.map(tool => tool.name).sort()).toEqual(["add_expense", "expense_choices", "undo_expense"]);
    expect(client.getServerCapabilities()).not.toHaveProperty("resources");
    expect(client.getServerCapabilities()).not.toHaveProperty("prompts");
    expect((await client.callTool({ name: "expense_choices", arguments: {} })).structuredContent).toMatchObject({ accounts: [{ name: "Bank" }, { name: "Card" }] });
    const added = (await client.callTool({ name: "add_expense", arguments: { body: { amountCents: 450_00, payee: "Swiggy" } } })).structuredContent as { expense: { id: string } };
    expect(rows()).toHaveLength(1);
    expect(await client.callTool({ name: "add_expense", arguments: { body: { amountCents: 450_00, payee: "Other" } } })).toMatchObject({ isError: true, structuredContent: { code: "already_logged" } });
    expect((await client.callTool({ name: "undo_expense", arguments: { id: added.expense.id } })).structuredContent).toMatchObject({ undone: true });
    expect(rows()).toEqual([]);
    await expect(client.callTool({ name: "list_accounts", arguments: {} })).rejects.toThrow("not found");
  } finally {
    await client.close();
  }
});
