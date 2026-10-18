import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { beforeEach, expect, test } from "vitest";

import { createApp } from "../app.ts";
import { insertUsers } from "../auth/test_users.ts";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase, seedPlanCurrency } from "../db/test_database.ts";

/**
 * Converting a card bill payment must lower spend by the bank debit and income by the card credit,
 * raise the card's payment envelope by the payment and leave balances unchanged.
 * A new aggregate that forgets the rule fails here.
 */

let db: Db;
let app: ReturnType<typeof createApp>;

const PURCHASE_1 = -30_000_00;
const PURCHASE_2 = -32_617_64;
const PAYMENT = 62_617_64;
const MONTH = "2026-08";
const headers = { "content-type": "application/json" };

beforeEach(() => {
  const sqlite = memoryDatabase();
  db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  insertUsers(db);
  app = createApp({
    db,
    config: {
        ai: { enabled: false },
      rateLimit: { aiPerMinute: 0 },
    } as unknown as AppConfig,
  });
  seedPlanCurrency(db, "INR", 2);
  db.insert(schema.accounts)
    .values([
      { id: "hdfc", name: "HDFC Regalia", kind: "savings", openingBalanceCents: 500_000_00 },
      { id: "magnus", name: "Axis Magnus", kind: "credit_card", openingBalanceCents: 0 },
      { id: "amex", name: "Amex Platinum", kind: "credit_card", openingBalanceCents: 0 },
    ])
    .run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Living" }).run();
  db.insert(schema.categories)
    .values({ id: "groceries", groupId: "g", name: "Groceries" })
    .run();
  const base = {
    categoryId: null as string | null,
    notes: null,
    cleared: false,
    reconciled: false,
    createdAt: 1,
    updatedAt: 1,
  };
  db.insert(schema.transactions)
    .values([
      { ...base, id: "buy-1", accountId: "magnus", categoryId: "groceries", payeeName: "DMart", amountCents: PURCHASE_1, date: "2026-08-10", origin: "statement" },
      { ...base, id: "buy-2", accountId: "magnus", categoryId: "groceries", payeeName: "Blinkit", amountCents: PURCHASE_2, date: "2026-08-14", origin: "statement" },
      // As capture leaves it: an expense on the bank and an income on the card.
      { ...base, id: "pay", accountId: "hdfc", payeeName: "Ecom/61135935/IndiaIdeas/CRED/Ccaxismagnus", amountCents: -PAYMENT, date: "2026-08-26", origin: "sms" },
      { ...base, id: "recv", accountId: "magnus", payeeName: "BBPS Payment received", amountCents: PAYMENT, date: "2026-08-27", origin: "statement" },
    ])
    .run();
});

async function getJson<T>(path: string): Promise<T> {
  const res = await app.request(path, { headers });
  expect(res.status, path).toBe(200);
  return (await res.json()) as T;
}

interface Totals {
  /** periodFlows spending, signed like an outflow so it reads beside the amounts. */
  periodExpense: number;
  periodIncome: number;
  groceriesActivity: number;
  magnusEnvelopeActivity: number;
  balances: Record<string, number>;
}

async function readTotals(): Promise<Totals> {
  const period = await getJson<{ incomeCents: number; spendingCents: number }>(
    `/api/v1/reports/period?startDate=${MONTH}-01&endDate=${MONTH}-31`,
  );
  const plan = await getJson<{
    groups: Array<{ categories: Array<{ categoryId: string; activityCents: number; isCreditCardPayment: boolean; categoryName: string }> }>;
  }>(`/api/v1/budget/plan?month=${MONTH}`);
  const { accounts } = await getJson<{ accounts: Array<{ id: string; balanceCents: number }> }>("/api/v1/accounts");
  const categories = plan.groups.flatMap((g) => g.categories);
  const groceries = categories.find((c) => c.categoryId === "groceries")!;
  const envelope = categories.find((c) => c.isCreditCardPayment && c.categoryName === "Axis Magnus")!;
  return {
    periodExpense: -period.spendingCents,
    periodIncome: period.incomeCents,
    groceriesActivity: groceries.activityCents,
    magnusEnvelopeActivity: envelope.activityCents,
    balances: Object.fromEntries(accounts.map((a) => [a.id, a.balanceCents])),
  };
}

