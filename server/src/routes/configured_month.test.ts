import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { createApp } from "../app.ts";
import { loadConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase, seedPlanCurrency } from "../db/test_database.ts";
import { monthContaining, monthKeySql, monthWindow } from "../month.ts";
import { canonicalCreditCardPaymentCategoryId } from "../canonical_ids.ts";
import { periodFlows } from "../repos/overview.ts";
import { buildStatementInsights } from "../statements/insights.ts";
import { addDays, todayInTimezone } from "../time.ts";
import { budgetPlanResponse, registerTotals } from "./_responses.ts";
import { monthResponse } from "./month.ts";
import { overviewPeriodResponse } from "./overview.ts";

const at = 1_700_000_000_000;
afterEach(() => vi.useRealTimers());
function fixture() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-05T00:01:00Z"));
  const db = drizzle(memoryDatabase(), { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  seedPlanCurrency(db, "INR", 2);
  const config = { ...loadConfig(), requireAuth: false, timezone: "Asia/Kolkata" };
  const app = createApp({ db, config });
  db.insert(schema.accounts).values({ id: "cash", name: "Cash", onBudget: true, openingBalanceCents: 100000, createdAt: at }).run();
  db.insert(schema.categoryGroups).values([{ id: "expenses", name: "Expenses" }, { id: "income", name: "Income", isIncome: true }]).run();
  db.insert(schema.categories).values([{ id: "food", name: "Food", groupId: "expenses" }, { id: "salary", name: "Salary", groupId: "income" }]).run();
  const row = (id: string, date: string, amountCents: number, extra: Partial<typeof schema.transactions.$inferInsert> = {}) =>
    db.insert(schema.transactions).values({ id, date, amountCents, accountId: "cash", categoryId: "food", createdAt: at, updatedAt: at, ...extra }).run();
  const json = async (path: string) => {
    const response = await app.request(`/api/v1/${path}`);
    expect(response.status, path).toBe(200);
    return response.json();
  };
  const plan = async (month?: string) => budgetPlanResponse.parse(await json(`budget/plan${month ? `?month=${month}` : ""}`));
  const setDay = async (salaryDay: number) => {
    const response = await app.request("/api/v1/settings/salary-day", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ salaryDay }) });
    expect(response.status).toBe(200);
  };
  const assign = (month: string, categoryId: string, assignedCents: number) => db.insert(schema.budgets).values({ month, categoryId, assignedCents }).run();
  return { db, app, row, json, plan, setDay, assign };
}
const historySchema = z.array(z.object({ month: z.string(), startDate: z.string(), endDate: z.string(), incomeCents: z.number(), refundsCents: z.number(), spendingCents: z.number() }));
const category = (plan: z.infer<typeof budgetPlanResponse>, id: string) => {
  const row = plan.groups.flatMap((group) => group.categories).find((entry) => entry.categoryId === id);
  if (!row) throw new Error(`Missing category ${id}`);
  return row;
};

