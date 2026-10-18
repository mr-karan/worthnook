import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";
import { overviewPeriodResponse } from "./overview.ts";
import { addDays } from "../time.ts";
import { monthResponse } from "./month.ts";

import { createApp } from "../app.ts";
import { insertUsers, issueKey, testWebAuth } from "../auth/test_users.ts";
import type { AppConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase, seedPlanCurrency } from "../db/test_database.ts";

function makeApp() {
  const db = drizzle(memoryDatabase(), { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  seedPlanCurrency(db, "INR", 2);
  insertUsers(db, [{ id: "p1", name: "Alex", username: "alex" }]);
  const web = testWebAuth(db);
  const config = {
    ai: { enabled: false }, rateLimit: { aiPerMinute: 0 }, defaultCurrency: "INR", currencyMinorDigits: 2,
    timezone: "Asia/Kolkata", requireAuth: true,
  } as unknown as AppConfig;
  return { app: createApp({ db, config, web }), web, db };
}

const json = { "content-type": "application/json" };

async function put(app: ReturnType<typeof makeApp>["app"], key: string, body: string) {
  return app.request("/api/v1/settings/salary-day", { method: "PUT", headers: { ...json, "x-api-key": key }, body });
}

test("unset households start on day one; a saved custom day controls the month", async () => {
  const { app, web } = makeApp();
  const key = await issueKey(web, "p1", ["read", "write"]);
  const headers = { "x-api-key": key };
  const read = await app.request("/api/v1/settings/salary-day", { headers });
  expect(read.status).toBe(200);
  expect(await read.json()).toEqual({ salaryDay: 1 });

  const before = await (await app.request("/api/v1/overview?asOf=2026-09-15", { headers })).json() as
    { period: { startDate: string; cycleEnd: string; salaryDay: number } };
  expect(before.period).toMatchObject({ salaryDay: 1, startDate: "2026-09-01", cycleEnd: "2026-09-30" });

  const set = await put(app, key, JSON.stringify({ salaryDay: 26 }));
  expect(set.status).toBe(200);
  expect(await set.json()).toEqual({ salaryDay: 26 });
  expect(await (await app.request("/api/v1/settings/salary-day", { headers })).json()).toEqual({ salaryDay: 26 });

  const after = await (await app.request("/api/v1/overview?asOf=2026-09-15", { headers })).json() as typeof before;
  expect(after.period).toMatchObject({ salaryDay: 26, startDate: "2026-08-26", cycleEnd: "2026-09-25" });

  expect((await put(app, key, JSON.stringify({ salaryDay: 28 }))).status).toBe(200);
  expect(await (await app.request("/api/v1/settings/salary-day", { headers })).json()).toEqual({ salaryDay: 28 });
});

test.each([
  ["zero", { salaryDay: 0 }],
  ["29", { salaryDay: 29 }],
  ["fraction", { salaryDay: 1.5 }],
  ["string", { salaryDay: "5" }],
  ["missing", {}],
  ["unknown key", { salaryDay: 5, staleField: 1 }],
])("salary day rejects %s with 400 and saves nothing", async (_name, body) => {
  const { app, web } = makeApp();
  const key = await issueKey(web, "p1", ["read", "write"]);
  const response = await put(app, key, JSON.stringify(body));
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: "validation_failed" });
  const read = await app.request("/api/v1/settings/salary-day", { headers: { "x-api-key": key } });
  expect(await read.json()).toEqual({ salaryDay: 1 });
});

test("salary day rejects unknown query keys", async () => {
  const { app, web } = makeApp();
  const key = await issueKey(web, "p1", ["read", "write"]);
  const query = await app.request("/api/v1/settings/salary-day?bogus=1", { headers: { "x-api-key": key } });
  expect(query.status).toBe(400);
});

test("a read-scope key reads the salary day but cannot change it", async () => {
  const { app, web } = makeApp();
  const key = await issueKey(web, "p1", ["read"]);
  expect((await app.request("/api/v1/settings/salary-day", { headers: { "x-api-key": key } })).status).toBe(200);
  const refused = await put(app, key, JSON.stringify({ salaryDay: 5 }));
  expect(refused.status).toBe(403);
  const writer = await issueKey(web, "p1", ["read", "write"]);
  const read = await app.request("/api/v1/settings/salary-day", { headers: { "x-api-key": writer } });
  expect(await read.json()).toEqual({ salaryDay: 1 });
});

