import { expect, test } from "vitest";

import { canonicalCreditCardPaymentsGroupId } from "../canonical_ids.ts";
import { addApp } from "../auth/apps.ts";
import { issueExpenseToken } from "../auth/expense_tokens.ts";
import { createSession } from "../auth/sessions.ts";
import { issueToken } from "../auth/tokens.ts";
import * as schema from "../db/schema.ts";
import { send, testApp } from "../test_support.ts";
import { addDays, todayInTimezone } from "../time.ts";

test("entry suggestions put frequent payee and account pairs first, then recent payees, from counted spending only", async () => {
  const { app, db } = testApp();
  const today = todayInTimezone("UTC");
  const day = (offset: number) => addDays(today, -offset);
  db.insert(schema.accounts).values([
    { id: "card", name: "HDFC Card" },
    { id: "bank", name: "Savings" },
    { id: "old", name: "Closed", archived: true },
  ]).run();
  let n = 0;
  const row = (payeeName: string | null, date: string, fields: Partial<typeof schema.transactions.$inferInsert> = {}) =>
    ({ id: `t${n++}`, accountId: "card", payeeName, amountCents: -10_000, date, ...fields });
  db.insert(schema.transactions).values([
    row("Swiggy", day(1)), row("swiggy ", day(3)), row("Swiggy", day(5)),
    row("Uber", day(2), { accountId: "bank" }), row("Uber", day(4), { accountId: "bank" }),
    row("Bookshop", day(0)),
    // Old pairs, transfers, refunds, archived accounts and blank payees are not suggestions.
    row("Ancient", day(200)), row("Ancient", day(201)),
    row("Mover", day(0), { transferGroupId: "g", transferAccountId: "bank", categoryId: null }),
    row("Refunder", day(0), { amountCents: 5_000, categoryId: null }),
    row("Gone", day(0), { accountId: "old" }), row("Gone", day(1), { accountId: "old" }),
    row("  ", day(0)), row(null, day(0)),
  ]).run();
  const response = await app.request("/api/v1/payees/suggestions");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ suggestions: [
    { kind: "frequent", text: "Swiggy HDFC Card", payeeName: "Swiggy", accountId: "card" },
    { kind: "frequent", text: "Uber Savings", payeeName: "Uber", accountId: "bank" },
    { kind: "recent", text: "Bookshop", payeeName: "Bookshop", accountId: null },
    { kind: "recent", text: "Ancient", payeeName: "Ancient", accountId: null },
  ] });

  // Income has its own: a refund, a transfer and spending are not income.
  db.insert(schema.categoryGroups).values([{ id: "in", name: "Income", isIncome: true }, { id: "food", name: "Food" }]).run();
  db.insert(schema.categories).values([{ id: "sales", groupId: "in", name: "Sales" }, { id: "eat", groupId: "food", name: "Eating" }]).run();
  db.insert(schema.transactions).values([
    row("Shop", day(1), { amountCents: 100, categoryId: "sales" }), row("Shop", day(2), { amountCents: 100, categoryId: "sales" }),
    row("Swiggy", day(0), { amountCents: 100, categoryId: "eat" }),
    row("Mover", day(0), { amountCents: 100, accountId: "bank", transferGroupId: "g", transferAccountId: "card", categoryId: null }),
  ]).run();
  const income = (await send(app, "GET", "/api/v1/payees/suggestions?direction=in")).body.suggestions;
  expect(income[0]).toEqual({ kind: "frequent", text: "Shop HDFC Card", payeeName: "Shop", accountId: "card" });
  expect(income.map((item: any) => item.payeeName)).toEqual(["Shop", "Refunder"]);
});

test("the payee list is bounded: most used first, a limit, a name filter, and truncated says more exist", async () => {
  const { app, db } = testApp();
  db.insert(schema.accounts).values({ id: "card", name: "Card" }).run();
  let n = 0;
  const rows = (payeeName: string, count: number) => Array.from({ length: count }, () =>
    ({ id: `p${n++}`, accountId: "card", payeeName, amountCents: -100, date: "2026-09-01" }));
  db.insert(schema.transactions).values([...rows("Swiggy", 3), ...rows("Uber", 2), ...rows("Rare Bookshop", 1)]).run();
  const read = async (query: string) => {
    const response = await app.request(`/api/v1/payees${query}`);
    expect(response.status, query).toBe(200);
    return await response.json() as { payees: Array<{ name: string; useCount: number }>; truncated: boolean };
  };
  expect(await read("")).toEqual({ payees: [{ name: "Swiggy", useCount: 3 }, { name: "Uber", useCount: 2 }, { name: "Rare Bookshop", useCount: 1 }], truncated: false });
  expect(await read("?limit=2")).toEqual({ payees: [{ name: "Swiggy", useCount: 3 }, { name: "Uber", useCount: 2 }], truncated: true });
  expect(await read("?query=book&limit=1")).toEqual({ payees: [{ name: "Rare Bookshop", useCount: 1 }], truncated: false });
  for (const bad of ["?limit=0", "?limit=1001", "?limit=x", "?bogus=1"]) {
    expect((await app.request(`/api/v1/payees${bad}`)).status, bad).toBe(400);
  }
});

