import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { beforeEach, expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase, seedPlanCurrency } from "../db/test_database.ts";

/**
 * Seeds a yen account whose native figures differ about 56x from their rupee value; every total
 * must carry the rupee figure.
 */

let db: Db;
let app: ReturnType<typeof createApp>;

// JPY has no minor digits: 1000 is one thousand yen. At 0.5662 INR per yen that
// is 566.20 rupees, 56 620 paise.
const YEN_SPEND = -1_000;
const PLAN_SPEND = -566_20;
const YEN_OPENING = 100_000;
const PLAN_OPENING = 56_620_00;
const RUPEE_SPEND = -200_00;

beforeEach(() => {
  db = drizzle(memoryDatabase(), { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  app = createApp({
    db,
    config: { ai: { enabled: false }, rateLimit: { aiPerMinute: 0 }, defaultCurrency: "INR", currencyMinorDigits: 2 } as unknown as AppConfig,
  });
  seedPlanCurrency(db, "INR", 2);
  db.insert(schema.currencies).values({ code: "JPY", minorDigits: 0 }).run();
  db.insert(schema.accounts).values([
    { id: "bank", name: "Bank", kind: "checking", openingBalanceCents: 0 },
    { id: "yen", name: "Yen wallet", kind: "cash", currencyCode: "JPY",
      openingBalanceCents: YEN_OPENING, openingBalancePlanOverrideCents: PLAN_OPENING },
  ]).run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Living" }).run();
  db.insert(schema.categories).values({ id: "travel", groupId: "g", name: "Travel" }).run();
  db.insert(schema.transactions).values([
    { id: "yen-spend", accountId: "yen", categoryId: "travel", amountCents: YEN_SPEND,
      planAmountOverrideCents: PLAN_SPEND, date: "2026-06-10", payeeName: "Ramen" },
    { id: "rupee-spend", accountId: "bank", categoryId: "travel", amountCents: RUPEE_SPEND, date: "2026-06-11" },
  ]).run();
});

async function json(path: string): Promise<any> {
  const response = await app.request(path);
  expect(response.status, path).toBe(200);
  return await response.json();
}

const MONTH = "startDate=2026-06-01&endDate=2026-06-30";

const SPENDING: Array<[string, () => Promise<number>]> = [
  ["GET /overview spendingCents", async () => (await json("/api/v1/overview?asOf=2026-06-30")).flows.spendingCents],
  ["GET /reports/period netCents", async () => -(await json(`/api/v1/reports/period?${MONTH}`)).netCents],
  ["GET /reports/period spendingCents", async () => (await json(`/api/v1/reports/period?${MONTH}`)).spendingCents],
  ["GET /reports/history spendingCents", async () => (await json("/api/v1/reports/history?months=1&endMonth=2026-06"))[0].spendingCents],
  ["GET /transactions/search totals", async () => -(await json(`/api/v1/transactions/search?${MONTH}&totals=register`)).totals.outflowCents],
  ["GET /budget/plan activity", async () => {
    const plan = await json("/api/v1/budget/plan?month=2026-06");
    return -plan.groups.flatMap((group: any) => group.categories)
      .find((category: any) => category.categoryId === "travel").activityCents;
  }],
];

test("every spending total counts the rupee value of a yen row", async () => {
  const expected = -(PLAN_SPEND + RUPEE_SPEND);
  const failures: string[] = [];
  for (const [label, read] of SPENDING) {
    const got = await read();
    if (got !== expected) failures.push(`${label}: expected ${expected}, got ${got}`);
  }
  expect(failures, failures.join("\n")).toEqual([]);
});

test("a yen account shows its own balance and its plan value, and only the plan value adds up", async () => {
  const { accounts } = await json("/api/v1/accounts");
  const yen = accounts.find((row: any) => row.id === "yen");
  expect(yen).toMatchObject({
    currencyCode: "JPY",
    balanceCents: YEN_OPENING + YEN_SPEND,
    openingBalancePlanCents: PLAN_OPENING,
    balancePlanCents: PLAN_OPENING + PLAN_SPEND,
  });
  const bank = accounts.find((row: any) => row.id === "bank");
  expect(bank).toMatchObject({ currencyCode: "INR", balanceCents: RUPEE_SPEND, balancePlanCents: RUPEE_SPEND });

  const history = await json("/api/v1/reports/net-worth?startMonth=2026-06&endMonth=2026-06");
  expect(history.months[0].netCents).toBe(PLAN_OPENING + PLAN_SPEND + RUPEE_SPEND);
});

test("Ready to Assign counts yen cash at its plan value", async () => {
  // Nothing is assigned, so overspending returns to Ready to Assign and the opening value remains, in rupees.
  const plan = await json("/api/v1/budget/plan?month=2026-06");
  expect(plan.readyToAssign).toBe(PLAN_OPENING);
});

test("a plan amount on a plan-currency account is a projection error", async () => {
  db.update(schema.transactions).set({ planAmountOverrideCents: -5 })
    .where(eq(schema.transactions.id, "rupee-spend")).run();
  const response = await app.request("/api/v1/transactions", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ accountId: "bank", amountCents: -1, date: "2026-06-12" }),
  });
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ code: "projection_invalid" });
});

test("a plan amount with the wrong sign is a projection error", async () => {
  db.update(schema.transactions).set({ planAmountOverrideCents: 5 })
    .where(eq(schema.transactions.id, "yen-spend")).run();
  const response = await app.request("/api/v1/transactions", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ accountId: "bank", amountCents: -1, date: "2026-06-12" }),
  });
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ code: "projection_invalid" });
});

test("net position adds plan values, not yen and rupees", async () => {
  const position = await json("/api/v1/net-position");
  expect(position.assetsCents).toBe(PLAN_OPENING + PLAN_SPEND + RUPEE_SPEND);
  expect(position.netCents).toBe(PLAN_OPENING + PLAN_SPEND + RUPEE_SPEND);
});
