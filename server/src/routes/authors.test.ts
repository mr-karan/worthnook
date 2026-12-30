import { eq } from "drizzle-orm";
import { expect, test } from "vitest";

import { changes, transactions } from "../db/schema.ts";
import { send, testApp } from "../test_support.ts";

const v1 = "/api/v1";
const password = "fixture passphrase";
const bearer = (token: string) => ({ authorization: "Bearer " + token });

/** Priya owns the ledger, and Arjun joined by invitation. */
async function household() {
  const { app, db } = testApp({ requireAuth: true });
  const setup = (await send(app, "POST", v1 + "/auth/setup", { username: "priya", name: "Priya", password })).body;
  const priya = bearer(setup.token);
  const { url } = (await send(app, "POST", v1 + "/auth/invites", {}, priya)).body;
  const joined = (await send(app, "POST", v1 + "/auth/invites/accept", { token: url.split("#")[1], username: "arjun", name: "Arjun", password })).body;
  const arjun = bearer(joined.token);
  const account = async (name: string) => (await send(app, "POST", v1 + "/accounts", { name }, priya)).body.account.id as string;
  const bank = await account("Bank"), savings = await account("Savings");
  const log = async (as: Record<string, string>, payeeName: string, extra = {}) =>
    (await send(app, "POST", v1 + "/transactions", { accountId: bank, payeeName, amountCents: -100, date: "2026-12-01", ...extra }, as)).body;
  const search = async (query = "", as = priya) => (await send(app, "GET", `${v1}/transactions/search?${query}`, undefined, as)).body.transactions as Array<Record<string, unknown>>;
  return { app, db, priya, arjun, priyaId: setup.user.id as string, arjunId: joined.user.id as string, bank, savings, log, search };
}

test("each entry names the person who logged it, and Activity can list one person's", async () => {
  const { app, priya, arjun, priyaId, arjunId, bank, savings, log, search } = await household();
  await log(priya, "Bakery");
  const { transaction } = await log(arjun, "Bookshop");
  await log(arjun, "Savings", { transferAccountId: savings });
  const bill = (await send(app, "POST", v1 + "/bills", { name: "Rent", accountId: bank, amountCents: -500, cadence: "monthly", nextDueDate: "2026-12-01" }, priya)).body.bill;
  expect((await send(app, "POST", `${v1}/bills/${bill.id}/mark-paid`, { dueDate: "2026-12-01" }, arjun)).status).toBe(201);
  await send(app, "POST", v1 + "/changes", { requestId: crypto.randomUUID(), steps: [
    { tool: "create_transaction", args: { body: { accountId: bank, payeeName: "Batch", amountCents: -1, date: "2026-12-01" } } }] }, arjun);

  expect((await search()).map(row => row.createdByName).sort()).toEqual(["Arjun", "Arjun", "Arjun", "Arjun", "Arjun", "Priya"]);
  expect((await search("createdBy=" + priyaId)).map(row => row.payeeName)).toEqual(["Bakery"]);
  expect(await search("createdBy=" + arjunId)).toHaveLength(5);
  expect((await send(app, "GET", `${v1}/transactions/${transaction.id}`, undefined, priya)).body.transaction).toMatchObject({ createdByUserId: arjunId, createdByName: "Arjun" });

  // Editing somebody's entry does not make it yours.
  await send(app, "PATCH", `${v1}/transactions/${transaction.id}`, { notes: "gift" }, priya);
  expect((await search("query=Bookshop"))[0]).toMatchObject({ createdByName: "Arjun" });
});

test("apps and tokens have no author, and an app never learns a person's name", async () => {
  const { app, priya, arjun, arjunId, log } = await household();
  const full = bearer((await send(app, "POST", v1 + "/tokens", { name: "Agent", scope: "full" }, priya)).body.token);
  const shop = bearer((await send(app, "POST", v1 + "/tokens/apps", { name: "Shop", access: { transactions: "change" } }, priya)).body.token);
  expect((await log(full, "Agent entry")).transaction.createdByUserId).toBeNull();
  expect((await log(shop, "App entry")).transaction.createdByUserId).toBeNull();
  const { transaction } = await log(arjun, "Mine");
  const seen = await Promise.all(["/transactions/search", "/transactions/" + transaction.id, "/transactions/search?createdBy=" + arjunId]
    .map(path => send(app, "GET", v1 + path, undefined, shop)));
  expect(seen.map(({ status }) => status)).toEqual([200, 200, 200]);
  expect(JSON.stringify(seen)).not.toMatch(/Arjun|createdByName/);
});