test("a payee's last category is offered for spending only", async () => {
  const { app, db } = testApp();
  const cardPayments = canonicalCreditCardPaymentsGroupId();
  db.insert(schema.accounts).values({ id: "bank", name: "Savings" }).run();
  db.insert(schema.categoryGroups).values([
    { id: "daily", name: "Daily" }, { id: "income", name: "Income", isIncome: true }, { id: cardPayments, name: "Credit Card Payments" },
  ]).onConflictDoNothing().run();
  db.insert(schema.categories).values([
    { id: "food", groupId: "daily", name: "Food" }, { id: "fun", groupId: "daily", name: "Fun" }, { id: "old", groupId: "daily", name: "Old", hidden: true },
    { id: "salary", groupId: "income", name: "Salary" }, { id: "envelope", groupId: cardPayments, name: "Card" },
  ]).run();
  const save = async (payeeName: string, categoryId: string, amountCents = -100) =>
    expect((await app.request("/api/v1/transactions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ accountId: "bank", payeeName, categoryId, amountCents, date: "2026-09-01" }) })).status, payeeName).toBe(201);
  await save("Swiggy  Instamart", "food");
  await save("Bookshop", "food");
  await save("Bookshop", "fun");
  await save("Employer", "salary", 100);
  await save("CRED", "food");
  await save("Ace Hardware", "food");
  db.insert(schema.payeeCategories).values([
    { normalizedPayee: "gone", categoryId: "old", updatedAt: 1 }, { normalizedPayee: "bank bill", categoryId: "envelope", updatedAt: 1 },
  ]).run();
  const offered = async (payee: string, direction?: string) => {
    const response = await app.request(`/api/v1/payees/category?${new URLSearchParams({ payee, ...(direction && { direction }) })}`);
    expect(response.status, payee).toBe(200);
    return ((await response.json()) as { categoryId: string | null }).categoryId;
  };
  expect(await offered(" swiggy instamart")).toBe("food");
  expect(await offered("Bookshop")).toBe("fun");
  expect(await offered("Ace Hardware")).toBe("food");
  // Income, a payment to a card, a hidden category, a card's envelope, and a payee nobody has used.
  for (const payee of ["Employer", "CRED", "gone", "bank bill", "Swiggy"]) expect(await offered(payee), payee).toBeNull();
  expect(await offered("Employer", "in")).toBe("salary");
  expect(await offered("Bookshop", "in")).toBeNull();
  for (const bad of ["", "?payee=", "?payee=%20", "?payee=x&limit=1"]) {
    expect((await app.request(`/api/v1/payees/category${bad}`)).status, bad).toBe(400);
  }
});

test.each([true, false])("only a person or an agent token can ask for a payee's category (sign-in %s)", async requireAuth => {
  const { app, db } = testApp({ requireAuth });
  const person = (id: string, role: "owner" | "member") => db.insert(schema.users).values({ id, name: id, username: id, role }).returning().get().id;
  const [owner, member] = [person("asha", "owner"), person("ravi", "member")];
  db.insert(schema.accounts).values({ id: "bank", name: "Savings" }).run();
  db.insert(schema.categoryGroups).values({ id: "daily", name: "Daily" }).run();
  db.insert(schema.categories).values({ id: "food", groupId: "daily", name: "Food" }).run();
  db.insert(schema.payeeCategories).values({ normalizedPayee: "swiggy", categoryId: "food", updatedAt: 1 }).run();
  const ask = (token: string, payee = "Swiggy") => send(app, "GET", "/api/v1/payees/category?payee=" + payee, undefined, { authorization: "Bearer " + token });
  for (const token of [createSession(db, owner).token, createSession(db, member).token,
    issueToken(db, { name: "Full", scope: "full" }).token, issueToken(db, { name: "Reader", scope: "read-only" }).token]) {
    expect(await ask(token)).toMatchObject({ status: 200, body: { categoryId: "food" } });
  }
  const everything = addApp(db, { name: "App", access: { transactions: "change", accounts: "change", plan: "change", bills: "change", payees: "read", reports: "read" } }).token;
  const expenses = issueExpenseToken(db, { name: "Adds", userId: owner, accountIds: ["bank"], maxAmountCents: 100_00 }).token;
  for (const token of [everything, expenses]) {
    const known = await ask(token);
    expect(known.status).toBe(403);
    // The refusal is the same for a payee nobody has used, so it says nothing about the ledger.
    expect((await ask(token, "Nobody")).body).toEqual(known.body);
  }
  // A server without sign-in is open to whoever reaches it, by its operator's choice.
  expect((await ask("wrong")).status).toBe(requireAuth ? 401 : 200);
});
