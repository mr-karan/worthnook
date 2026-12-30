import { expect, test, vi, onTestFinished } from "vitest";

import { addApp } from "../auth/apps.ts";
import { canonicalCreditCardPaymentCategoryId } from "../canonical_ids.ts";
import * as schema from "../db/schema.ts";
import { goals } from "../reports/outlook.ts";
import { send, testApp } from "../test_support.ts";
import type { BudgetPlan } from "./budget.ts";

const VISA = canonicalCreditCardPaymentCategoryId("visa"), AMEX = canonicalCreditCardPaymentCategoryId("amex");

/** A bank account with plenty in it and a Visa that already owes 1,200 when the plan starts in September. */
function household() {
  vi.useFakeTimers({ now: new Date("2026-09-15T09:00:00Z") });
  onTestFinished(() => { vi.useRealTimers(); });
  const { app, db } = testApp();
  db.insert(schema.accounts).values([{ id: "bank", name: "Bank", openingBalanceCents: 50_000_00 },
    { id: "visa", name: "Visa", kind: "credit_card", openingBalanceCents: -1_200_00 }, { id: "amex", name: "Amex", kind: "credit_card" }]).run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Everyday" }).run();
  db.insert(schema.categories).values([{ id: "food", name: "Food", groupId: "g" }, { id: "fuel", name: "Fuel", groupId: "g" }]).run();
  const call = async (method: string, path: string, body?: unknown) => {
    const reply = await send(app, method, "/api/v1/" + path, body);
    expect(reply.status, JSON.stringify(reply.body)).toBeLessThan(300);
    return reply.body;
  };
  const plan = async (month = "2026-09"): Promise<BudgetPlan> => call("GET", "budget/plan?month=" + month);
  const row = async (id: string, month?: string) => (await plan(month)).groups.flatMap(g => g.categories).find(c => c.categoryId === id)!;
  const asks = async (id: string, month?: string) => { const p = (await row(id, month)).targetProgress!; return [p.neededCents / 100, p.toGoCents / 100]; };
  const assign = (categoryId: string, amount: number, month = "2026-09") => call("POST", "budget/assign", { categoryId, month, assignedCents: amount * 100 });
  const target = (categoryId: string, value: object) => call("PUT", "budget/targets/" + categoryId, { month: "2026-09", target: value });
  const payOff = (categoryId: string, dueDate: string) => target(categoryId, { kind: "by_date", amountCents: 1_200_00, dueDate, repeatMonths: null });
  const spend = (accountId: string, amount: number, categoryId: string | null = null, date = "2026-09-10") =>
    call("POST", "transactions", { accountId, date, categoryId, amountCents: -amount * 100 });
  const pay = (accountId: string, amount: number, date = "2026-09-12") =>
    call("POST", "transactions", { accountId: "bank", date, transferAccountId: accountId, amountCents: -amount * 100 });
  return { app, db, call, plan, row, asks, assign, target, payOff, spend, pay };
}

test("a payoff date spreads what is owed over the months left, through assignments and payments", async () => {
  const { asks, assign, payOff, pay, row } = household();
  await payOff(VISA, "2026-12-20");
  expect(await asks(VISA)).toEqual([300, 300]);
  await assign(VISA, 300);
  expect(await asks(VISA)).toEqual([300, 0]);
  expect((await row(VISA)).status).toBe("funded");
  // Paying the card lowers the debt and the money held for it together, so it asks for nothing more.
  await pay("visa", 300);
  expect(await asks(VISA)).toEqual([300, 0]);
  expect(await asks(VISA, "2026-10")).toEqual([300, 300]);
  // A month without money for it raises the rest.
  expect(await asks(VISA, "2026-11")).toEqual([450, 450]);
  expect((await row(VISA, "2027-01")).targetProgress).toMatchObject({ expired: true, neededCents: 0 });
});

test("a payoff follows a card that is still used, and only money nobody set aside is added", async () => {
  const { asks, assign, payOff, spend } = household();
  await payOff(VISA, "2026-10-20");
  expect(await asks(VISA)).toEqual([600, 600]);
  await assign("food", 200);
  await spend("visa", 200, "food");
  expect(await asks(VISA)).toEqual([600, 600]);
  await spend("visa", 100);
  expect(await asks(VISA)).toEqual([650, 650]);
  // A purchase its category cannot pay for is debt too, until someone covers it.
  await spend("visa", 50, "food");
  expect(await asks(VISA)).toEqual([675, 675]);
  await assign("food", 250);
  expect(await asks(VISA)).toEqual([650, 650]);
  // Balance moved to another card is owed there instead.
  await payOff(AMEX, "2026-09-30");
  expect(await asks(AMEX)).toEqual([0, 0]);
});