test("somebody removed from the household keeps their name on what they logged", async () => {
  const { app, db, priya, arjun, arjunId, log, search } = await household();
  const { changeId } = await log(arjun, "Bookshop");
  // Priya undoes and redoes it, which must not make her its author.
  const { id } = (await send(app, "POST", v1 + "/changes/undo", { id: changeId }, priya)).body;
  await send(app, "POST", v1 + "/changes/undo", { id }, priya);
  await send(app, "DELETE", `${v1}/auth/members/${arjunId}`, undefined, priya);
  expect((await search("createdBy=" + arjunId))[0]).toMatchObject({ payeeName: "Bookshop", createdByName: "Arjun" });
  db.delete(changes).run();
  expect((await search("createdBy=" + arjunId))[0]).toMatchObject({ createdByUserId: arjunId, createdByName: null });
});

test("undo restores an entry deleted before authors were kept, without an author", async () => {
  const { app, db, priya, log } = await household();
  const { transaction } = await log(priya, "Old");
  const { changeId } = (await send(app, "DELETE", `${v1}/transactions/${transaction.id}`, undefined, priya)).body;
  const saved = db.select().from(changes).where(eq(changes.id, changeId)).get()!;
  const rows = saved.rows.map(row => {
    const { createdByUserId: _, reconciledAt: __, ...before } = row.before!;
    return { ...row, before };
  });
  db.update(changes).set({ rows }).where(eq(changes.id, changeId)).run();
  expect((await send(app, "POST", v1 + "/changes/undo", { id: changeId }, priya)).status).toBe(200);
  expect(db.select().from(transactions).get()).toMatchObject({ payeeName: "Old", createdByUserId: null, reconciledAt: null });
});

test("a saved report can cover one person's entries, also after they leave", async () => {
  const { app, priya, arjun, arjunId, log } = await household();
  await log(priya, "Bakery", { amountCents: -700 });
  await log(arjun, "Bookshop", { amountCents: -300 });
  const { report } = (await send(app, "POST", v1 + "/reports/saved", { name: "Arjun", filters: { createdBy: [arjunId] } }, priya)).body;
  const read = async () => (await send(app, "GET", `${v1}/reports/saved/${report.id}`, undefined, priya)).body;
  expect((await read()).totals.spendingCents).toBe(300);
  await send(app, "DELETE", `${v1}/auth/members/${arjunId}`, undefined, priya);
  expect(await read()).toMatchObject({ gone: [], totals: { spendingCents: 300 } });
  expect((await send(app, "POST", v1 + "/reports/saved", { name: "Nobody", filters: { createdBy: ["nobody"] } }, priya)).body.code).toBe("report_filter_gone");
});

test("the Log dialog suggests your own entries and those without an author, not another person's", async () => {
  const { app, db, priya, arjun, log } = await household();
  await log(arjun, "Surprise gift");
  await log(priya, "Bakery");
  const { transaction } = await log(arjun, "From before");
  db.update(transactions).set({ createdByUserId: null }).where(eq(transactions.id, transaction.id)).run();
  const suggested = async (as: Record<string, string>) =>
    (await send(app, "GET", v1 + "/payees/suggestions", undefined, as)).body.suggestions.map((row: { payeeName: string }) => row.payeeName).sort();
  expect(await suggested(priya)).toEqual(["Bakery", "From before"]);
  expect(await suggested(arjun)).toEqual(["From before", "Surprise gift"]);
});

test("only an owner changes the month start, timezone and currency, whichever way it is asked", async () => {
  const { app, priya, arjun } = await household();
  const change = { salaryDay: 25 };
  const refused = { status: 403, body: { code: "forbidden" } };
  const settings = async () => (await send(app, "GET", v1 + "/settings", undefined, arjun)).body.salaryDay;
  const batch = { requestId: crypto.randomUUID(), steps: [{ tool: "update_settings", args: { body: change } }] };
  expect(await send(app, "PATCH", v1 + "/settings", change, arjun)).toMatchObject(refused);
  expect(await send(app, "POST", v1 + "/changes", batch, arjun)).toMatchObject(refused);
  expect(await send(app, "POST", v1 + "/bootstrap/apply", { id: crypto.randomUUID(), settings: change }, arjun)).toMatchObject(refused);
  expect(await settings()).toBe(1);

  expect((await send(app, "PATCH", v1 + "/settings", change, priya)).status).toBe(200);
  const [latest] = (await send(app, "GET", v1 + "/changes", undefined, arjun)).body.changes;
  expect(await send(app, "POST", v1 + "/changes/undo", { id: latest.id }, arjun)).toMatchObject(refused);
  expect(await settings()).toBe(25);

  // An owner made the token, so it may; an app never could.
  const full = bearer((await send(app, "POST", v1 + "/tokens", { name: "Agent", scope: "full" }, priya)).body.token);
  const shop = bearer((await send(app, "POST", v1 + "/tokens/apps", { name: "Shop", access: { plan: "change" } }, priya)).body.token);
  expect((await send(app, "PATCH", v1 + "/settings", { salaryDay: 5 }, full)).status).toBe(200);
  expect(await send(app, "PATCH", v1 + "/settings", change, shop)).toMatchObject({ status: 403, body: { code: "app_access" } });
});
