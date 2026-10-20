import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { periodFlows } from "../repos/overview.ts";
import { cardCyclesResponse } from "./reports_card_cycles.ts";
import { memoryDatabase } from "../db/test_database.ts";

function makeApp() {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const config = {
    ai: { enabled: false },
    rateLimit: { aiPerMinute: 0 },
    timezone: "UTC",
  } as unknown as AppConfig;
  return { app: createApp({ db, config }), db };
}

const row = { origin: "manual", cleared: true } as const;

function seed(db: ReturnType<typeof makeApp>["db"]) {
  db.insert(schema.accounts).values([
    { id: "bank", name: "Bank", kind: "checking" },
    { id: "card", name: "Card", kind: "credit_card", statementDay: 15, paymentDueDay: 5, sortOrder: 1 },
    { id: "unpaid", name: "Unpaid", kind: "credit_card", statementDay: 15, paymentDueDay: 5, sortOrder: 2 },
    { id: "eom", name: "Month end", kind: "credit_card", statementDay: 31, sortOrder: 3 },
    { id: "bare", name: "No day yet", kind: "credit_card", sortOrder: 4 },
    { id: "old", name: "Closed", kind: "credit_card", statementDay: 1, archived: true },
  ]).run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Needs" }).run();
  db.insert(schema.categories).values({ id: "shop", groupId: "g", name: "Shopping" }).run();
  db.insert(schema.transactions).values([
    { ...row, id: "feb", accountId: "card", categoryId: "shop", amountCents: -1_000_00, date: "2026-03-14" },
    // The open cycle from 2026-03-15: a purchase and a refund.
    { ...row, id: "mar", accountId: "card", categoryId: "shop", amountCents: -2_000_00, date: "2026-03-15" },
    { ...row, id: "refund", accountId: "card", categoryId: "shop", amountCents: 500_00, date: "2026-03-16" },
    // After asOf, so not yet spending in the open cycle.
    { ...row, id: "later", accountId: "card", categoryId: "shop", amountCents: -700_00, date: "2026-03-25" },
    // The card payment: a transfer, never spending on either side.
    { ...row, id: "pay-bank", accountId: "bank", amountCents: -5_000_00, date: "2026-03-18",
      transferGroupId: "pay", transferAccountId: "card" },
    { ...row, id: "pay-card", accountId: "card", amountCents: 5_000_00, date: "2026-03-18",
      transferGroupId: "pay", transferAccountId: "bank" },
    { ...row, id: "unpaid-spend", accountId: "unpaid", categoryId: "shop", amountCents: -300_00, date: "2026-03-01" },
    { ...row, id: "eom-feb", accountId: "eom", categoryId: "shop", amountCents: -40_00, date: "2026-02-28" },
    { ...row, id: "eom-jan", accountId: "eom", categoryId: "shop", amountCents: -60_00, date: "2026-02-27" },
  ]).run();
}

async function report(app: ReturnType<typeof makeApp>["app"], asOf: string) {
  const res = await app.request(`/api/v1/reports/card-cycles?asOf=${asOf}`);
  expect(res.status).toBe(200);
  return cardCyclesResponse.parse(await res.json());
}

test("seven cycles of card spending exclude payments and rows after asOf", async () => {
  const { app, db } = makeApp();
  seed(db);
  const body = await report(app, "2026-03-20");

  expect(body.cards.map((card) => card.accountId)).toEqual(["card", "unpaid", "eom"]);
  expect(body.unconfigured).toEqual([{ accountId: "bare", name: "No day yet" }]);

  const card = body.cards[0]!;
  expect(card.currentCycle).toEqual({ startDate: "2026-03-15", endDate: "2026-04-14" });
  expect(card.cycles).toHaveLength(7);
  expect(card.cycles[0]).toMatchObject({ startDate: "2025-09-15", endDate: "2025-10-14", current: false });
  expect(card.cycles[5]).toEqual({ startDate: "2026-02-15", endDate: "2026-03-14", spendingCents: 1_000_00, current: false });
  expect(card.cycles[6]).toEqual({ startDate: "2026-03-15", endDate: "2026-04-14", spendingCents: 1_500_00, current: true });

  const total = card.cycles.reduce((sum, cycle) => sum + cycle.spendingCents, 0);
  expect(total).toBe(periodFlows(db, card.cycles[0]!.startDate, "2026-03-20", { accountIds: ["card"] }).flows.spendingCents);

  expect(card.lastStatement).toEqual({
    statementDate: "2026-03-15", dueDate: "2026-04-05", paymentCents: 5_000_00, status: { kind: "paid" },
  });
  expect(body.cards[1]!.lastStatement.status).toEqual({ kind: "due", daysLeft: 16 });
});