test("converting the bill payment removes it from every spend and income total, and only that", async () => {
  // Budgeted purchases set their full amount aside for the card bill.
  db.insert(schema.budgets).values({ categoryId: "groceries", month: MONTH, assignedCents: -(PURCHASE_1 + PURCHASE_2) }).run();
  const before = await readTotals();
  expect(before.periodExpense).toBe(PURCHASE_1 + PURCHASE_2 - PAYMENT);
  expect(before.periodIncome).toBe(PAYMENT);

  // The row detail names the card and the stored card-side credit, so a person can convert it.
  const detail = await getJson<{ cardPayment: { suggestedCounterpartAccountId: string | null; counterpartTransactionIds: string[] } | null }>(
    "/api/v1/transactions/pay",
  );
  expect(detail.cardPayment).toMatchObject({ suggestedCounterpartAccountId: "magnus", counterpartTransactionIds: ["recv"] });

  const convert = await app.request("/api/v1/transactions/pay/convert-to-transfer", {
    method: "POST",
    headers,
    body: JSON.stringify({ counterpartAccountId: "magnus" }),
  });
  expect(convert.status).toBe(200);
  const converted = (await convert.json()) as { linkedExisting: boolean; mirror: { id: string } };
  expect(converted.linkedExisting).toBe(true);
  expect(converted.mirror.id).toBe("recv");

  const after = await readTotals();
  expect(after.periodExpense).toBe(before.periodExpense + PAYMENT);
  expect(after.periodIncome).toBe(before.periodIncome - PAYMENT);
  expect(after.periodExpense).toBe(PURCHASE_1 + PURCHASE_2);
  expect(after.periodIncome).toBe(0);
  // Purchases move money in and the payment takes it out, so activity nets to zero.
  expect(after.magnusEnvelopeActivity).toBe(0);
  expect(after.groceriesActivity).toBe(before.groceriesActivity);
  expect(after.balances).toEqual(before.balances);

  const again = await app.request("/api/v1/transactions/pay/convert-to-transfer", {
    method: "POST",
    headers,
    body: JSON.stringify({ counterpartAccountId: "magnus" }),
  });
  expect(again.status).toBe(400);
  expect((await getJson<{ cardPayment: unknown }>("/api/v1/transactions/pay")).cardPayment).toBeNull();
});

test("with no stored card credit the row route synthesises the card leg uncleared, and refuses what it must", async () => {
  db.delete(schema.transactions).where(eq(schema.transactions.id, "recv")).run();
  const before = await readTotals();
  const convert = (id: string, body: unknown) => app.request(`/api/v1/transactions/${id}/convert-to-transfer`, {
    method: "POST", headers, body: JSON.stringify(body),
  });

  expect((await convert("missing", { counterpartAccountId: "magnus" })).status).toBe(404);
  expect((await convert("pay", { counterpartAccountId: "hdfc" })).status).toBe(400);
  expect((await convert("pay", {})).status).toBe(400);

  const response = await convert("pay", { counterpartAccountId: "magnus" });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { transaction: { transferGroupId: string }; mirror: { id: string; accountId: string }; linkedExisting: boolean };
  expect(body).toMatchObject({ linkedExisting: false, mirror: { accountId: "magnus" } });
  const leg = db.select().from(schema.transactions).where(eq(schema.transactions.id, body.mirror.id)).get();
  expect(leg).toMatchObject({ origin: "transfer", cleared: false, amountCents: PAYMENT, transferGroupId: body.transaction.transferGroupId });

  const after = await readTotals();
  expect(after.periodExpense).toBe(before.periodExpense + PAYMENT);
  expect(after.balances.hdfc).toBe(before.balances.hdfc);
});
