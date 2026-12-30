import { expect, test } from "vitest";

import * as tables from "../db/schema.ts";
import { send, testApp } from "../test_support.ts";

const WORDING = "UPI-CRED-CRED.CLUB@AXISB-UTIB0000114-PAYMENT ON CRED";

function setup(storedCardCredit: boolean) {
  const { app, db } = testApp();
  db.insert(tables.accounts).values([
    { id: "bank", name: "Checking" },
    { id: "card", name: "Card", kind: "credit_card" },
  ]).run();
  if (storedCardCredit) {
    db.insert(tables.transactions).values({
      id: "stored", accountId: "card", date: "2026-09-15", amountCents: 5000, payeeName: "Payment received", cleared: true,
    }).run();
  }
  const create = (body: Record<string, unknown> = {}) => send(app, "POST", "/api/v1/transactions", {
    accountId: "bank", date: "2026-09-15", amountCents: -5000, payeeName: WORDING, ...body,
  });
  const rows = () => db.select().from(tables.transactions).all();
  return { create, rows, db };
}

test("an uncategorised card-bill payment links the stored card credit", async () => {
  const ctx = setup(true);
  const res = await ctx.create();
  expect(res.status).toBe(201);
  const after = ctx.rows();
  expect(after).toHaveLength(2);
  const stored = after.find((r) => r.id === "stored");
  const created = after.find((r) => r.id !== "stored");
  expect(created?.transferGroupId).not.toBeNull();
  expect(stored?.transferGroupId).toBe(created?.transferGroupId);
  expect(res.body.transaction.transferGroupId).toBe(created?.transferGroupId);
});

test("with nothing stored, the card gets a synthetic leg with the same cleared status", async () => {
  const ctx = setup(false);
  expect((await ctx.create()).status).toBe(201);
  const after = ctx.rows();
  expect(after).toHaveLength(2);
  const bank = after.find((r) => r.accountId === "bank");
  const leg = after.find((r) => r.accountId === "card");
  expect(bank?.transferGroupId).not.toBeNull();
  expect(leg?.transferGroupId).toBe(bank?.transferGroupId);
  expect(leg).toMatchObject({ origin: "transfer", cleared: bank!.cleared, amountCents: 5000 });
});

test("an omitted cleared saves cleared and an explicit false stays uncleared", async () => {
  const ctx = setup(false);
  expect((await ctx.create()).status).toBe(201);
  const pending = await ctx.create({ date: "2026-09-16", amountCents: -700, payeeName: "Corner shop", cleared: false });
  expect(pending.status).toBe(201);
  const rows = ctx.rows();
  expect(rows.find((r) => r.accountId === "bank" && r.payeeName === WORDING)).toMatchObject({ cleared: true });
  expect(rows.find((r) => r.id === pending.body.transaction.id)).toMatchObject({ cleared: false });
});

test("a payment that only names a card, or whose card credit was already categorised, waits for a person", async () => {
  const vague = setup(true);
  await vague.create({ payeeName: "Regalia lounge" });
  const decided = setup(true);
  decided.db.insert(tables.categoryGroups).values({ id: "g", name: "Living" }).run();
  decided.db.insert(tables.categories).values({ id: "food", groupId: "g", name: "Food" }).run();
  decided.db.update(tables.transactions).set({ categoryId: "food" }).run();
  await decided.create();
  for (const { rows } of [vague, decided]) expect(rows().map((r) => r.transferGroupId)).toEqual([null, null]);
});