test("configured windows preserve source rows and reproduce calendar figures when restored", async () => {
  const f = fixture();
  f.assign("2026-08", "food", 10000); f.assign("2026-09", "food", 20000);
  for (const [id, date, cents] of [["a", "2026-08-25", -1000], ["b", "2026-08-26", -2000], ["c", "2026-09-05", 500], ["d", "2026-09-25", -3000], ["e", "2026-09-26", -4000], ["f", "2026-10-05", -6000]] satisfies Array<[string, string, number]>) f.row(id, date, cents);
  f.row("income", "2026-09-01", 50000, { categoryId: "salary" });
  f.row("adjustment", "2026-09-12", 7000, { origin: "reconcile" });
  const before = JSON.stringify({ budgets: f.db.select().from(schema.budgets).all(), transactions: f.db.select().from(schema.transactions).all() });
  for (const [day, augustActivity, augustAvailable, augustRta, septemberActivity, septemberAvailable, septemberRta] of [
    // Ready to Assign counts cash through the plan month's end only.
    [1, -3000, 7000, 90000, -6500, 20500, 127000],
    [26, -4500, 5500, 146000, -10000, 15500, 126000],
    [1, -3000, 7000, 90000, -6500, 20500, 127000],
  ] satisfies Array<[number, number, number, number, number, number, number]>) {
    if (day === undefined) throw new Error("Missing day");
    await f.setDay(day);
    const august = await f.plan("2026-08"), september = await f.plan("2026-09");
    expect(category(august, "food")).toMatchObject({ activityCents: augustActivity, availableCents: augustAvailable });
    expect(category(september, "food")).toMatchObject({ activityCents: septemberActivity, availableCents: septemberAvailable });
    expect([august.readyToAssign, september.readyToAssign]).toEqual([augustRta, septemberRta]);
    expect(category(september, "food").availableCents).toBe(category(august, "food").availableCents + 20000 + category(september, "food").activityCents);
    const history = historySchema.parse(await f.json("reports/history?months=2&endMonth=2026-09"));
    expect(history.map((entry) => entry.spendingCents)).toEqual([-augustActivity, -septemberActivity]);
    const first = monthWindow("2026-08", day), last = monthWindow("2026-09", day);
    expect(history.reduce((sum, entry) => sum + entry.spendingCents, 0)).toBe(periodFlows(f.db, first.startDate, last.endDate).flows.spendingCents);
    expect(category(september, "food").availableCents - 30000).toBe(category(august, "food").activityCents + category(september, "food").activityCents);
    vi.setSystemTime(new Date("2026-10-09T00:01:00Z"));
    const overview = z.object({ period: overviewPeriodResponse, flows: z.object({ spendingCents: z.number() }) }).parse(await f.json(`overview?asOf=${first.endDate}`));
    expect(overview.flows.spendingCents).toBe(-augustActivity);
    expect(JSON.stringify({ budgets: f.db.select().from(schema.budgets).all(), transactions: f.db.select().from(schema.transactions).all() })).toBe(before);
  }
});

test("card and standard envelopes obey carry identity across spend and payment boundary days", async () => {
  const f = fixture();
  f.db.insert(schema.accounts).values({ id: "card", name: "Card", kind: "credit_card", onBudget: true, createdAt: at }).run();
  await f.plan("2026-08");
  const paymentId = canonicalCreditCardPaymentCategoryId("card");
  f.assign("2026-08", "food", 10000); f.assign("2026-09", "food", 20000);
  f.assign("2026-08", paymentId, 1000); f.assign("2026-09", paymentId, 2000);
  f.row("pre-fresh", "2026-08-25", -9999, { accountId: "card" });
  for (const [suffix, date, spend, payment] of [["before", "2026-09-25", 3000, 700], ["on", "2026-09-26", 4000, 800]] satisfies Array<[string, string, number, number]>) {
    f.row(`spend-${suffix}`, date, -spend, { accountId: "card" });
    f.row(`cash-${suffix}`, date, -payment, { categoryId: null, transferGroupId: suffix, transferAccountId: "card" });
    f.row(`card-${suffix}`, date, payment, { accountId: "card", categoryId: null, transferGroupId: suffix, transferAccountId: "cash" });
  }
  f.row("boundary-refund", "2026-09-25", 500, { accountId: "card" });
  f.row("card-adjustment", "2026-09-26", -7000, { accountId: "card", origin: "reconcile" });
  await f.setDay(26);
  const prior = await f.plan("2026-08"), current = await f.plan("2026-09");
  for (const id of ["food", paymentId]) {
    const a = category(prior, id), b = category(current, id);
    expect(b.availableCents).toBe(a.availableCents + b.assignedCents + b.activityCents);
    expect(b.availableCents - a.assignedCents - b.assignedCents).toBe(a.activityCents + b.activityCents);
  }
  expect([category(prior, paymentId).activityCents, category(current, paymentId).activityCents]).toEqual([1800, 3200]);
  for (const due of ["2026-09-25", "2026-09-26"]) {
    const insight = buildStatementInsights(f.db, { accountId: "card", lines: [], acknowledgedLedgerOnlyIds: [], statementTotalCents: 10000, paymentDueDate: due, targetMonths: 3, historyMonths: 3, essentialCategoryIds: [], liquidAccountIds: [], asOf: "2026-09-05" });
    expect(insight.ready).toBe(true);
    if (!insight.ready || !insight.upcomingDue.available) throw new Error("Funding unavailable");
    expect(insight.upcomingDue.availableCents).toBe(category(due.endsWith("25") ? prior : current, paymentId).availableCents);
    expect(insight.upcomingDue.paymentDueDate).toBe(due);
    expect(insight.upcomingDue.statementTotalCents).toBe(10000);
    expect(insight.upcomingDue.daysRemaining).toBe(due.endsWith("25") ? 20 : 21);
  }
  await f.setDay(1);
  const calendarPlan = await f.plan("2026-09");
  for (const due of ["2026-09-25", "2026-09-26"]) {
    const insight = buildStatementInsights(f.db, { accountId: "card", lines: [], acknowledgedLedgerOnlyIds: [], statementTotalCents: 10000, paymentDueDate: due, targetMonths: 3, historyMonths: 3, essentialCategoryIds: [], liquidAccountIds: [], asOf: "2026-09-05" });
    if (!insight.ready || !insight.upcomingDue.available) throw new Error("Funding unavailable");
    expect(insight.upcomingDue.availableCents).toBe(category(calendarPlan, paymentId).availableCents);
    expect(insight.upcomingDue.paymentDueDate).toBe(due);
    expect(insight.upcomingDue.statementTotalCents).toBe(10000);
    expect(insight.upcomingDue.daysRemaining).toBe(due.endsWith("25") ? 20 : 21);
  }
});

