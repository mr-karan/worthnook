import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";

function makeApp() {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  db.insert(schema.accounts)
    .values({ id: "bank", name: "Bank", createdAt: 1 })
    .run();
  const config = {
    ai: { enabled: false },
    rateLimit: { aiPerMinute: 0 },
    timezone: "UTC",
  } as unknown as AppConfig;
  return { app: createApp({ db, config }), db, sqlite };
}

const lines = [
  {
    lineId: "line-1",
    importedId: "statement:line-1",
    date: "2026-07-20",
    amountCents: -12_34,
    payee: "Cafe",
    notes: null,
  },
];

function post(app: ReturnType<typeof makeApp>["app"], path: string, body: unknown) {
  return app.request(`/api/v1/import/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("reconcile, confirm and insights reject repeated lineId values without dropping rows", async () => {
  const { app, db, sqlite } = makeApp();
  try {
    const evidence = [
      { lineId: "selected", importedId: "first", date: "2026-07-20", amountCents: -100, payee: "First", notes: null },
      { lineId: "selected", importedId: "second", date: "2026-07-21", amountCents: -200, payee: "Second", notes: null },
    ];
    for (const path of ["reconcile", "confirm", "insights"]) {
      const extra = path === "confirm" ? { selectedMissingLineIds: ["selected"] }
        : path === "insights" ? { acknowledgedLedgerOnlyIds: [], statementTotalCents: null, paymentDueDate: null, asOf: "2026-07-31" } : {};
      const response = await post(app, path, { accountId: "bank", lines: evidence, ...extra });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        code: "validation_failed", issues: [{ path: "lines.1.lineId", message: "Duplicate lineId: selected" }],
      });
    }
    expect(db.select().from(schema.transactions).all()).toHaveLength(0);
    const distinct = evidence.map((line, index) => ({ ...line, lineId: `line-${index}` }));
    const valid = await post(app, "confirm", { accountId: "bank", lines: distinct, selectedMissingLineIds: ["line-0"] });
    expect(valid.status).toBe(200);
    expect(await valid.json()).toMatchObject({ created: 1 });
    expect(db.select().from(schema.transactions).all()).toMatchObject([{ amountCents: -100, originRef: "first" }]);
  } finally {
    sqlite.close();
  }
});

test("coverage includes empty months and counts only statement rows", async () => {
  const { app, db, sqlite } = makeApp();
  try {
    db.insert(schema.accounts).values({
      id: "other", name: "Other", createdAt: 1 }).run();
    db.update(schema.accounts).set({
      reconciledAt: 1_700_000_000_000, reconciledBalanceCents: 0,
    }).where(eq(schema.accounts.id, "bank")).run();
    db.insert(schema.transactions).values([
      { id: "jan-first", accountId: "bank", origin: "statement", date: "2026-01-03", amountCents: -100 },
      { id: "jan-last", accountId: "bank", origin: "statement", date: "2026-01-27", amountCents: -200 },
      { id: "apr-row", accountId: "bank", origin: "statement", date: "2026-04-11", amountCents: 500 },
      { id: "manual-lock", accountId: "bank", origin: "manual", date: "2026-07-04", amountCents: 5,
        cleared: true, reconciled: true },
      { id: "other-lock", accountId: "other", origin: "manual", date: "2026-12-01", amountCents: 5,
        cleared: true, reconciled: true },
    ]).run();
    const response = await app.request("/api/v1/import/coverage?accountId=bank&fromMonth=2026-01&toMonth=2026-04");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      accountId: "bank", fromMonth: "2026-01", toMonth: "2026-04",
      months: [
        { month: "2026-01", startDate: "2026-01-01", endDate: "2026-01-31", statementRows: 2, firstDate: "2026-01-03", lastDate: "2026-01-27" },
        { month: "2026-02", startDate: "2026-02-01", endDate: "2026-02-28", statementRows: 0, firstDate: null, lastDate: null },
        { month: "2026-03", startDate: "2026-03-01", endDate: "2026-03-31", statementRows: 0, firstDate: null, lastDate: null },
        { month: "2026-04", startDate: "2026-04-01", endDate: "2026-04-30", statementRows: 1, firstDate: "2026-04-11", lastDate: "2026-04-11" },
      ],
      reconciledAt: 1_700_000_000_000, reconciledBalanceCents: 0,
      reconciledThrough: "2026-07-04",
    });
    const defaultRange = await app.request("/api/v1/import/coverage?accountId=bank");
    expect(defaultRange.status).toBe(200);
    expect(await defaultRange.json()).toMatchObject({
      fromMonth: "2026-01", toMonth: new Date().toISOString().slice(0, 7),
    });
  } finally { sqlite.close(); }
});

test("coverage rejects unknown accounts and invalid or oversized month ranges", async () => {
  const { app, sqlite } = makeApp();
  try {
    expect((await app.request("/api/v1/import/coverage?accountId=missing")).status).toBe(404);
    for (const query of [
      "accountId=bank&bogus=1", "accountId=bank&fromMonth=2026-13",
      "accountId=bank&fromMonth=2026-02&toMonth=2026-01",
      "accountId=bank&fromMonth=2026-01&toMonth=2029-01",
    ]) {
      const response = await app.request(`/api/v1/import/coverage?${query}`);
      expect(response.status, query).toBe(400);
    }
    expect((await app.request("/api/v1/import/coverage?accountId=bank&fromMonth=2026-01&toMonth=2028-12")).status).toBe(200);
    const emptyDefault = await app.request("/api/v1/import/coverage?accountId=bank");
    expect(await emptyDefault.json()).toMatchObject({
      fromMonth: new Date().toISOString().slice(0, 7),
      toMonth: new Date().toISOString().slice(0, 7),
      months: [{ statementRows: 0, firstDate: null, lastDate: null }],
    });
    const lastMonth = await app.request("/api/v1/import/coverage?accountId=bank&fromMonth=9999-12&toMonth=9999-12");
    expect(lastMonth.status).toBe(200);
    expect(await lastMonth.json()).toMatchObject({
      months: [{ month: "9999-12", statementRows: 0 }],
    });
  } finally { sqlite.close(); }
});

test("reconcile endpoint is read-only and reports missing rows", async () => {
  const { app, db } = makeApp();
  const response = await post(app, "reconcile", { accountId: "bank", lines });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    counts: { matched: 0, ambiguous: 0, missing: 1, ledgerOnly: 0 },
    lines: [{ status: "missing" }],
  });
  expect(db.select().from(schema.transactions).all()).toHaveLength(0);
});

test("confirm endpoint creates only an explicitly selected missing row", async () => {
  const { app, db } = makeApp();
  const response = await post(app, "confirm", {
    accountId: "bank",
    lines,
    selectedMissingLineIds: ["line-1"],
    enrichMatched: true,
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ created: 1, enriched: 0 });
  expect(db.select().from(schema.transactions).all()[0]).toMatchObject({
    accountId: "bank",
    amountCents: -12_34,
    payeeName: "Cafe",
    cleared: true,
    originRef: "statement:line-1",
  });
});

test("confirm rejects selected ids that were not in the parsed statement", async () => {
  const { app, db } = makeApp();
  const response = await post(app, "confirm", {
    accountId: "bank",
    lines,
    selectedMissingLineIds: ["model-guessed-id"],
  });
  expect(response.status).toBe(400);
  expect(db.select().from(schema.transactions).all()).toHaveLength(0);
});

test("refuseConversions refuses a conversion that a write after reconcile made possible", async () => {
  const { app, db } = makeApp();
  db.insert(schema.accounts).values([
    { id: "bank-two", name: "Bank two", createdAt: 1 },
    { id: "card", name: "Card", kind: "credit_card", createdAt: 1 },
  ]).run();
  const payment = { lineId: "pay", importedId: "statement:pay", date: "2026-07-20", amountCents: 5000, payee: "Credit card payment", notes: null };
  const purchase = { lineId: "buy", importedId: "statement:buy", date: "2026-07-20", amountCents: -700, payee: "Bookstore", notes: null };
  const body = { accountId: "card", lines: [payment, purchase], selectedMissingLineIds: ["pay", "buy"] };
  const report = await (await post(app, "reconcile", { accountId: "card", lines: body.lines })).json() as { lines: Array<{ status: string; proposedTransfer?: unknown }> };
  expect(report.lines[0]).toMatchObject({ status: "missing" });
  expect(report.lines[0]?.proposedTransfer).toBeUndefined();

  // Another writer books the matching bank debit between reconcile and confirm.
  db.insert(schema.transactions).values({
    id: "debit", accountId: "bank", date: "2026-07-20", amountCents: -5000, payeeName: "Monthly settlement",
  }).run();

  const refused = await post(app, "confirm", { ...body, refuseConversions: true });
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ code: "conversion_requires_review", lineIds: ["pay"] });
  expect(db.select().from(schema.transactions).all().map((row) => [row.id, row.transferGroupId])).toEqual([["debit", null]]);

  // A person's confirm, without the flag, still links the stored debit.
  const linked = await post(app, "confirm", body);
  expect(linked.status).toBe(200);
  const debit = db.select().from(schema.transactions).where(eq(schema.transactions.id, "debit")).get();
  expect(debit?.transferGroupId).not.toBeNull();
});

test("reconcile rejects an unknown account", async () => {
  const { app } = makeApp();
  const response = await post(app, "reconcile", { accountId: "missing", lines });
  expect(response.status).toBe(404);
});

test("insights endpoint stays gated until reconciliation is complete", async () => {
  const { app } = makeApp();
  const response = await post(app, "insights", {
    accountId: "bank",
    lines,
    acknowledgedLedgerOnlyIds: [],
    statementTotalCents: null,
    paymentDueDate: null,
    targetMonths: 6,
    historyMonths: 3,
    essentialCategoryIds: [],
    liquidAccountIds: [],
    asOf: "2026-07-27",
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    ready: false,
    reconciliationCounts: { missing: 1 },
  });
});

test("insights endpoint returns explicit unavailable reasons without writing", async () => {
  const { app } = makeApp();
  const response = await post(app, "insights", {
    accountId: "bank",
    lines: [],
    acknowledgedLedgerOnlyIds: [],
    statementTotalCents: null,
    paymentDueDate: null,
    targetMonths: 6,
    historyMonths: 3,
    essentialCategoryIds: [],
    liquidAccountIds: [],
    asOf: "2026-07-27",
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    ready: true,
    upcomingDue: { available: false },
    emergencyFund: { available: false },
  });
});

test("insights accepts an explicitly zero paid-off statement total", async () => {
  const { app } = makeApp();
  const response = await post(app, "insights", {
    accountId: "bank",
    lines: [],
    acknowledgedLedgerOnlyIds: [],
    statementTotalCents: 0,
    paymentDueDate: "2026-07-31",
    targetMonths: 6,
    historyMonths: 3,
    essentialCategoryIds: [],
    liquidAccountIds: [],
    asOf: "2026-07-27",
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    ready: true,
    upcomingDue: {
      available: false,
      reason: expect.stringContaining("positive amount due"),
    },
  });
});

function addLedgerOnlyScenario(
  db: ReturnType<typeof makeApp>["db"],
): void {
  db.insert(schema.transactions)
    .values([
      {
        id: "matched-ledger-row",
        accountId: "bank",
        date: "2026-07-20",
        amountCents: -12_34,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "ledger-only-row",
        accountId: "bank",
        date: "2026-07-20",
        amountCents: -7_77,
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    .run();
}

function insightRequest(acknowledgedLedgerOnlyIds: string[]) {
  return {
    accountId: "bank",
    lines,
    acknowledgedLedgerOnlyIds,
    statementTotalCents: null,
    paymentDueDate: null,
    targetMonths: 6,
    historyMonths: 3,
    essentialCategoryIds: [],
    liquidAccountIds: [],
    asOf: "2026-07-27",
  };
}

test("insights stay gated while a current ledger-only row is unacknowledged", async () => {
  const { app, db } = makeApp();
  addLedgerOnlyScenario(db);
  const before = db.select().from(schema.transactions).all();

  const response = await post(app, "insights", insightRequest([]));

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    ready: false,
    reason: expect.stringContaining("ledger-only"),
    reconciliationCounts: {
      matched: 1,
      ambiguous: 0,
      missing: 0,
      ledgerOnly: 1,
    },
  });
  expect(db.select().from(schema.transactions).all()).toEqual(before);
});

test("insights accept the complete current ledger-only acknowledgement without writes", async () => {
  const { app, db } = makeApp();
  addLedgerOnlyScenario(db);
  const before = db.select().from(schema.transactions).all();

  const response = await post(
    app,
    "insights",
    insightRequest(["ledger-only-row"]),
  );

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    ready: true,
    reconciliationCounts: { ledgerOnly: 1 },
  });
  expect(db.select().from(schema.transactions).all()).toEqual(before);
});

test("insights reject ledger-only acknowledgement ids absent from the fresh report", async () => {
  const { app, db } = makeApp();
  addLedgerOnlyScenario(db);

  const response = await post(
    app,
    "insights",
    insightRequest(["ledger-only-row", "stale-or-guessed"]),
  );

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({
    error: expect.stringContaining("unknown transaction ids"),
  });
});

test("two statements that reuse a line id do not collide", async () => {
  // lineId is scoped to one request: it is what selectedMissingLineIds names.
  // origin_ref is unique per (origin_ref, account_id), so an agent that
  // numbers its lines 1..n per statement must not collide on the second one.
  const { app, db } = makeApp();
  const january = {
    lineId: "line-1",
    importedId: "statement:2026-01:line-1",
    date: "2026-01-20",
    amountCents: -12_34,
    payee: "Cafe",
    notes: null,
  };
  const february = { ...january, importedId: "statement:2026-02:line-1", date: "2026-02-20" };

  for (const line of [january, february]) {
    const response = await post(app, "confirm", {
      accountId: "bank",
      lines: [line],
      selectedMissingLineIds: ["line-1"],
      enrichMatched: true,
    });
    expect(response.status).toBe(200);
  }
  expect(db.select().from(schema.transactions).all()).toHaveLength(2);
});

test("invalid insights get a domain error, while database failures remain internal", async () => {
  const { app, sqlite } = makeApp();
  const body = {
    accountId: "bank", lines: [], acknowledgedLedgerOnlyIds: ["unknown"],
    statementTotalCents: null, paymentDueDate: null, asOf: "2026-09-15",
  };
  const invalid = await post(app, "insights", body);
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toMatchObject({ code: "invalid_statement_insights" });
  sqlite.close();
  const broken = await post(app, "insights", { ...body, acknowledgedLedgerOnlyIds: [] });
  expect(broken.status).toBe(500);
  expect(await broken.json()).toMatchObject({ code: "internal_error" });
});