test("preview is an authoritative read and never materializes the default or changes a saved day", async () => {
  const { app, web, db } = makeApp();
  const key = await issueKey(web, "p1", ["read"]);
  const headers = { "x-api-key": key };
  for (const startDay of [1, 26, 28]) {
    const response = await app.request(`/api/v1/month?startDay=${startDay}`, { headers });
    expect(response.status).toBe(200);
    const preview = monthResponse.parse(await response.json());
    expect(preview.startDay).toBe(startDay);
    expect(preview.startDate.slice(-2)).toBe(String(startDay).padStart(2, "0"));
    expect(preview.next.startDate).toBe(addDays(preview.endDate, 1));
    expect(preview.startDate <= preview.today && preview.today <= preview.endDate).toBe(true);
  }
  await app.request("/api/v1/settings/salary-day", { headers });
  await app.request("/api/v1/overview", { headers });
  expect(db.select().from(schema.settings).get()?.salaryDay).toBe(1);
  db.update(schema.settings).set({ salaryDay: 26 }).run();
  await app.request("/api/v1/month?startDay=1", { headers });
  expect(db.select().from(schema.settings).get()?.salaryDay).toBe(26);
});

test.each(["startDay=", "startDay=0", "startDay=29", "startDay=1.5", "startDay=no", "startDay=0x1a", "startDay=1e1", "startDay=%205", "startDay=1&endDay=25"])(
  "preview rejects invalid or unknown query %s", async (query) => {
    const { app, web } = makeApp();
    const key = await issueKey(web, "p1", ["read"]);
    expect((await app.request(`/api/v1/month?${query}`, { headers: { "x-api-key": key } })).status).toBe(400);
  },
);

test.each([1, 5, 26, 28])("a stored day %s survives reads and legacy period values are aliases", async (day) => {
  const { app, web, db } = makeApp();
  db.update(schema.settings).set({ salaryDay: day }).run();
  const key = await issueKey(web, "p1", ["read"]);
  const headers = { "x-api-key": key };
  const configured = await (await app.request("/api/v1/overview?asOf=2026-09-15", { headers })).json();
  const calendar = await (await app.request("/api/v1/overview?asOf=2026-09-15&period=month", { headers })).json();
  const readPeriod = (body: unknown) => {
    expect(body).toHaveProperty("period");
    if (typeof body !== "object" || body === null || !("period" in body)) throw new Error("Missing period");
    return overviewPeriodResponse.parse(body.period);
  };
  expect(readPeriod(configured).salaryDay).toBe(day);
  expect(readPeriod(calendar)).toEqual({ ...readPeriod(configured), kind: "month" });
  expect(db.select().from(schema.settings).get()?.salaryDay).toBe(day);
});

test("invalid JSON on save returns invalid_json and changes no settings", async () => {
  const { app, web, db } = makeApp();
  const key = await issueKey(web, "p1", ["read", "write"]);
  const response = await put(app, key, "{");
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: "invalid_json" });
  expect(db.select().from(schema.settings).get()?.salaryDay).toBe(1);
});

test("month resolver reads configured full dates for any key without changing settings", async () => {
  const { app, web, db } = makeApp();
  const key = await issueKey(web, "p1", ["read"]);
  const headers = { "x-api-key": key };
  const empty = monthResponse.parse(await (await app.request("/api/v1/month?month=2024-02", { headers })).json());
  expect(empty).toMatchObject({ month: "2024-02", startDay: 1, startDate: "2024-02-01", endDate: "2024-02-29", totalDays: 29 });
  expect(db.select().from(schema.settings).get()?.salaryDay).toBe(1);
  db.update(schema.settings).set({ salaryDay: 26 }).run();
  const custom = monthResponse.parse(await (await app.request("/api/v1/month?month=2026-08", { headers })).json());
  expect(custom).toMatchObject({ month: "2026-08", startDay: 26, startDate: "2026-08-26", endDate: "2026-09-25", previousMonth: "2026-07", nextMonth: "2026-09", totalDays: 31 });
  for (const query of ["month=2026-13", "month=0000-01", "month=no", "month=2026-08&endDay=25"]) {
    expect((await app.request(`/api/v1/month?${query}`, { headers })).status).toBe(400);
  }
});
