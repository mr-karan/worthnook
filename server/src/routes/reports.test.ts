import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test, vi } from "vitest";

import { createApp } from "../app.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase, migratedTestDb } from "../db/test_database.ts";
import { testApp, testConfig } from "../test_support.ts";

const makeApp = () => testApp();

test("reports reject invalid ranges while internal database errors stay 500", async () => {
  const { app } = makeApp();
  const badDate = await app.request("/api/v1/reports/period?startDate=2026-02-30&endDate=2026-03-01");
  expect(badDate.status).toBe(400);
  expect(await badDate.json()).toMatchObject({ code: "invalid_period" });
  const badMonth = await app.request("/api/v1/reports/history?endMonth=2026-13");
  expect(badMonth.status).toBe(400);
  expect(await badMonth.json()).toMatchObject({ code: "validation_failed" });

  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const broken = createApp({ db, config: testConfig() });
  sqlite.close();
  for (const path of [
    "/api/v1/reports/period?startDate=2026-03-01&endDate=2026-03-02",
    "/api/v1/reports/history?months=1&endMonth=2026-03",
  ]) {
    const response = await broken.request(path);
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ code: "internal_error" });
  }
});
test("daily report windows share a 731-day cap", async () => {
  const { app } = makeApp();
  const capped = "startDate=2024-01-01&endDate=2025-12-31";
  const tooWide = "startDate=2024-01-01&endDate=2026-01-01";
  const within = await app.request(`/api/v1/reports/period?${capped}`);
  expect(within.status).toBe(200);
  expect((await within.json() as { days: unknown[] }).days).toHaveLength(731);

  const response = await app.request(`/api/v1/reports/period?${tooWide}`);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: "invalid_period" });
});

test("history defaults to household month at the IST boundary", async () => {
  const db = migratedTestDb();
  db.update(schema.settings).set({ timezone: "Asia/Kolkata" }).run();
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-09-30T19:00:00Z"));
    const response = await testApp({}, db).app.request("/api/v1/reports/history?months=1");
    expect(response.status).toBe(200);
    const history = await response.json() as Array<{ month: string }>;
    expect(history.map((row) => row.month)).toEqual(["2026-10"]);
  } finally {
    vi.useRealTimers();
  }
});

test("history returns requested calendar months", async () => {
  const { app } = makeApp();
  const response = await app.request("/api/v1/reports/history?months=3&endMonth=2026-06");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual([
    { month: "2026-04", startDate: "2026-04-01", endDate: "2026-04-30", investingCents: 0, incomeCents: 0, refundsCents: 0, spendingCents: 0 },
    { month: "2026-05", startDate: "2026-05-01", endDate: "2026-05-31", investingCents: 0, incomeCents: 0, refundsCents: 0, spendingCents: 0 },
    { month: "2026-06", startDate: "2026-06-01", endDate: "2026-06-30", investingCents: 0, incomeCents: 0, refundsCents: 0, spendingCents: 0 },
  ]);
});
