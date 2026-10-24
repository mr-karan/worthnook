import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";
import { canonicalCreditCardPaymentCategoryId } from "../canonical_ids.ts";
import { computeAgeOfMoney } from "../repos/age_of_money.ts";
import type { Standing } from "../repos/standing.ts";

function makeApp() {
  const sqlite = memoryDatabase();
  const db: Db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const config = {
    timezone: "Asia/Kolkata",
    defaultCurrency: "INR",
    ai: { enabled: false },
    rateLimit: { aiPerMinute: 0 },
  } as unknown as AppConfig;
  return { app: createApp({ db, config }), db };
}

type App = ReturnType<typeof makeApp>["app"];

async function get<T>(app: App, path: string): Promise<T> {
  const res = await app.request(path);
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}

async function post(app: App, path: string, body: unknown) {
  const res = await app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status).toBe(200);
}

beforeEach(() => {
  vi.useFakeTimers();
  // No salary day is set, so the household month is the calendar month and the next salary is 2026-11-01.
  vi.setSystemTime(new Date("2026-10-16T06:00:00Z"));
});
afterEach(() => vi.useRealTimers());

const row = { origin: "manual", cleared: true } as const;

/** By hand: cash 48,900, cards owe 7,100 so liquid 41,800, average spend 25,000 so runway 1.6, net (house in, archived card out) 5,40,800. */
function seed(db: Db) {
  db.insert(schema.accounts).values([
    { id: "bank", name: "Bank", kind: "checking", openingBalanceCents: 100_000_00 },
    // Statement 2026-10-05, due 2026-10-25, unpaid: before the salary.
    { id: "card", name: "Card", kind: "credit_card", statementDay: 5, paymentDueDay: 25, sortOrder: 1 },
    { id: "card2", name: "Card two", kind: "credit_card", statementDay: 5, paymentDueDay: 25, sortOrder: 2,
      openingBalanceCents: -2_000_00 },
    // Statement 2026-09-20, due 2026-10-10, unpaid: overdue.
    { id: "late", name: "Late card", kind: "credit_card", statementDay: 20, paymentDueDay: 10, sortOrder: 2,
      openingBalanceCents: -700_00 },
    // Statement 2026-10-01 is paid, so its next bill is due 2026-11-20: after the salary.
    { id: "card3", name: "Paid card", kind: "credit_card", statementDay: 1, paymentDueDay: 20, sortOrder: 3 },
    { id: "travel", name: "Travel card", kind: "credit_card", statementDay: 5, paymentDueDay: 25, sortOrder: 4,
      onBudget: false, openingBalanceCents: -1_000_00 },
    { id: "bare", name: "No billing days", kind: "credit_card", sortOrder: 5, openingBalanceCents: -900_00 },
    { id: "old", name: "Old card", kind: "credit_card", statementDay: 5, paymentDueDay: 25, sortOrder: 6,
      onBudget: false, archived: true, openingBalanceCents: -300_00 },
    { id: "house", name: "House", kind: "asset", onBudget: false, sortOrder: 7, openingBalanceCents: 5_00_000_00 },
  ]).run();
  db.insert(schema.categoryGroups).values([
    { id: "g", name: "Needs", isIncome: false, sortOrder: 0 },
    { id: "inc", name: "Income", isIncome: true, sortOrder: 1 },
  ]).run();
  db.insert(schema.categories).values([
    { id: "food", groupId: "g", name: "Food", sortOrder: 0 },
    { id: "rent", groupId: "g", name: "Rent", sortOrder: 1 },
    { id: "salary", groupId: "inc", name: "Salary", sortOrder: 0 },
  ]).run();
  db.insert(schema.transactions).values([
    { ...row, id: "aug", accountId: "bank", categoryId: "food", amountCents: -20_000_00, date: "2026-08-10" },
    { ...row, id: "sep", accountId: "bank", categoryId: "food", amountCents: -30_000_00, date: "2026-09-10" },
    { ...row, id: "c3-spend", accountId: "card3", categoryId: "food", amountCents: -1_000_00, date: "2026-10-02" },
    { ...row, id: "c3-pay-bank", accountId: "bank", amountCents: -1_000_00, date: "2026-10-03",
      transferGroupId: "pay3", transferAccountId: "card3" },
    { ...row, id: "c3-pay-card", accountId: "card3", amountCents: 1_000_00, date: "2026-10-03",
      transferGroupId: "pay3", transferAccountId: "bank" },
    { ...row, id: "card-spend", accountId: "card", categoryId: "food", amountCents: -3_000_00, date: "2026-10-08" },
    { ...row, id: "c3-later", accountId: "card3", categoryId: "food", amountCents: -500_00, date: "2026-10-10" },
    // Uncategorised spending still counts.
    { ...row, id: "uncat", accountId: "bank", amountCents: -100_00, date: "2026-10-12" },
  ]).run();
  db.insert(schema.smsCaptures).values({ id: "cap", sender: "BANK", body: "Rs 50 spent", receivedAt: 1, sourceRef: "cap", status: "pending" }).run();
}