test("a monthly payment asks for its amount until the card is paid off, and nothing after", async () => {
  const { asks, assign, target, pay } = household();
  await target(VISA, { kind: "monthly", behavior: "set_aside", amountCents: 500_00, dueDay: null });
  expect(await asks(VISA)).toEqual([500, 500]);
  await assign(VISA, 500);
  await assign(VISA, 500, "2026-10");
  await pay("visa", 500);
  await pay("visa", 500, "2026-10-05");
  expect(await asks(VISA)).toEqual([500, 0]);
  expect(await asks(VISA, "2026-11")).toEqual([200, 200]);
  await assign(VISA, 200, "2026-11");
  expect(await asks(VISA, "2026-12")).toEqual([0, 0]);
});

test("overspending that a category's own target will cover is not asked for twice", async () => {
  const { call, plan, row, assign, target, payOff, spend } = household();
  await target("food", { kind: "monthly", behavior: "set_aside", amountCents: 200_00, dueDay: null });
  await payOff(VISA, "2026-09-30");
  await assign("food", 100);
  await spend("visa", 200, "food");
  // 100 for food, which reaches the card, and the 1,200 the card owed before.
  expect(await plan()).toMatchObject({ underfundedCents: 1_300_00, targetsNeededCents: 1_400_00 });
  const preview = await call("POST", "budget/preview", { month: "2026-09", scenario: { kind: "payday" } });
  expect(preview.changes.map((c: any) => [c.categoryName, (c.assignedCents - c.previousAssignedCents) / 100])).toEqual([["Food", 100], ["Visa", 1200]]);
  expect(preview.shortCents).toBe(0);
  await call("POST", "budget/auto-assign", { month: "2026-09", strategy: "underfunded" });
  expect(await plan()).toMatchObject({ underfundedCents: 0, targetsNeededCents: 1_400_00, readyToAssign: 50_000_00 - 1_400_00 });
  expect((await row(VISA)).availableCents).toBe(1_400_00);
});

test("on random ledgers, Auto-Assign meets every target exactly once", async () => {
  const { db, call, plan } = household();
  let seed = 3;
  const next = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const int = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
  for (let round = 0; round < 40; round++) {
    for (const table of [schema.transactions, schema.budgets, schema.categoryTargets]) db.delete(table).run();
    db.insert(schema.transactions).values(Array.from({ length: int(1, 12) }, (_, i) => ({ id: `${round}-${i}`, date: `2026-0${int(8, 9)}-0${int(1, 9)}`,
      accountId: ["bank", "visa", "amex"][int(0, 2)]!, categoryId: ["food", "fuel", null][int(0, 2)]!, amountCents: int(0, 5) ? -int(1, 90_000) : int(1, 30_000) }))).run();
    db.insert(schema.budgets).values(["food", "fuel"].flatMap(categoryId => ["2026-08", "2026-09"].map(month => ({ categoryId, month, assignedCents: int(0, 60_000) })))).run();
    db.insert(schema.categoryTargets).values(["food", "fuel"].map(categoryId => ({ categoryId, kind: "monthly", behavior: "refill", amountCents: int(1, 90_000) }))).run();
    for (const id of [VISA, AMEX]) {
      await call("PUT", "budget/targets/" + id, { month: "2026-09", target: int(0, 1) ? { kind: "monthly", behavior: "set_aside", amountCents: int(1, 90_000), dueDay: null }
        : { kind: "by_date", amountCents: 1, dueDate: `2026-${["09", "10", "12"][int(0, 2)]}-28`, repeatMonths: null } });
    }
    const before = await plan();
    await call("POST", "budget/auto-assign", { month: "2026-09", strategy: "underfunded" });
    const after = await plan();
    expect([after.underfundedCents, before.readyToAssign - after.readyToAssign], `round ${round}`).toEqual([0, before.underfundedCents]);
  }
});

test("goals show a card being paid off, by a date or by an amount each month, but not to an app that cannot see balances", async () => {
  const { app, db, assign, payOff, target } = household();
  await payOff(VISA, "2026-12-20");
  await assign(VISA, 300);
  expect(goals(db)).toMatchObject([{ name: "Visa", dueDate: "2026-12-20", owedCents: 1_200_00, targetCents: 1_200_00, coveredCents: 300_00, countedCents: null,
    gapCents: 900_00, requiredCents: 300_00, monthlyCents: 300_00, completion: "2026-12-01" }]);
  await target(VISA, { kind: "monthly", behavior: "set_aside", amountCents: 450_00, dueDay: null });
  expect(goals(db)).toMatchObject([{ dueDate: null, requiredCents: null, gapCents: 900_00, monthlyCents: 450_00, completion: "2026-11-01" }]);
  const read = async (access: object) => (await send(app, "GET", "/api/v1/reports/goals", undefined,
    { authorization: "Bearer " + addApp(db, { name: JSON.stringify(access), access }).token })).body;
  expect(await read({ reports: "read", plan: "read" })).toEqual([]);
  expect(await read({ reports: "read", plan: "read", accounts: "read" })).toHaveLength(1);
});
