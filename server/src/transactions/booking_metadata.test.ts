import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { beforeEach, expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase, seedPlanCurrency } from "../db/test_database.ts";

/** Reconciled rows accept booking references and reward points while amount, date and account stay frozen. */

let db: Db;
let app: ReturnType<typeof createApp>;

// A booking paid with ₹3,442.84 cash and 32,000 reward points.
const CASH_INR_CENTS = -3_442_84;
const POINTS = 32_000;

beforeEach(() => {
  const sqlite = memoryDatabase();
  db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  app = createApp({
    db,
    config: {
        ai: { enabled: false },
      rateLimit: { aiPerMinute: 0 },
    } as unknown as AppConfig,
  });
  seedPlanCurrency(db, "INR", 2);
  db.insert(schema.accounts)
    .values({ id: "hdfc", name: "HDFC Regalia", openingBalanceCents: 0 })
    .run();
  db.insert(schema.transactions)
    .values({
      id: "stmt-hotel",
      accountId: "hdfc",
      amountCents: CASH_INR_CENTS,
      date: "2026-06-24",
      payeeName: "THE DATAI LANGKAWI",
      origin: "statement",
      cleared: true,
      reconciled: true,
    })
    .run();
});

async function patch(body: unknown, id = "stmt-hotel"): Promise<Response> {
  return app.request(`/api/v1/transactions/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function row() {
  return db
    .select()
    .from(schema.transactions)
    .where(eq(schema.transactions.id, "stmt-hotel"))
    .get()!;
}

test("a reconciled row accepts booking facts", async () => {
  const response = await patch({
    bookingReference: "QLSSHHND",
    documentReference: "stmt-2026-06-hdfc",
    rewardPointsUsed: POINTS,
  });
  expect(response.status).toBe(200);

  const after = row();
  expect(after).toMatchObject({
    bookingReference: "QLSSHHND",
    documentReference: "stmt-2026-06-hdfc",
    rewardPointsUsed: POINTS,
    reconciled: true,
    amountCents: CASH_INR_CENTS,
  });
});

test("the same row still refuses a financial edit", async () => {
  expect((await patch({ amountCents: -1 })).status).toBe(409);
  expect((await patch({ date: "2026-06-25" })).status).toBe(409);
  expect(row().amountCents).toBe(CASH_INR_CENTS);
});

test("the cash and the points stay separate facts", async () => {
  await patch({ rewardPointsUsed: POINTS });
  const after = row();

  expect(after.amountCents).toBe(CASH_INR_CENTS);
  // Points are a count, not money.
  expect(after.rewardPointsUsed).toBe(POINTS);

  const period = (await (
    await app.request("/api/v1/reports/period?startDate=2026-06-01&endDate=2026-06-30")
  ).json()) as { spendingCents: number };
  expect(period.spendingCents).toBe(-CASH_INR_CENTS);
});

test("negative points are refused", async () => {
  expect((await patch({ rewardPointsUsed: -1 })).status).toBe(400);
});

test("the trip is findable by the code on the ticket", async () => {
  await patch({ bookingReference: "FZ4R4P", documentReference: "QLSSHHND" });

  for (const query of ["FZ4R4P", "fz4r4p", "QLSSHHND"]) {
    const found = (await (
      await app.request(
        `/api/v1/transactions/search?query=${encodeURIComponent(query)}`,
      )
    ).json()) as { transactions: { id: string }[] };
    expect(found.transactions.map((t) => t.id), `searching ${query}`).toEqual([
      "stmt-hotel",
    ]);
  }
});