test("GET /standing answers every section from server figures", async () => {
  const { app, db } = makeApp();
  seed(db);
  await post(app, "/api/v1/budget/assign", { categoryId: "rent", month: "2026-10", assignedCents: 4_000_00 });
  const res = await app.request("/api/v1/budget/targets/rent", {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ month: "2026-10", target: { kind: "monthly", behavior: "set_aside", amountCents: 10_000_00, dueDay: null } }),
  });
  expect(res.status).toBe(200);

  const standing = await get<Standing & { currencyCode: string }>(app, "/api/v1/standing");
  const plan = await get<{ readyToAssign: number; underfundedCents: number; totals: { spendingCents: number } }>(app, "/api/v1/budget/plan");

  expect(standing).toMatchObject({ currencyCode: "INR", month: "2026-10", today: "2026-10-16", nextSalaryDate: "2026-11-01" });
  // 48,900 cash minus Available (rent 4,000, food -4,500, paid card -1,000) minus 4,500 unfunded credit overspending.
  expect(standing.readyToAssign).toEqual({ cents: 45_900_00, state: "unassigned" });
  expect(plan.readyToAssign).toBe(45_900_00);
  // Only rent holds money; food is overspent and the paid card's envelope is a card payment.
  expect(standing.spending).toEqual({ spentCents: plan.totals.spendingCents, leftCents: 4_000_00 });

  // Food spent 4,500 on cards unassigned; the paid card's 1,000 payment had no funded spend, so its envelope is overspent.
  expect(standing.actions.overspent).toEqual({
    cents: 5_500_00,
    categories: [
      { categoryId: "food", name: "Food", availableCents: -4_500_00 },
      { categoryId: expect.any(String), name: "Paid card", availableCents: -1_000_00 },
    ],
  });
  expect(standing.actions.underfunded).toEqual({ count: 1, cents: plan.underfundedCents });
  expect(plan.underfundedCents).toBe(6_000_00);

  // Unfunded card spend covers no bill; off-budget, paid, dayless and archived cards are out; overdue beats short; Card's 3,000 is next month's bill.
  expect(standing.actions.cardBills).toEqual([
    { accountId: "late", name: "Late card", dueDate: "2026-10-10", owedCents: 700_00, envelopeAvailableCents: 0, shortCents: 700_00, state: "overdue" },
    { accountId: "card2", name: "Card two", dueDate: "2026-10-25", owedCents: 2_000_00, envelopeAvailableCents: 0, shortCents: 2_000_00, state: "short" },
    { accountId: "travel", name: "Travel card", dueDate: "2026-10-25", owedCents: 1_000_00, envelopeAvailableCents: null, shortCents: 1_000_00, state: "not_in_plan" },
  ]);
  expect(standing.actions).not.toHaveProperty("review");

  expect(standing.runway).toEqual({
    months: 1.6, averageMonthlySpendingCents: 25_000_00, basisMonths: 2, ageOfMoneyDays: computeAgeOfMoney(db, "2026-10-16").days,
  });
  expect(standing.netPosition).toEqual({ assetsCents: 5_48_900_00, debtsCents: 8_100_00, netCents: 5_40_800_00 });
  const position = await get<{ assetsCents: number; debtsCents: number; netCents: number }>(app, "/api/v1/net-position");
  expect(standing.netPosition).toEqual({ assetsCents: position.assetsCents, debtsCents: position.debtsCents, netCents: position.netCents });

  // Money in Card two's payment envelope covers its bill.
  await post(app, "/api/v1/budget/assign", { categoryId: canonicalCreditCardPaymentCategoryId("card2"), month: "2026-10", assignedCents: 2_000_00 });
  const funded = await get<Standing>(app, "/api/v1/standing");
  expect(funded.actions.cardBills.find((bill) => bill.accountId === "card2")).toMatchObject({
    envelopeAvailableCents: 2_000_00, shortCents: 0, state: "covered",
  });
  // Money for a card bill is already spent, so it is not left to spend.
  expect(funded.spending.leftCents).toBe(4_000_00);
});

test("runway leaves out an on-budget loan and an archived account", async () => {
  const { app, db } = makeApp();
  seed(db);
  db.insert(schema.accounts).values([
    { id: "carloan", name: "Car loan", kind: "loan", openingBalanceCents: -3_00_000_00 },
    { id: "closed", name: "Closed savings", kind: "savings", archived: true, openingBalanceCents: 10_000_00 },
  ]).run();
  const standing = await get<Standing>(app, "/api/v1/standing");
  expect(standing.runway.months).toBe(1.6);
});

