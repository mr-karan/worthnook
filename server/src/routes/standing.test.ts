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
  // 2026-10-16 in the household's timezone. The salary day is unset, so the
  // household month is the calendar month and the next salary is 2026-11-01.
  vi.setSystemTime(new Date("2026-10-16T06:00:00Z"));
});
afterEach(() => vi.useRealTimers());

const row = { origin: "manual", cleared: true } as const;

/** A household mid-month. Figures by hand:
 *  bank 1,00,000 − 20,000 (Aug) − 30,000 (Sep) − 1,000 (card payment) − 100 = 48,900
 *  on-budget cards owe 3,000 + 2,000 + 500 + 700 + 900 = 7,100, so liquid cash is 41,800.
 *  Spending: Aug 20,000, Sep 30,000, so the average is 25,000 and runway 1.6.
 *  Net position adds the house (5,00,000) and the off-budget travel card's 1,000
 *  of debt, and leaves out the archived card: 5,48,900 − 8,100 = 5,40,800. */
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
  const plan = await get<{ readyToAssign: number; underfundedCents: number }>(app, "/api/v1/budget/plan");

  expect(standing).toMatchObject({ currencyCode: "INR", month: "2026-10", today: "2026-10-16", nextSalaryDate: "2026-11-01" });
  // Ready to Assign is the plan's own figure, from cash only: 48,900 cash,
  // minus Available (rent 4,000, food -4,500, paid card envelope -1,000),
  // minus the 4,500 of credit overspending that no envelope funded.
  expect(standing.readyToAssign).toEqual({ cents: 45_900_00, state: "unassigned" });
  expect(plan.readyToAssign).toBe(45_900_00);

  // Food spent 4,500 on cards with nothing assigned. The paid card's 1,000
  // payment had no funded spend behind it, so its payment envelope is overspent.
  expect(standing.actions.overspent).toEqual({
    cents: 5_500_00,
    categories: [
      { categoryId: "food", name: "Food", availableCents: -4_500_00 },
      { categoryId: expect.any(String), name: "Paid card", availableCents: -1_000_00 },
    ],
  });
  expect(standing.actions.underfunded).toEqual({ count: 1, cents: plan.underfundedCents });
  expect(plan.underfundedCents).toBe(6_000_00);

  // Unfunded card spend is credit overspending and never reaches the payment envelope, so no on-budget bill is covered.
  // Left out: off-budget, paid, billing-day-less and archived cards. Overdue wins over short. Card's 3,000 came after its
  // 5 October statement, so it is next month's bill, after payday.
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
  });
  expect(standing.runway).toEqual({ months: null, averageMonthlySpendingCents: null, basisMonths: 0, ageOfMoneyDays: null });
  expect(standing.netPosition).toEqual({ assetsCents: 0, debtsCents: 0, netCents: 0 });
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