test("before the anchor all default readers choose the same month", async () => {
  const f = fixture(); await f.setDay(26);
  const resolved = monthResponse.parse(await f.json("month"));
  expect(resolved).toMatchObject({ month: "2026-08", startDate: "2026-08-26", endDate: "2026-09-25" });
  expect(await f.plan()).toMatchObject({ month: "2026-08", period: { startDate: resolved.startDate, endDate: resolved.endDate } });
  const periodReader = z.object({ period: overviewPeriodResponse });
  for (const path of ["overview", "reports/pace"]) {
    const a = periodReader.parse(await f.json(path)), b = periodReader.parse(await f.json(`${path}?period=month`));
    expect(a.period).toMatchObject({ kind: "month", month: "2026-08", startDate: resolved.startDate, cycleEnd: resolved.endDate });
    expect(b.period).toEqual(a.period);
  }
  const bounds = { month: "2026-08", startDate: resolved.startDate, endDate: resolved.endDate };
  expect(historySchema.parse(await f.json("reports/history?months=1"))[0]).toMatchObject(bounds);
  const coverage = z.object({ toMonth: z.string(), months: z.array(z.object({ month: z.string(), startDate: z.string(), endDate: z.string(), statementRows: z.number() })) })
    .parse(await f.json("import/coverage?accountId=cash"));
  expect(coverage.toMonth).toBe("2026-08");
  // An empty bucket still names its window; firstDate and lastDate only describe evidence.
  expect(coverage.months.at(-1)).toMatchObject({ ...bounds, statementRows: 0 });
});

test.each([1, 26, 28])("SQL buckets match date resolver on day %s including leap and year boundaries", async (day) => {
  const f = fixture(); await f.setDay(day);
  for (const month of ["2024-02", "2026-02", "2026-12", "2027-01"]) {
    const anchor = `${month}-${String(day).padStart(2, "0")}`;
    for (const offset of [-1, 0, 1]) {
      const date = addDays(anchor, offset), id = `${month}-${offset}`;
      f.row(id, date, -100);
      const key = f.db.select({ key: monthKeySql(schema.transactions.date, day) }).from(schema.transactions).where(eq(schema.transactions.id, id)).get()?.key;
      expect(key).toBe(monthContaining(date, day));
    }
  }
  expect(todayInTimezone("Pacific/Honolulu")).toBe("2026-09-04");
  const midnight = new Date("2026-09-25T20:00:00Z");
  expect(monthContaining(todayInTimezone("Asia/Kolkata", midnight), 26)).toBe("2026-09");
  expect(monthContaining(todayInTimezone("Pacific/Honolulu", midnight), 26)).toBe("2026-08");
  const totals = registerTotals.parse(z.object({ totals: registerTotals }).parse(await f.json("transactions/search?startDate=2024-01-01&endDate=2027-02-28&totals=register&filterGrouping=month")).totals);
  for (const bucket of totals.groupNets) {
    expect({ month: bucket.key, startDate: bucket.startDate, endDate: bucket.endDate }).toEqual(monthWindow(bucket.key, day));
    const actual = f.db.select({ cents: sql<number>`sum(${schema.transactions.amountCents})` }).from(schema.transactions).where(and(sql`${schema.transactions.date} >= ${bucket.startDate}`, sql`${schema.transactions.date} <= ${bucket.endDate}`)).get()?.cents;
    expect(bucket.netCents).toBe(actual);
  }
});
