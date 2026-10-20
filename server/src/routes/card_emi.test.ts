import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";

function makeApp() {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  db.insert(schema.accounts).values([
    { id: "bank", name: "HDFC Savings", kind: "checking" },
    { id: "card", name: "HDFC Card", kind: "credit_card" },
  ]).run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Spending" }).run();
  db.insert(schema.categories).values([
    { id: "shop", groupId: "g", name: "Shopping" },
    { id: "emi", groupId: "g", name: "Card EMI" },
    { id: "home-emi", groupId: "g", name: "Home Loan EMI" },
    { id: "fees", groupId: "g", name: "Bank Fees" },
  ]).run();
  const config = { ai: { enabled: false }, rateLimit: { aiPerMinute: 0 }, timezone: "UTC" } as unknown as AppConfig;
  return { app: createApp({ db, config }), db };
}

function post(app: ReturnType<typeof makeApp>["app"], path: string, body: unknown) {
  return app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

function categoryOf(db: ReturnType<typeof makeApp>["db"], originRef: string) {
  return db.select({ categoryId: schema.transactions.categoryId }).from(schema.transactions)
    .where(eq(schema.transactions.originRef, originRef)).get()?.categoryId;
}

test("statement EMI lines land on Card EMI and EMI costs on fees, over the model's hint", async () => {
  const { app, db } = makeApp();
  const line = (id: string, amountCents: number, notes: string, categoryHint?: string) => ({
    lineId: id, importedId: `statement:${id}`, date: "2026-10-01", amountCents, payee: null, notes,
    ...(categoryHint ? { categoryHint } : {}),
  });
  const lines = [
    line("purchase", -75_964_34, "GOOGLE STORE", "Shopping"),
    line("conversion", 75_964_34, "AGGREGATOR EMI - OFFUS CREDIT", "Shopping"),
    line("principal", -8_123_11, "OFFUS EMI,PRIN 1/9"),
    line("interest", -1_112_00, "OFFUS EMI,INT 1/9"),
    line("processing", -199_00, "PROCNG FEE"),
    line("amex", -21_371_00, "INSTALLMENT PRINCIPAL AMOUNT 2 OF 6"),
  ];
  const res = await post(app, "/api/v1/import/confirm", {
    accountId: "card", lines, selectedMissingLineIds: lines.map((l) => l.lineId),
  });
  expect(res.status).toBe(200);

  expect(categoryOf(db, "statement:purchase")).toBe("shop");
  expect(categoryOf(db, "statement:conversion")).toBe("emi");
  expect(categoryOf(db, "statement:principal")).toBe("emi");
  expect(categoryOf(db, "statement:amex")).toBe("emi");
  expect(categoryOf(db, "statement:interest")).toBe("fees");
  expect(categoryOf(db, "statement:processing")).toBe("fees");
});

test("a typed EMI conversion on a card lands on Card EMI, the same words on a bank do not", async () => {
  const { app, db } = makeApp();
  const create = (accountId: string, originRef: string) => post(app, "/api/v1/transactions", {
    accountId, amountCents: 75_964_34, date: "2026-10-01", notes: "AGGREGATOR EMI - OFFUS CREDIT", originRef,
  });
  expect((await create("card", "typed-card")).status).toBe(201);
  expect((await create("bank", "typed-bank")).status).toBe(201);

  expect(categoryOf(db, "typed-card")).toBe("emi");
  expect(categoryOf(db, "typed-bank")).toBeNull();
});

test("without a Card EMI category the conversion falls through to the next step", async () => {
  const { app, db } = makeApp();
  db.delete(schema.categories).where(eq(schema.categories.id, "emi")).run();
  const res = await post(app, "/api/v1/import/confirm", {
    accountId: "card",
    lines: [{ lineId: "c", importedId: "statement:c", date: "2026-10-01", amountCents: 100_00, payee: null,
      notes: "AGGREGATOR EMI - OFFUS CREDIT", categoryHint: "Shopping" }],
    selectedMissingLineIds: ["c"],
  });
  expect(res.status).toBe(200);
  expect(categoryOf(db, "statement:c")).toBe("shop");
});
