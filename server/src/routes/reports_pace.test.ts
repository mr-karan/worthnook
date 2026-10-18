import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { paceResponse } from "./reports_pace.ts";
import { memoryDatabase } from "../db/test_database.ts";

function makeApp() {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const config = {
    ai: { enabled: false }, rateLimit: { aiPerMinute: 0 }, timezone: "UTC", defaultCurrency: "INR",
  } as unknown as AppConfig;
  db.insert(schema.accounts).values([{ id: "a1", name: "Checking" }, { id: "a2", name: "Savings" }]).run();
  db.insert(schema.categoryGroups).values([
    { id: "g1", name: "Needs" }, { id: "g2", name: "Earnings", isIncome: true },
  ]).run();
  db.insert(schema.categories).values([
    { id: "food", name: "Food", groupId: "g1" }, { id: "salary", name: "Salary", groupId: "g2" },
  ]).run();
  return { app: createApp({ db, config }), db };
}

type Seeded = ReturnType<typeof makeApp>;

/** June holds every shape that must NOT count as plain spending. */
function seedJune(db: Seeded["db"]) {
  db.insert(schema.transactions).values([
    { id: "spend", accountId: "a1", amountCents: -10_000_00, date: "2026-06-03", categoryId: "food" },
    { id: "refund", accountId: "a1", amountCents: 2_000_00, date: "2026-06-10", categoryId: "food" },
    { id: "transfer-out", accountId: "a1", amountCents: -5_000_00, date: "2026-06-12", transferGroupId: "tg", transferAccountId: "a2" },
    { id: "transfer-in", accountId: "a2", amountCents: 5_000_00, date: "2026-06-12", transferGroupId: "tg", transferAccountId: "a1" },
    { id: "income", accountId: "a1", amountCents: 50_000_00, date: "2026-06-01", categoryId: "salary" },
    { id: "reconcile", accountId: "a1", amountCents: -77_00, date: "2026-06-15", origin: "reconcile" },
    { id: "late", accountId: "a1", amountCents: -400_00, date: "2026-06-18", categoryId: "food" },
    // After asOf: the current line must stop before it.
    { id: "after", accountId: "a1", amountCents: -900_00, date: "2026-06-24", categoryId: "food" },
  ]).run();
}

async function pace(app: Seeded["app"], query: string) {
  const response = await app.request(`/api/v1/reports/pace?${query}`);
  expect(response.status, query).toBe(200);
  return paceResponse.parse(await response.json());
}

test.each(["month"] as const)("the %s pace line ends on the hero's net spending, to the cent", async (kind) => {
  const { app, db } = makeApp();
  seedJune(db);
  const body = await pace(app, `period=${kind}&asOf=2026-06-20`);
  const overview = await (await app.request(`/api/v1/overview?period=${kind}&asOf=2026-06-20`)).json() as {
    period: { startDate: string; endDate: string; cycleEnd: string }; flows: { spendingCents: number };
  };
  expect(body.period).toMatchObject(overview.period);
  expect(body.days[0]?.date).toBe(overview.period.startDate);
  expect(body.days.at(-1)?.date).toBe(overview.period.cycleEnd);

  // Gross 10,400 less the 2,000 refund; the transfer, income and
  // reconciliation adjustment add nothing.
  expect(overview.flows.spendingCents).toBe(8_400_00);
  const last = body.days.find((day) => day.date === "2026-06-20");
  expect(last?.currentCents).toBe(overview.flows.spendingCents);
  expect(body.latest.spentCents).toBe(overview.flows.spendingCents);
  expect(body.latest.day).toBe(last?.day);
  // Not yet happened, so not drawn, even though a later row exists.
  expect(body.days.filter((day) => day.date > "2026-06-20").every((day) => day.currentCents === null)).toBe(true);
  const byDate = new Map(body.days.map((day) => [day.date, day.currentCents]));
  expect(byDate.get("2026-06-09")).toBe(10_000_00);
  expect(byDate.get("2026-06-10")).toBe(8_000_00);
});

test("previous and median lines skip periods with no evidence and stop where a period is shorter", async () => {
  const { app, db } = makeApp();
  seedJune(db);
  db.insert(schema.transactions).values([
    { id: "may-1", accountId: "a1", amountCents: -1_000_00, date: "2026-05-03", categoryId: "food" },
    { id: "may-2", accountId: "a1", amountCents: -500_00, date: "2026-05-30", categoryId: "food" },
    { id: "apr", accountId: "a1", amountCents: -3_000_00, date: "2026-04-01", categoryId: "food" },
    { id: "mar", accountId: "a1", amountCents: -200_00, date: "2026-03-15", categoryId: "food" },
    { id: "feb", accountId: "a1", amountCents: -800_00, date: "2026-02-10", categoryId: "food" },
    // Seven periods back: outside the median window.
    { id: "nov", accountId: "a1", amountCents: -99_000_00, date: "2025-11-05", categoryId: "food" },
  ]).run();
  const body = await pace(app, "period=month&asOf=2026-06-20");
  const day = (index: number) => body.days[index - 1];

  expect(body.days).toHaveLength(30);
  expect(body.previous).toEqual({ startDate: "2026-05-01", endDate: "2026-05-31" });
  expect(day(2)?.previousCents).toBe(0);
  expect(day(3)?.previousCents).toBe(1_000_00);
  expect(day(30)?.previousCents).toBe(1_500_00);

  expect(body.medianPeriodCount).toBe(4);
  expect(day(1)?.medianCents).toBe(0);
  expect(day(3)?.medianCents).toBe(500_00);
  expect(day(15)?.medianCents).toBe(900_00);
  // February has no day 29 or 30, so it drops out of those medians.
  expect(day(29)?.medianCents).toBe(1_000_00);
  expect(day(30)?.medianCents).toBe(1_500_00);

  expect(body.latest).toEqual({ day: 20, spentCents: 8_400_00, usualCents: 900_00, deltaCents: 7_500_00 });
});

test("a period with no history has no comparison lines", async () => {
  const { app, db } = makeApp();
  seedJune(db);
  const body = await pace(app, "period=month&asOf=2026-06-20");
  expect(body.previous).toBeNull();
  expect(body.medianPeriodCount).toBe(0);
  expect(body.days.every((day) => day.previousCents === null && day.medianCents === null)).toBe(true);
  expect(body.latest).toMatchObject({ usualCents: null, deltaCents: null });
});

test("pace refuses a future asOf and unknown query keys", async () => {
  const { app } = makeApp();
  expect((await app.request("/api/v1/reports/pace?asOf=2999-01-01")).status).toBe(400);
  const unknown = await app.request("/api/v1/reports/pace?period=month&months=6");
  expect(unknown.status).toBe(400);
  expect(await unknown.json()).toMatchObject({ code: "validation_failed" });
  expect((await app.request("/api/v1/reports/pace?period=week")).status).toBe(400);
});

test("period has one value: the old cycle alias is refused on Overview and pace", async () => {
  const { app } = makeApp();
  for (const path of ["/api/v1/overview?period=cycle", "/api/v1/reports/pace?period=cycle"]) {
    const response = await app.request(path);
    expect(response.status, path).toBe(400);
    expect(await response.json()).toMatchObject({ code: "validation_failed" });
  }
  const overview = await (await app.request("/api/v1/overview")).json() as { period: { kind: string } };
  expect(overview.period.kind).toBe("month");
});