test("GET /standing on an empty ledger reports no runway and an over-assigned plan", async () => {
  const { app, db } = makeApp();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Needs", isIncome: false, sortOrder: 0 }).run();
  db.insert(schema.categories).values({ id: "rent", groupId: "g", name: "Rent", sortOrder: 0 }).run();
  await post(app, "/api/v1/budget/assign", { categoryId: "rent", month: "2026-10", assignedCents: 1_000_00 });

  const standing = await get<Standing>(app, "/api/v1/standing");
  expect(standing.readyToAssign).toEqual({ cents: -1_000_00, state: "over_assigned" });
  expect(standing.actions).toEqual({
    overspent: { cents: 0, categories: [] },
    underfunded: { count: 0, cents: 0 },
    cardBills: [],
    bankMessages: { count: 0 },
  });
  expect(standing.runway).toEqual({ months: null, averageMonthlySpendingCents: null, basisMonths: 0, ageOfMoneyDays: null });
  expect(standing.netPosition).toEqual({ assetsCents: 0, debtsCents: 0, netCents: 0 });
});

test("GET /standing counts the bank messages the server could not book", async () => {
  const { app, db } = makeApp();
  const capture = (id: string, status: schema.CaptureStatus) =>
    ({ id, sender: "AX-HDFCBK", body: `message ${id}`, receivedAt: 1, sourceRef: `ref-${id}`, status });
  db.insert(schema.smsCaptures).values([
    capture("pending", "pending"), capture("unreadable", "unreadable"),
    capture("confirmed", "confirmed"), capture("linked", "linked"),
  ]).run();

  const standing = await get<Standing>(app, "/api/v1/standing");
  expect(standing.actions.bankMessages).toEqual({ count: 2 });
});

test("GET /standing says capture was never set up when no bank message ever arrived", async () => {
  const { app } = makeApp();
  const standing = await get<Standing>(app, "/api/v1/standing");
  expect(standing.capture).toEqual({ lastReceivedAt: null, daysSince: null, state: "never" });
});

test("GET /standing counts days since the last bank message in the household's timezone", async () => {
  // Today is 2026-10-16 in Asia/Kolkata. 2026-10-13T19:00Z is 00:30 on the 14th there; 18:00Z is 23:30 on the 13th.
  const at = (iso: string) => new Date(iso).getTime();
  const capture = (id: string, receivedAt: number) =>
    ({ id, sender: "AX-HDFCBK", body: `message ${id}`, receivedAt, sourceRef: `ref-${id}`, status: "confirmed" as const });

  const recent = makeApp();
  recent.db.insert(schema.smsCaptures).values([capture("old", at("2026-10-01T05:00:00Z")), capture("new", at("2026-10-13T19:00:00Z"))]).run();
  expect((await get<Standing>(recent.app, "/api/v1/standing")).capture)
    .toEqual({ lastReceivedAt: at("2026-10-13T19:00:00Z"), daysSince: 2, state: "active" });

  const quiet = makeApp();
  quiet.db.insert(schema.smsCaptures).values(capture("late", at("2026-10-13T18:00:00Z"))).run();
  expect((await get<Standing>(quiet.app, "/api/v1/standing")).capture)
    .toEqual({ lastReceivedAt: at("2026-10-13T18:00:00Z"), daysSince: 3, state: "quiet" });
});

test("GET /standing reports the first-run steps from stored state", async () => {
  const { app, db } = makeApp();
  const empty = await get<Standing>(app, "/api/v1/standing");
  expect(empty.setup).toEqual({ hasAccount: false, hasAssigned: false, hasTransaction: false });

  // An archived account does not count as set up.
  db.insert(schema.accounts).values({ id: "old", name: "Old", kind: "checking", archived: true }).run();
  expect((await get<Standing>(app, "/api/v1/standing")).setup.hasAccount).toBe(false);

  db.insert(schema.accounts).values({ id: "bank", name: "Bank", kind: "checking", openingBalanceCents: 1_000_00 }).run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Needs", isIncome: false, sortOrder: 0 }).run();
  db.insert(schema.categories).values({ id: "rent", groupId: "g", name: "Rent", sortOrder: 0 }).run();
  // A zero assignment is not money with a job.
  db.insert(schema.budgets).values({ categoryId: "rent", month: "2026-09", assignedCents: 0 }).run();
  expect((await get<Standing>(app, "/api/v1/standing")).setup).toEqual({ hasAccount: true, hasAssigned: false, hasTransaction: false });

  await post(app, "/api/v1/budget/assign", { categoryId: "rent", month: "2026-10", assignedCents: 500_00 });
  expect((await get<Standing>(app, "/api/v1/standing")).setup).toEqual({ hasAccount: true, hasAssigned: true, hasTransaction: false });

  db.insert(schema.transactions).values(
    { ...row, id: "a", accountId: "bank", categoryId: "rent", amountCents: -100_00, date: "2026-10-01" },
  ).run();
  expect((await get<Standing>(app, "/api/v1/standing")).setup).toEqual({ hasAccount: true, hasAssigned: true, hasTransaction: true });
});

test("GET /standing refuses query parameters", async () => {
  const { app } = makeApp();
  expect((await app.request("/api/v1/standing?month=2026-10")).status).toBe(400);
});
