import { describe, expect, test } from "vitest";

import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { testApp } from "../test_support.ts";

function addTxn(
  db: Db,
  row: {
    id: string;
    date?: string;
    occurredAt?: number | null;
    createdAt?: number;
    accountId?: string;
    categoryId?: string | null;
    payeeName?: string | null;
    notes?: string | null;
    amountCents?: number;
  },
) {
  db.insert(schema.transactions)
    .values({
      id: row.id,
      date: row.date ?? "2026-07-15",
      occurredAt: row.occurredAt ?? null,
      createdAt: row.createdAt ?? 1_700_000_000_000,
      updatedAt: row.createdAt ?? 1_700_000_000_000,
      accountId: row.accountId ?? "account-1",
      categoryId: row.categoryId ?? null,
      payeeName: row.payeeName ?? null,
      notes: row.notes ?? null,
      amountCents: row.amountCents ?? -100,
    })
    .run();
}

type SearchBody = {
  transactions: Array<{ id: string }>;
  nextCursor: string | null;
};

async function search(
  app: ReturnType<typeof testApp>["app"],
  params: Record<string, string> = {},
) {
  const query = new URLSearchParams(params);
  return app.request(`/api/v1/transactions/search?${query}`);
}

describe("GET /api/v1/transactions/search", () => {
  test("one repeatable name per filter: accountId and categoryId match ANY value", async () => {
    const { app, db } = testApp();
    db.insert(schema.accounts).values([{ id: "a1", name: "One" }, { id: "a2", name: "Two" }, { id: "a3", name: "Three" }]).run();
    addTxn(db, { id: "in-a1", accountId: "a1", categoryId: "food" });
    addTxn(db, { id: "in-a2", accountId: "a2", categoryId: "travel" });
    addTxn(db, { id: "in-a3", accountId: "a3", categoryId: "rent" });
    addTxn(db, { id: "loose", accountId: "a3", categoryId: null });
    const ids = async (query: string) => {
      const response = await app.request(`/api/v1/transactions/search?${query}`);
      expect(response.status, query).toBe(200);
      return ((await response.json()) as SearchBody).transactions.map((row) => row.id).sort();
    };
    expect(await ids("accountId=a1&accountId=a2")).toEqual(["in-a1", "in-a2"]);
    expect(await ids("categoryId=food&categoryId=rent")).toEqual(["in-a1", "in-a3"]);
    expect(await ids("uncategorised=true")).toEqual(["loose"]);
    expect(await ids("excludeCategoryId=food&excludeCategoryId=rent")).toEqual(["in-a2", "loose"]);
    // Income needs no category.
    addTxn(db, { id: "pension", accountId: "a4", categoryId: null, amountCents: 100 });
    expect(await ids("uncategorised=true")).toEqual(["loose"]);
    // Filters this server dropped fail by name instead of silently matching everything.
    for (const stale of ["filterAccountId=a1", "filterCategoryId=food", "filterUncategorised=true", "reviewed=true", "duplicate=false", "sort=reviewedAt"]) {
      const response = await app.request(`/api/v1/transactions/search?${stale}`);
      expect(response.status, stale).toBe(400);
      expect(await response.json()).toMatchObject({ code: "validation_failed" });
    }
  });
  test("register payee and category filters page only matching rows and total the same set", async () => {
    const { app, db } = testApp();
    addTxn(db, { id: "match-c", payeeName: "Market", categoryId: "food", amountCents: -300 });
    addTxn(db, { id: "wrong-payee", payeeName: "Cafe", categoryId: "food", amountCents: -900 });
    addTxn(db, { id: "match-b", payeeName: "Market", categoryId: "food", amountCents: 100 });
    addTxn(db, { id: "wrong-category", payeeName: "Market", categoryId: "travel", amountCents: -800 });
    addTxn(db, { id: "match-a", payeeName: "Market", categoryId: "food", amountCents: -200 });
    const filters = { filterPayee: "Market", categoryId: "food", limit: "1" };
    const period = { startDate: "2026-07-01", endDate: "2026-07-31", totals: "register" };
    const expected = ["match-c", "match-b", "match-a"];
    let cursor: string | null = null;
    for (const id of expected) {
      const response = await search(app, { ...period, ...filters, ...(cursor ? { cursor } : {}) });
      expect(response.status).toBe(200);
      const body = await response.json() as SearchBody & { totals: {
        entryCount: number; inflowCents: number; outflowCents: number; netCents: number; uncategorizedCount: number;
      } };
      expect(body.transactions.map((row) => row.id)).toEqual([id]);
      expect(body.transactions[0]).not.toHaveProperty("matchesRegisterFilters");
      expect(body.totals).toMatchObject({
        entryCount: 3, inflowCents: 100, outflowCents: -500, netCents: -400, uncategorizedCount: 0,
      });
      cursor = body.nextCursor;
    }
    expect(cursor).toBeNull();
    const withoutTotals = await search(app, filters);
    expect((await withoutTotals.json() as SearchBody).transactions.map((row) => row.id)).toEqual(["match-c"]);
  });


  test("combines text, date, identity, and signed amount filters", async () => {
    const { app, db } = testApp();
    addTxn(db, {
      id: "match",
      date: "2026-07-10",
      accountId: "checking",
      categoryId: "groceries",
      payeeName: "Corner SHOP",
      notes: "weekly vegetables",
      amountCents: -750,
    });
    addTxn(db, {
      id: "wrong-amount",
      date: "2026-07-10",
      accountId: "checking",
      categoryId: "groceries",
      payeeName: "Corner Shop",
      notes: "weekly vegetables",
      amountCents: -1_500,
    });
    addTxn(db, {
      id: "wrong-account",
      date: "2026-07-10",
      accountId: "credit",
      categoryId: "groceries",
      notes: "corner shop vegetables",
      amountCents: -750,
    });

    const response = await search(app, {
      query: "shop WEEKLY",
      startDate: "2026-07-01",
      endDate: "2026-07-31",
      accountId: "checking",
      categoryId: "groceries",
      minAmountCents: "-1000",
      maxAmountCents: "-500",
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as SearchBody;
    expect(body.transactions.map((row) => row.id)).toEqual(["match"]);
    expect(body.nextCursor).toBeNull();
  });

  test("treats LIKE wildcard characters as literal text", async () => {
    const { app, db } = testApp();
    addTxn(db, { id: "literal", payeeName: "Offer 100%_done" });
    addTxn(db, { id: "wildcard-lookalike", payeeName: "Offer 100XXdone" });

    const response = await search(app, { query: "%_" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as SearchBody;
    expect(body.transactions.map((row) => row.id)).toEqual(["literal"]);
  });

  test("orders by the complete tuple with null occurrence times last, across pages", async () => {
    const { app, db } = testApp();
    addTxn(db, {
      id: "older-date",
      date: "2026-07-14",
      occurredAt: 999,
      createdAt: 999,
    });
    addTxn(db, {
      id: "null-new-created",
      occurredAt: null,
      createdAt: 300,
    });
    addTxn(db, {
      id: "null-old-created",
      occurredAt: null,
      createdAt: 200,
    });
    addTxn(db, { id: "timed-low", occurredAt: 100, createdAt: 900 });
    addTxn(db, { id: "tie-b", occurredAt: 200, createdAt: 400 });
    addTxn(db, { id: "tie-a", occurredAt: 200, createdAt: 400 });

    const seen: string[] = [];
    for (let cursor: string | null = ""; cursor !== null;) {
      const body = (await (await search(app, { limit: "2", ...(cursor && { cursor }) })).json()) as SearchBody;
      seen.push(...body.transactions.map((row) => row.id));
      cursor = body.nextCursor;
    }
    expect(seen).toEqual([
      "tie-b",
      "tie-a",
      "timed-low",
      "null-new-created",
      "null-old-created",
      "older-date",
    ]);
  });

  test.each([
    [{ query: "x".repeat(513) }, "query"],
    [{ cursor: "not+base64" }, "cursor"],
    [{ cursor: Buffer.from("{}", "utf8").toString("base64url") }, "cursor"],
    [{ startDate: "2026-02-30" }, "startDate"],
    [{ startDate: "2026-08-01", endDate: "2026-07-01" }, "startDate"],
    [{ minAmountCents: "1.5" }, "minAmountCents"],
    [{ minAmountCents: "2", maxAmountCents: "1" }, "minAmountCents"],
    [{ limit: "0" }, "limit"],
    [{ limit: "201" }, "limit"],
  ])("rejects malformed or out-of-bounds input: %o", async (params, error) => {
    const { app } = testApp();
    const response = await search(app, params);
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain(error);
  });
});

test("register figures match metric searches over the whole filtered result, even on a one-row page", async () => {
  const { app, db } = testApp();
  db.insert(schema.accounts).values([{ id: "bank", name: "Bank" }, { id: "card", name: "Card", kind: "credit_card" }]).run();
  db.insert(schema.categoryGroups).values([{ id: "g", name: "Costs" }, { id: "i", name: "Income", isIncome: true }]).run();
  db.insert(schema.categories).values([{ id: "food", name: "Food", groupId: "g" }, { id: "salary", name: "Salary", groupId: "i" }]).run();
  const shared = { date: "2026-07-15", accountId: "bank", payeeName: "Included" };
  db.insert(schema.transactions).values([
    { ...shared, id: "purchase", categoryId: "food", amountCents: -1000 },
    { ...shared, id: "refund", categoryId: "food", amountCents: 200 },
    { ...shared, id: "salary", categoryId: "salary", amountCents: 2000 },
    { ...shared, id: "reversal", categoryId: "salary", amountCents: -100 },
    { ...shared, id: "transfer", amountCents: -500, transferAccountId: "card", transferGroupId: "pair" },
    { ...shared, id: "card-in", accountId: "card", amountCents: 500, transferAccountId: "bank", transferGroupId: "pair" },
    { ...shared, id: "wrong-name", payeeName: "Excluded", amountCents: 300 },
  ]).run();
  const read = async (params: Record<string, string>) => {
    const response = await search(app, { startDate: shared.date, endDate: shared.date, totals: "register", limit: "1", ...params });
    expect(response.status).toBe(200);
    return (await response.json() as { totals: Record<string, number> }).totals;
  };
  expect(await read({ query: "Included" })).toMatchObject({
    entryCount: 6, incomeCents: 1900, spendingCents: 800, refundsCents: 200, incomeAfterSpendingCents: 1100,
  });
  const cases: Record<string, string>[] = [
    {}, { accountId: "bank" }, { query: "absent" }, { filterFlow: "in" }, { categoryId: "food" }, { filterType: "transfer" },
  ];
  for (const filters of cases) {
    const totals = await read(filters);
    for (const metric of ["income", "spending", "refunds"]) {
      expect(totals[`${metric}Cents`]).toBe((await read({ ...filters, metric })).metricCents);
    }
  }
});

test("spending totals split the listed purchases and refunds by category, payee and time", async () => {
  const { app, db } = testApp();
  db.insert(schema.accounts).values([{ id: "bank", name: "Bank" }, { id: "card", name: "Card", kind: "credit_card" }]).run();
  db.insert(schema.categoryGroups).values([{ id: "g", name: "Costs" }, { id: "i", name: "Income", isIncome: true }, { id: "v", name: "Investing", isInvesting: true }]).run();
  db.insert(schema.categories).values([{ id: "travel", name: "Travel", groupId: "g" }, { id: "food", name: "Food", groupId: "g" },
    { id: "salary", name: "Salary", groupId: "i" }, { id: "fund", name: "Fund", groupId: "v" }]).run();
  const trip = { accountId: "bank", notes: "goa" };
  db.insert(schema.transactions).values([
    { ...trip, id: "flight", date: "2026-11-02", categoryId: "travel", payeeName: "Airline", amountCents: -24000 },
    { ...trip, id: "refund", date: "2026-11-05", categoryId: "travel", payeeName: "Airline", amountCents: 4000 },
    { ...trip, id: "cafe", date: "2027-01-14", categoryId: "food", payeeName: "Cafe", amountCents: -3000 },
    { ...trip, id: "loose", date: "2027-01-15", payeeName: null, amountCents: -500 },
    { ...trip, id: "salary", date: "2027-01-15", categoryId: "salary", amountCents: 9000 },
    { ...trip, id: "fund", date: "2027-01-15", categoryId: "fund", amountCents: -7000 },
    { ...trip, id: "pay-out", date: "2027-01-15", amountCents: -600, transferAccountId: "card", transferGroupId: "pair" },
    { ...trip, id: "pay-in", date: "2027-01-15", accountId: "card", amountCents: 600, transferAccountId: "bank", transferGroupId: "pair" },
    { id: "home", accountId: "bank", date: "2027-01-14", categoryId: "food", payeeName: "Cafe", amountCents: -100 },
  ]).run();
  const read = async (params: Record<string, string>) => {
    const response = await search(app, { totals: "spending", ...params });
    expect(response.status).toBe(200);
    return await response.json() as { transactions: Array<{ id: string }>; totals: any };
  };
  // No dates needed, and only the rows that count are listed.
  const { transactions, totals } = await read({ query: "goa" });
  expect(transactions.map(row => row.id)).toEqual(["loose", "cafe", "refund", "flight"]);
  expect(totals).toMatchObject({
    spendingCents: 23500, refundsCents: 4000, count: 4, startDate: "2026-11-02", endDate: "2027-01-15",
    categories: [{ categoryId: "travel", name: "Travel", spendingCents: 20000, count: 2 }, { categoryId: "food", name: "Food", spendingCents: 3000, count: 1 },
      { categoryId: null, name: "Uncategorised", spendingCents: 500, count: 1 }],
    payees: [{ payeeName: "Airline", spendingCents: 20000, count: 2 }, { payeeName: "Cafe", spendingCents: 3000, count: 1 }, { payeeName: null, spendingCents: 500, count: 1 }],
    periods: [{ startDate: "2026-11-01", endDate: "2026-11-30", spendingCents: 20000, count: 2 }, { startDate: "2026-12-01", endDate: "2026-12-31", spendingCents: 0, count: 0 },
      { startDate: "2027-01-01", endDate: "2027-01-31", spendingCents: 3500, count: 2 }],
  });
  expect(totals.largest.map((row: { id: string }) => row.id)).toEqual(["flight", "cafe", "loose"]);
  // A page of one row does not change the totals.
  expect((await read({ query: "goa", limit: "1" })).totals).toEqual(totals);
  const days = (await read({ query: "goa", startDate: "2027-01-01" })).totals.periods;
  expect(days).toEqual([{ startDate: "2027-01-14", endDate: "2027-01-14", spendingCents: 3000, count: 1 }, { startDate: "2027-01-15", endDate: "2027-01-15", spendingCents: 500, count: 1 }]);
  expect((await read({ query: "nothing" })).totals).toEqual({ spendingCents: 0, count: 0, refundsCents: 0, startDate: null, endDate: null, categories: [], payees: [], periods: [], largest: [] });
  expect((await search(app, { totals: "spending", metric: "income" })).status).toBe(400);
});

test("search finds an amount in either direction, and a Hindi payee in either encoding", async () => {
  const { app, db } = testApp();
  const query = (value: string) => search(app, { query: value }).then(async (response) => ((await response.json()) as SearchBody).transactions.map((row) => row.id).sort());
  db.insert(schema.accounts).values({ id: "account-1", name: "Bank" }).run();
  const composed = "\u0938\u092c\u094d\u095b\u0940", decomposed = "\u0938\u092c\u094d\u091c\u093c\u0940";
  const saved = await app.request("/api/v1/transactions", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ accountId: "account-1", amountCents: -77_00, date: "2026-07-15", payeeName: composed }) });
  expect(saved.status).toBe(201);
  const { transaction } = await saved.json() as { transaction: { id: string } };
  addTxn(db, { id: "out", amountCents: -1_250_50 });
  addTxn(db, { id: "in", amountCents: 1_250_50 });
  addTxn(db, { id: "noted", amountCents: -1_00, notes: "Bill 1250.50" });
  expect(await query("1250.50")).toEqual(["in", "noted", "out"]);
  expect(await query("1,250.50")).toEqual(["in", "out"]);
  for (const typed of ["₹1,250.50", "-1250.50", "INR 1250.50", "-₹1,250.50", "Rs. 1,250.50"]) expect(await query(typed), typed).toEqual(["in", "out"]);
  expect(await query("1250")).toEqual(["noted"]);
  expect(await query(composed)).toEqual([transaction.id]);
  expect(await query(decomposed)).toEqual([transaction.id]);
});