test("statement day 31 closes on February's last day", async () => {
  const { app, db } = makeApp();
  seed(db);
  const body = await report(app, "2026-03-05");
  const eom = body.cards.find((card) => card.accountId === "eom")!;
  expect(eom.currentCycle).toEqual({ startDate: "2026-02-28", endDate: "2026-03-30" });
  expect(eom.cycles[5]).toMatchObject({ startDate: "2026-01-31", endDate: "2026-02-27", spendingCents: 60_00 });
  expect(eom.cycles[6]).toMatchObject({ spendingCents: 40_00, current: true });
  expect(eom.lastStatement).toMatchObject({ statementDate: "2026-02-28", dueDate: null, status: { kind: "no_due_day" } });
});

test("a statement with no payment by its due date is overdue, and a payment before its close does not count", async () => {
  const { app, db } = makeApp();
  seed(db);
  // The 2026-03-18 payment belongs to the 2026-03-15 statement, not to 2026-04-15's.
  const body = await report(app, "2026-05-08");
  const card = body.cards[0]!;
  expect(card.lastStatement).toEqual({
    statementDate: "2026-04-15", dueDate: "2026-05-05", paymentCents: 0, status: { kind: "overdue", daysOverdue: 3 },
  });
  const onDueDate = await report(app, "2026-05-05");
  expect(onDueDate.cards[0]!.lastStatement.status).toEqual({ kind: "due", daysLeft: 0 });
});

test("card cycles refuse a bad asOf and unknown query keys", async () => {
  const { app } = makeApp();
  const bad = await app.request("/api/v1/reports/card-cycles?asOf=2026-02-30");
  expect(bad.status).toBe(400);
  expect(await bad.json()).toMatchObject({ code: "invalid_period" });
  const stale = await app.request("/api/v1/reports/card-cycles?asOf=2026-03-01&month=2026-03");
  expect(stale.status).toBe(400);
  expect(((await stale.json()) as { error: string }).error).toContain("month");
});

test("each card carries the interest and fees it charged this calendar year", async () => {
  const { app, db } = makeApp();
  seed(db);
  db.insert(schema.transactions).values([
    { ...row, id: "fee-last-year", accountId: "card", amountCents: -900_00, date: "2025-12-20", notes: "FINANCE CHARGES" },
    { ...row, id: "fee", accountId: "card", amountCents: -1_210_00, date: "2026-01-20", notes: "FINANCE CHARGES" },
    { ...row, id: "gst", accountId: "card", amountCents: -217_80, date: "2026-01-20", notes: "IGST-VPS2601201234567-RATE 18.0" },
    { ...row, id: "late", accountId: "unpaid", amountCents: -1_000_00, date: "2026-03-02", notes: "LATE PAYMENT FEE" },
    { ...row, id: "after", accountId: "unpaid", amountCents: -1_000_00, date: "2026-03-21", notes: "LATE PAYMENT FEE" },
  ]).run();
  const body = await report(app, "2026-03-20");
  expect(body.costsSince).toBe("2026-01-01");
  expect(body.cards.map((card) => [card.accountId, card.costsYearToDateCents])).toEqual([
    ["card", 1_427_80], ["unpaid", 1_000_00], ["eom", 0],
  ]);
});
