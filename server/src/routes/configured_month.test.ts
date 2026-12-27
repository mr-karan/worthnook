import { and, eq, sql } from "drizzle-orm";
import { afterEach, expect, test, vi } from "vitest";
import * as schema from "../db/schema.ts";
import { migratedTestDb } from "../db/test_database.ts";
import { monthContaining, monthKeySql, monthWindow } from "../month.ts";
import type { BudgetPlan } from "../repos/budget.ts";
import { addDays, todayInTimezone } from "../time.ts";
import { testApp } from "../test_support.ts";

type History = Array<{ month: string; startDate: string; endDate: string; incomeCents: number; refundsCents: number; spendingCents: number }>;
type Period = { period: { kind: string; month: string; startDate: string; cycleEnd: string } };

const at = 1_700_000_000_000;
afterEach(() => vi.useRealTimers());
function fixture() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-05T00:01:00Z"));
  const db = migratedTestDb();
  db.update(schema.settings).set({ timezone: "Asia/Kolkata" }).run();
  const { app } = testApp({}, db);
  db.insert(schema.accounts).values({ id: "cash", name: "Cash", openingBalanceCents: 100000, createdAt: at }).run();
  db.insert(schema.categoryGroups).values([{ id: "expenses", name: "Expenses" }, { id: "income", name: "Income", isIncome: true }]).run();
  db.insert(schema.categories).values([{ id: "food", name: "Food", groupId: "expenses" }, { id: "salary", name: "Salary", groupId: "income" }]).run();
  const row = (id: string, date: string, amountCents: number, extra: Partial<typeof schema.transactions.$inferInsert> = {}) =>
    db.insert(schema.transactions).values({ id, date, amountCents, accountId: "cash", categoryId: "food", createdAt: at, updatedAt: at, ...extra }).run();
  const json = async <T = any>(path: string): Promise<T> => {
    const response = await app.request(`/api/v1/${path}`);
    expect(response.status, path).toBe(200);
    return await response.json() as T;
  };
  const plan = async (month?: string) => json<BudgetPlan>(`budget/plan${month ? `?month=${month}` : ""}`);
  const setDay = async (salaryDay: number) => {
    const response = await app.request("/api/v1/settings", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ salaryDay }) });
    expect(response.status).toBe(200);
  };
  return { db, row, json, plan, setDay };
}
test("before the anchor all default readers choose the same month", async () => {
  const f = fixture(); await f.setDay(26);
  const resolved = await f.json<{ month: string; startDate: string; endDate: string }>("month");
  expect(resolved).toMatchObject({ month: "2026-08", startDate: "2026-08-26", endDate: "2026-09-25" });
  expect(await f.plan()).toMatchObject({ month: "2026-08", period: { startDate: resolved.startDate, endDate: resolved.endDate } });
  const a = await f.json<Period>("overview"), b = await f.json<Period>("overview?period=month");
  expect(a.period).toMatchObject({ kind: "month", month: "2026-08", startDate: resolved.startDate, cycleEnd: resolved.endDate });
  expect(b.period).toEqual(a.period);
  const bounds = { month: "2026-08", startDate: resolved.startDate, endDate: resolved.endDate };
  expect((await f.json<History>("reports/history?months=1"))[0]).toMatchObject(bounds);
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
  const { totals } = await f.json<{ totals: { groupNets: Array<{ key: string; netCents: number; startDate: string; endDate: string }> } }>(
    "transactions/search?startDate=2024-01-01&endDate=2027-02-28&totals=register&filterGrouping=month");
  for (const bucket of totals.groupNets) {
    expect({ month: bucket.key, startDate: bucket.startDate, endDate: bucket.endDate }).toEqual(monthWindow(bucket.key, day));
    const actual = f.db.select({ cents: sql<number>`sum(${schema.transactions.amountCents})` }).from(schema.transactions).where(and(sql`${schema.transactions.date} >= ${bucket.startDate}`, sql`${schema.transactions.date} <= ${bucket.endDate}`)).get()?.cents;
    expect(bucket.netCents).toBe(actual);
  }
});
