import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import {
  canonicalCreditCardPaymentCategoryId,
  canonicalCreditCardPaymentsGroupId,
} from "../canonical_ids.ts";
import { assignBudget, computeBudgetPlan, moveBudget, CategoryNotFoundError } from "./budget.ts";
import { memoryDatabase } from "../db/test_database.ts";

function makeDb(): Db {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  return db;
}

const at = 1_700_000_000_000;
const TEST_TODAY = "2026-08-15";

function addAccount(
  db: Db,
  id: string,
  o: { onBudget?: boolean; openingBalanceCents?: number; kind?: string } = {},
) {
  db.insert(schema.accounts)
    .values({
      id,
      name: id,
      kind: o.kind ?? "checking",
      onBudget: o.onBudget ?? true,
      openingBalanceCents: o.openingBalanceCents ?? 0,
      createdAt: at,
    })
    .run();
}

function addGroup(
  db: Db,
  id: string,
  o: { isIncome?: boolean; sortOrder?: number } = {},
) {
  db.insert(schema.categoryGroups)
    .values({
      id,
      name: id,
      isIncome: o.isIncome ?? false,
      sortOrder: o.sortOrder ?? 0,
    })
    .run();
}

function addCategory(
  db: Db,
  id: string,
  groupId: string,
  sortOrder = 0,
) {
  db.insert(schema.categories)
    .values({ id, name: id, groupId, sortOrder })
    .run();
}

function addTxn(
  db: Db,
  o: {
    id: string;
    accountId: string;
    categoryId?: string | null;
    amountCents: number;
    date: string;
    transferGroupId?: string | null;
    origin?: schema.TransactionOrigin;
  },
) {
  db.insert(schema.transactions)
    .values({
      id: o.id,
      accountId: o.accountId,
      categoryId: o.categoryId ?? null,
      amountCents: o.amountCents,
      date: o.date,
      transferGroupId: o.transferGroupId ?? null,
      origin: o.origin ?? "manual",
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

function addRecurrence(
  db: Db,
  o: { id: string; accountId: string; categoryId: string; amountCents: number; nextDate: string },
) {
  db.insert(schema.recurrences)
    .values({
      id: o.id,
      accountId: o.accountId,
      categoryId: o.categoryId,
      amountCents: o.amountCents,
      cadence: "monthly",
      nextDate: o.nextDate,
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

function findCat(plan: ReturnType<typeof computeBudgetPlan>, categoryId: string) {
  for (const g of plan.groups) {
    const c = g.categories.find((x) => x.categoryId === categoryId);
    if (c) return c;
  }
  return undefined;
}

test("available rolls over across months", () => {
  const db = makeDb();
  addAccount(db, "a1", { openingBalanceCents: 1_000_00 });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");

  assignBudget(db, { categoryId: "food", month: "2026-01", assignedCents: 100_00 });
  addTxn(db, { id: "t1", accountId: "a1", categoryId: "food", amountCents: -60_00, date: "2026-01-15" });

  const jan = findCat(computeBudgetPlan(db, "2026-01", TEST_TODAY), "food")!;
  expect(jan.assignedCents).toBe(100_00);
  expect(jan.activityCents).toBe(-60_00);
  expect(jan.availableCents).toBe(40_00);

  const feb = findCat(computeBudgetPlan(db, "2026-02", TEST_TODAY), "food")!;
  expect(feb.assignedCents).toBe(0);
  expect(feb.activityCents).toBe(0);
  expect(feb.availableCents).toBe(40_00);
});

test("group and plan totals include refunds and rollover but not card-payment envelope moves", () => {
  const db = makeDb();
  addAccount(db, "bank");
  addAccount(db, "card", { kind: "credit_card" });
  addGroup(db, "living");
  addCategory(db, "food", "living");
  assignBudget(db, { categoryId: "food", month: "2026-07", assignedCents: 10_000 });
  addTxn(db, { id: "prior", accountId: "bank", categoryId: "food", amountCents: -2_000, date: "2026-07-10" });
  assignBudget(db, { categoryId: "food", month: "2026-08", assignedCents: 5_000 });
  addTxn(db, { id: "expense", accountId: "card", categoryId: "food", amountCents: -3_000, date: "2026-08-10" });
  addTxn(db, { id: "refund", accountId: "bank", categoryId: "food", amountCents: 500, date: "2026-08-11" });
  const plan = computeBudgetPlan(db, "2026-08", TEST_TODAY);
  expect(plan.groups.find((group) => group.groupId === "living")?.totals)
    .toEqual({ assignedCents: 5_000, activityCents: -2_500, spendingCents: 2_500, monthLeftCents: 2_500, availableCents: 10_500 });
  expect(plan.groups.find((group) => group.groupId === canonicalCreditCardPaymentsGroupId())?.totals)
    .toEqual({ assignedCents: 0, activityCents: 3_000, spendingCents: 0, monthLeftCents: 0, availableCents: 3_000 });
  expect(plan.totals).toEqual({ assignedCents: 5_000, activityCents: 500, spendingCents: 2_500, monthLeftCents: 2_500, availableCents: 13_500 });
});

test("activity excludes transfers and off-budget accounts", () => {
  const db = makeDb();
  addAccount(db, "a1");
  addAccount(db, "off", { onBudget: false });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");

  addTxn(db, { id: "real", accountId: "a1", categoryId: "food", amountCents: -20_00, date: "2026-03-05" });
  addTxn(db, { id: "xfer", accountId: "a1", categoryId: "food", amountCents: -90_00, date: "2026-03-06", transferGroupId: "grp" });
  addTxn(db, { id: "offspend", accountId: "off", categoryId: "food", amountCents: -70_00, date: "2026-03-09" });
  // Reconciliation adjusts cash position but is not category activity.
  addTxn(db, { id: "checkpoint", accountId: "a1", categoryId: "food", amountCents: -80_00, date: "2026-03-10", origin: "reconcile" });

  const food = findCat(computeBudgetPlan(db, "2026-03", TEST_TODAY), "food")!;
  expect(food.activityCents).toBe(-20_00);
});

test("reconciliation changes cash position without becoming category activity", () => {
  const db = makeDb();
  addAccount(db, "a1", { openingBalanceCents: 100_00 });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  addTxn(db, { id: "checkpoint", accountId: "a1", categoryId: "food", amountCents: -20_00, date: "2026-03-31", origin: "reconcile" });

  const plan = computeBudgetPlan(db, "2026-03", TEST_TODAY);
  expect(findCat(plan, "food")!.activityCents).toBe(0);
  expect(plan.readyToAssign).toBe(80_00);
});

test("readyToAssign = on-budget balances − Σ available; assigning moves from RTA into available", () => {
  const db = makeDb();
  addAccount(db, "a1", { openingBalanceCents: 1_000_00 });
  addAccount(db, "off", { onBudget: false, openingBalanceCents: 5_000_00 });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");

  addTxn(db, { id: "inflow", accountId: "a1", categoryId: null, amountCents: 200_00, date: "2026-04-01" });
  addTxn(db, { id: "spend", accountId: "a1", categoryId: "food", amountCents: -60_00, date: "2026-04-10" });

  const before = computeBudgetPlan(db, "2026-04", TEST_TODAY);
  expect(findCat(before, "food")!.availableCents).toBe(-60_00);
  expect(before.readyToAssign).toBe(1_140_00 - -60_00);

  assignBudget(db, { categoryId: "food", month: "2026-04", assignedCents: 300_00 });
  const after = computeBudgetPlan(db, "2026-04", TEST_TODAY);
  expect(findCat(after, "food")!.availableCents).toBe(240_00);
  expect(after.readyToAssign).toBe(before.readyToAssign - 300_00);
});

test("a fresh budget ignores imported category activity before its first assigned month", () => {
  const db = makeDb();
  addAccount(db, "a1", { openingBalanceCents: 1_000_00 });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  addTxn(db, { id: "historic", accountId: "a1", categoryId: "food", amountCents: -400_00, date: "2026-07-10" });
  addTxn(db, { id: "current", accountId: "a1", categoryId: "food", amountCents: -50_00, date: "2026-08-02" });

  const fresh = computeBudgetPlan(db, "2026-08", TEST_TODAY);
  expect(findCat(fresh, "food")!.availableCents).toBe(-50_00);
  expect(fresh.readyToAssign).toBe(1_000_00 - 450_00 - -50_00);

  assignBudget(db, { categoryId: "food", month: "2026-08", assignedCents: 200_00 });
  const started = computeBudgetPlan(db, "2026-09", TEST_TODAY);
  expect(findCat(started, "food")!.availableCents).toBe(150_00);
});

test("income-group categories are excluded from the plan", () => {
  const db = makeDb();
  addAccount(db, "a1", { openingBalanceCents: 0 });
  addGroup(db, "income", { isIncome: true, sortOrder: 0 });
  addGroup(db, "spending", { isIncome: false, sortOrder: 1 });
  addCategory(db, "salary", "income");
  addCategory(db, "food", "spending");

  addTxn(db, { id: "pay", accountId: "a1", categoryId: "salary", amountCents: 500_00, date: "2026-05-01" });

  const plan = computeBudgetPlan(db, "2026-05", TEST_TODAY);
  expect(plan.groups.map((g) => g.groupId)).toEqual(["spending"]);
  expect(findCat(plan, "salary")).toBeUndefined();
  expect(findCat(plan, "food")).toBeDefined();
  expect(plan.readyToAssign).toBe(500_00);
});

test("overspend: spending more than assigned yields negative available", () => {
  const db = makeDb();
  addAccount(db, "a1", { openingBalanceCents: 1_000_00 });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");

  assignBudget(db, { categoryId: "food", month: "2026-06", assignedCents: 50_00 });
  addTxn(db, { id: "big", accountId: "a1", categoryId: "food", amountCents: -80_00, date: "2026-06-12" });

  const food = findCat(computeBudgetPlan(db, "2026-06", TEST_TODAY), "food")!;
  expect(food.availableCents).toBe(-30_00);
});

test("assignBudget upserts without duplicates", () => {
  const db = makeDb();
  addGroup(db, "g1");
  addCategory(db, "food", "g1");

  assignBudget(db, { categoryId: "food", month: "2026-07", assignedCents: 100_00 });
  assignBudget(db, { categoryId: "food", month: "2026-07", assignedCents: 250_00 });

  const rows = db
    .select()
    .from(schema.budgets)
    .where(eq(schema.budgets.categoryId, "food"))
    .all();
  expect(rows).toHaveLength(1);
  expect(rows[0]!.assignedCents).toBe(250_00);
});

test("upcomingCents: future-this-month recurrences count, past-this-month excluded", () => {
  const db = makeDb();
  addAccount(db, "a1");
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  addCategory(db, "rent", "g1");
  addRecurrence(db, { id: "r1", accountId: "a1", categoryId: "food", amountCents: -50_00, nextDate: "2026-08-20" });
  addRecurrence(db, { id: "r2", accountId: "a1", categoryId: "food", amountCents: -30_00, nextDate: "2026-08-10" });
  addRecurrence(db, { id: "r3", accountId: "a1", categoryId: "rent", amountCents: -1000_00, nextDate: "2026-08-25" });
  addRecurrence(db, { id: "r4", accountId: "a1", categoryId: "food", amountCents: -70_00, nextDate: "2026-09-05" });

  const aug = computeBudgetPlan(db, "2026-08", TEST_TODAY);
  expect(findCat(aug, "food")!.upcomingCents).toBe(50_00);
  expect(findCat(aug, "rent")!.upcomingCents).toBe(1000_00);

  const sep = computeBudgetPlan(db, "2026-09", TEST_TODAY);
  expect(findCat(sep, "food")!.upcomingCents).toBe(70_00);
});

test("off-budget transfers move Ready-to-Assign; on↔on transfers do not", () => {
  const db = makeDb();
  addAccount(db, "a1", { openingBalanceCents: 1_000_00 });
  addAccount(db, "a2", { openingBalanceCents: 0 });
  addAccount(db, "off", { onBudget: false, openingBalanceCents: 0 });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");

  const baseline = computeBudgetPlan(db, "2026-04", TEST_TODAY).readyToAssign;
  expect(baseline).toBe(1_000_00);

  addTxn(db, { id: "on1", accountId: "a1", amountCents: -100_00, date: "2026-04-05", transferGroupId: "x" });
  addTxn(db, { id: "on2", accountId: "a2", amountCents: 100_00, date: "2026-04-05", transferGroupId: "x" });
  expect(computeBudgetPlan(db, "2026-04", TEST_TODAY).readyToAssign).toBe(baseline);

  // Only the on-budget leg counts, so Ready to Assign drops by the transfer.
  addTxn(db, { id: "out1", accountId: "a1", amountCents: -200_00, date: "2026-04-06", transferGroupId: "y" });
  addTxn(db, { id: "out2", accountId: "off", amountCents: 200_00, date: "2026-04-06", transferGroupId: "y" });
  expect(computeBudgetPlan(db, "2026-04", TEST_TODAY).readyToAssign).toBe(baseline - 200_00);
});


test("moveBudget moves assigned money between two envelopes and keeps RTA stable", () => {
  const db = makeDb();
  addAccount(db, "a1", { openingBalanceCents: 1_000_00 });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  addCategory(db, "rent", "g1");
  assignBudget(db, { categoryId: "food", month: "2026-01", assignedCents: 400_00 });
  assignBudget(db, { categoryId: "rent", month: "2026-01", assignedCents: 600_00 });

  const before = computeBudgetPlan(db, "2026-01", TEST_TODAY);
  expect(findCat(before, "food")!.assignedCents).toBe(400_00);
  expect(findCat(before, "rent")!.assignedCents).toBe(600_00);
  expect(before.readyToAssign).toBe(0);

  moveBudget(db, { month: "2026-01", fromCategoryId: "food", toCategoryId: "rent", amountCents: 150_00 });

  const after = computeBudgetPlan(db, "2026-01", TEST_TODAY);
  expect(findCat(after, "food")!.assignedCents).toBe(250_00);
  expect(findCat(after, "food")!.availableCents).toBe(250_00);
  expect(findCat(after, "rent")!.assignedCents).toBe(750_00);
  expect(findCat(after, "rent")!.availableCents).toBe(750_00);
  expect(after.readyToAssign).toBe(before.readyToAssign);
});

test("moveBudget from null pulls from Ready-to-Assign and drops RTA by the amount", () => {
  const db = makeDb();
  addAccount(db, "a1", { openingBalanceCents: 1_000_00 });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");

  const before = computeBudgetPlan(db, "2026-01", TEST_TODAY);
  expect(before.readyToAssign).toBe(1_000_00);
  expect(findCat(before, "food")!.assignedCents).toBe(0);

  moveBudget(db, { month: "2026-01", fromCategoryId: null, toCategoryId: "food", amountCents: 300_00 });

  const after = computeBudgetPlan(db, "2026-01", TEST_TODAY);
  expect(findCat(after, "food")!.assignedCents).toBe(300_00);
  expect(findCat(after, "food")!.availableCents).toBe(300_00);
  expect(after.readyToAssign).toBe(1_000_00 - 300_00);
});

test("moveBudget creates a missing destination envelope canonically", () => {
  const db = makeDb();
  addAccount(db, "a1", { openingBalanceCents: 1_000_00 });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  addCategory(db, "rent", "g1");
  assignBudget(db, { categoryId: "food", month: "2026-01", assignedCents: 500_00 });

  const { to } = moveBudget(db, { month: "2026-01", fromCategoryId: "food", toCategoryId: "rent", amountCents: 200_00 });
  expect(to).toEqual({ categoryId: "rent", month: "2026-01", assignedCents: 200_00 });

  const rows = db.select().from(schema.budgets).where(eq(schema.budgets.categoryId, "rent")).all();
  expect(rows).toHaveLength(1);
});

test("moveBudget creates a missing source envelope (goes negative)", () => {
  const db = makeDb();
  addAccount(db, "a1", { openingBalanceCents: 1_000_00 });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  addCategory(db, "rent", "g1");
  assignBudget(db, { categoryId: "rent", month: "2026-01", assignedCents: 500_00 });

  // Borrowing against a missing row creates it negative.
  const { from } = moveBudget(db, { month: "2026-01", fromCategoryId: "food", toCategoryId: "rent", amountCents: 100_00 });
  expect(from).toEqual({ categoryId: "food", month: "2026-01", assignedCents: -100_00 });
});

test("moveBudget is atomic: a bad destination rolls the source move back", () => {
  const db = makeDb();
  addAccount(db, "a1", { openingBalanceCents: 1_000_00 });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  assignBudget(db, { categoryId: "food", month: "2026-01", assignedCents: 400_00 });

  expect(() =>
    moveBudget(db, { month: "2026-01", fromCategoryId: "food", toCategoryId: "nope", amountCents: 150_00 }),
  ).toThrow(CategoryNotFoundError);

  const after = computeBudgetPlan(db, "2026-01", TEST_TODAY);
  expect(findCat(after, "food")!.assignedCents).toBe(400_00);
  expect(findCat(after, "food")!.availableCents).toBe(400_00);
  expect(db.select().from(schema.budgets).all()).toHaveLength(1);
});

test("moveBudget rejects a bad source category and a bad RTA-source move", () => {
  const db = makeDb();
  addAccount(db, "a1", { openingBalanceCents: 1_000_00 });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");

  expect(() =>
    moveBudget(db, { month: "2026-01", fromCategoryId: "ghost", toCategoryId: "food", amountCents: 100_00 }),
  ).toThrow(CategoryNotFoundError);
  expect(db.select().from(schema.budgets).all()).toHaveLength(0);
});

test("moveBudget refuses income-group categories as envelopes", () => {
  const db = makeDb();
  addAccount(db, "a1", { openingBalanceCents: 1_000_00 });
  addGroup(db, "income", { isIncome: true });
  addGroup(db, "g1");
  addCategory(db, "salary", "income");
  addCategory(db, "food", "g1");

  expect(() =>
    moveBudget(db, { month: "2026-01", fromCategoryId: "food", toCategoryId: "salary", amountCents: 50_00 }),
  ).toThrow(CategoryNotFoundError);
  expect(() =>
    moveBudget(db, { month: "2026-01", fromCategoryId: "salary", toCategoryId: "food", amountCents: 50_00 }),
  ).toThrow(CategoryNotFoundError);
});

test("moveBudget writes only the two budget rows it touches", () => {
  const db = makeDb();
  addAccount(db, "a1", { openingBalanceCents: 1_000_00 });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  addCategory(db, "rent", "g1");
  assignBudget(db, { categoryId: "food", month: "2026-01", assignedCents: 500_00 });

  moveBudget(db, { month: "2026-01", fromCategoryId: "food", toCategoryId: "rent", amountCents: 200_00 });

  const budgetKeys = db.select().from(schema.budgets).all().map((row) => `${row.categoryId}/${row.month}`).sort();
  expect(budgetKeys).toEqual(["food/2026-01", "rent/2026-01"]);
});


function ccpay(accountId: string): string {
  return canonicalCreditCardPaymentCategoryId(accountId);
}

// The payment detector reads the paired account's kind, so transferAccountId must be linked.
function addTransfer(
  db: Db,
  o: {
    group: string;
    from: string;
    to: string;
    amountCents: number;
    date: string;
  },
) {
  db.insert(schema.transactions)
    .values({
      id: `${o.group}-out`,
      accountId: o.from,
      amountCents: -o.amountCents,
      transferAccountId: o.to,
      transferGroupId: o.group,
      date: o.date,
      createdAt: at,
      updatedAt: at,
    })
    .run();
  db.insert(schema.transactions)
    .values({
      id: `${o.group}-in`,
      accountId: o.to,
      amountCents: o.amountCents,
      transferAccountId: o.from,
      transferGroupId: o.group,
      date: o.date,
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

test("categorized card spend raises its payment envelope by the spend", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 1_000_00 });
  addAccount(db, "icici", { kind: "credit_card" });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");

  assignBudget(db, { categoryId: "food", month: "2026-01", assignedCents: 500_00 });
  addTxn(db, { id: "swipe", accountId: "icici", categoryId: "food", amountCents: -400_00, date: "2026-01-10" });

  const plan = computeBudgetPlan(db, "2026-01", TEST_TODAY);
  const food = findCat(plan, "food")!;
  const pay = findCat(plan, ccpay("icici"))!;

  expect(food.activityCents).toBe(-400_00);
  expect(food.availableCents).toBe(100_00);
  expect(pay.activityCents).toBe(400_00);
  expect(pay.availableCents).toBe(400_00);
  expect(pay.isCreditCardPayment).toBe(true);
  expect(pay.categoryName).toBe("icici");
});

test("each card's payment envelope only tracks its own spend (multi-card isolation)", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 5_000_00 });
  addAccount(db, "icici", { kind: "credit_card" });
  addAccount(db, "hdfc", { kind: "credit_card" });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  addCategory(db, "fuel", "g1");
  assignBudget(db, { categoryId: "food", month: "2026-02", assignedCents: 1_000_00 });
  assignBudget(db, { categoryId: "fuel", month: "2026-02", assignedCents: 1_000_00 });

  addTxn(db, { id: "s1", accountId: "icici", categoryId: "food", amountCents: -300_00, date: "2026-02-01" });
  addTxn(db, { id: "s2", accountId: "hdfc", categoryId: "fuel", amountCents: -700_00, date: "2026-02-02" });

  const plan = computeBudgetPlan(db, "2026-02", TEST_TODAY);
  expect(findCat(plan, ccpay("icici"))!.availableCents).toBe(300_00);
  expect(findCat(plan, ccpay("hdfc"))!.availableCents).toBe(700_00);
  expect(findCat(plan, ccpay("icici"))!.activityCents).toBe(300_00);
  expect(findCat(plan, ccpay("hdfc"))!.activityCents).toBe(700_00);
});

test("a payment transfer into the card decrements its payment envelope", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 5_000_00 });
  addAccount(db, "icici", { kind: "credit_card" });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  assignBudget(db, { categoryId: "food", month: "2026-03", assignedCents: 500_00 });

  addTxn(db, { id: "swipe", accountId: "icici", categoryId: "food", amountCents: -300_00, date: "2026-03-05" });
  addTransfer(db, { group: "pay1", from: "cash", to: "icici", amountCents: 300_00, date: "2026-03-20" });

  const plan = computeBudgetPlan(db, "2026-03", TEST_TODAY);
  const pay = findCat(plan, ccpay("icici"))!;
  expect(pay.activityCents).toBe(0);
  expect(pay.availableCents).toBe(0);
});

test("a card payment from an off-budget account leaves the payment envelope alone", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 5_000_00 });
  addAccount(db, "savings", { onBudget: false, openingBalanceCents: 10_000_00 });
  addAccount(db, "icici", { kind: "credit_card" });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  assignBudget(db, { categoryId: "food", month: "2026-03", assignedCents: 500_00 });
  addTxn(db, { id: "swipe", accountId: "icici", categoryId: "food", amountCents: -300_00, date: "2026-03-05" });
  // Money that was never budgeted pays the bill: the envelope keeps its 300.
  addTransfer(db, { group: "pay-off", from: "savings", to: "icici", amountCents: 300_00, date: "2026-03-20" });

  const pay = findCat(computeBudgetPlan(db, "2026-03", TEST_TODAY), ccpay("icici"))!;
  expect(pay.activityCents).toBe(300_00);
  expect(pay.availableCents).toBe(300_00);
});

test("a past month's Ready to Assign counts no money that arrived later", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 1_000_00 });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  assignBudget(db, { categoryId: "food", month: "2026-01", assignedCents: 400_00 });
  const before = computeBudgetPlan(db, "2026-01", TEST_TODAY).readyToAssign;
  addTxn(db, { id: "salary", accountId: "cash", amountCents: 50_000_00, date: "2026-03-01" });

  expect(before).toBe(600_00);
  expect(computeBudgetPlan(db, "2026-01", TEST_TODAY).readyToAssign).toBe(600_00);
  expect(computeBudgetPlan(db, "2026-03", TEST_TODAY).readyToAssign).toBe(50_600_00);
});

test("uncategorized card spend is inert — nothing moves into the payment envelope", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 1_000_00 });
  addAccount(db, "icici", { kind: "credit_card" });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");

  // Swipe with no category: there's no source envelope to move money from.
  addTxn(db, { id: "raw", accountId: "icici", categoryId: null, amountCents: -250_00, date: "2026-04-08" });

  const plan = computeBudgetPlan(db, "2026-04", TEST_TODAY);
  const pay = findCat(plan, ccpay("icici"))!;
  expect(pay.activityCents).toBe(0);
  expect(pay.availableCents).toBe(0);
});

test("a funded spend leaves Ready to Assign alone whether it rides cash or a card", () => {
  // The card's debt is not cash the plan can assign, so Ready to Assign must not differ from the bank-account case.
  function setup(onCard: boolean) {
    const db = makeDb();
    addAccount(db, "a1", { openingBalanceCents: 1_000_00 });
    addAccount(db, "icici", { kind: "credit_card" });
    addGroup(db, "g1");
    addCategory(db, "food", "g1");
    assignBudget(db, { categoryId: "food", month: "2026-05", assignedCents: 500_00 });
    addTxn(db, { id: "s", accountId: onCard ? "icici" : "a1", categoryId: "food", amountCents: -400_00, date: "2026-05-09" });
    return computeBudgetPlan(db, "2026-05", TEST_TODAY);
  }
  const cash = setup(false);
  const card = setup(true);
  expect(cash.readyToAssign).toBe(500_00);
  expect(card.readyToAssign).toBe(500_00);
  expect(findCat(card, "food")!.availableCents).toBe(100_00);
  expect(findCat(card, ccpay("icici"))!.availableCents).toBe(400_00);
});

test("credit overspending stays card debt: the payment envelope and Ready to Assign do not move", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 1_000_00 });
  addAccount(db, "icici", { kind: "credit_card" });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  addTxn(db, { id: "swiggy", accountId: "icici", categoryId: "food", amountCents: -850_00, date: "2026-07-05" });

  const july = computeBudgetPlan(db, "2026-07", TEST_TODAY);
  expect(findCat(july, "food")).toMatchObject({ availableCents: -850_00, creditOverspentCents: 850_00, cashOverspentCents: 0, status: "overspent_card" });
  expect(findCat(july, ccpay("icici"))!.availableCents).toBe(0);
  expect(july.readyToAssign).toBe(1_000_00);

  const august = computeBudgetPlan(db, "2026-08", TEST_TODAY);
  expect(findCat(august, "food")!.availableCents).toBe(0);
  expect(august.readyToAssign).toBe(1_000_00);
});

test("Ready to Assign is its published parts: cash minus Available minus card overspending minus later months", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 1_000_00 });
  addAccount(db, "icici", { kind: "credit_card" });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  addCategory(db, "rent", "g1");
  assignBudget(db, { categoryId: "rent", month: "2026-07", assignedCents: 300_00 });
  addTxn(db, { id: "rent-paid", accountId: "cash", categoryId: "rent", amountCents: -100_00, date: "2026-07-02" });
  addTxn(db, { id: "swiggy", accountId: "icici", categoryId: "food", amountCents: -850_00, date: "2026-07-05" });
  assignBudget(db, { categoryId: "rent", month: "2026-08", assignedCents: 200_00 });

  const plan = computeBudgetPlan(db, "2026-07", "2026-07-20");
  expect(plan.readyToAssignParts).toEqual({ cashCents: 900_00, availableCents: -650_00, creditOverspentCents: 850_00, laterAssignedCents: 200_00 });
  const { cashCents, availableCents, creditOverspentCents, laterAssignedCents } = plan.readyToAssignParts;
  expect(cashCents - availableCents - creditOverspentCents - laterAssignedCents).toBe(plan.readyToAssign);
  expect(availableCents).toBe(plan.totals.availableCents);
});

test("covering credit overspending moves the money into the card's payment envelope", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 1_000_00 });
  addAccount(db, "icici", { kind: "credit_card" });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  addTxn(db, { id: "swiggy", accountId: "icici", categoryId: "food", amountCents: -850_00, date: "2026-07-05" });
  moveBudget(db, { month: "2026-07", fromCategoryId: null, toCategoryId: "food", amountCents: 850_00 });

  const plan = computeBudgetPlan(db, "2026-07", TEST_TODAY);
  expect(findCat(plan, "food")).toMatchObject({ availableCents: 0, creditOverspentCents: 0, status: "empty" });
  expect(findCat(plan, ccpay("icici"))).toMatchObject({ activityCents: 850_00, availableCents: 850_00 });
  expect(plan.readyToAssign).toBe(150_00);
});

test("cash overspending resets the envelope and comes out of next month's Ready to Assign", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 1_000_00 });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  assignBudget(db, { categoryId: "food", month: "2026-07", assignedCents: 100_00 });
  addTxn(db, { id: "dinner", accountId: "cash", categoryId: "food", amountCents: -400_00, date: "2026-07-05" });

  const july = computeBudgetPlan(db, "2026-07", TEST_TODAY);
  expect(findCat(july, "food")).toMatchObject({ availableCents: -300_00, cashOverspentCents: 300_00, creditOverspentCents: 0 });
  expect(july.readyToAssign).toBe(900_00);

  const august = computeBudgetPlan(db, "2026-08", TEST_TODAY);
  expect(findCat(august, "food")!.availableCents).toBe(0);
  expect(august.readyToAssign).toBe(600_00);
});

test("a mixed deficit counts the cash spending first", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 1_000_00 });
  addAccount(db, "icici", { kind: "credit_card" });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  assignBudget(db, { categoryId: "food", month: "2026-07", assignedCents: 100_00 });
  addTxn(db, { id: "cash", accountId: "cash", categoryId: "food", amountCents: -150_00, date: "2026-07-02" });
  addTxn(db, { id: "card", accountId: "icici", categoryId: "food", amountCents: -200_00, date: "2026-07-03" });

  const plan = computeBudgetPlan(db, "2026-07", TEST_TODAY);
  expect(findCat(plan, "food")).toMatchObject({ availableCents: -250_00, cashOverspentCents: 150_00, creditOverspentCents: 100_00 });
  expect(findCat(plan, ccpay("icici"))!.availableCents).toBe(100_00);
});

test("existing card debt does not reduce Ready to Assign", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 3_00_000_00 });
  addAccount(db, "icici", { kind: "credit_card", openingBalanceCents: -48_000_00 });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  expect(computeBudgetPlan(db, "2026-07", TEST_TODAY).readyToAssign).toBe(3_00_000_00);
});

test("lazy payment-category creation is idempotent: two computations, one category", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 1_000_00 });
  addAccount(db, "icici", { kind: "credit_card" });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");

  computeBudgetPlan(db, "2026-06", TEST_TODAY);
  computeBudgetPlan(db, "2026-06", TEST_TODAY);

  const catId = ccpay("icici");
  const groupId = canonicalCreditCardPaymentsGroupId();
  const rows = db.select().from(schema.categories).where(eq(schema.categories.id, catId)).all();
  expect(rows).toHaveLength(1);
  expect(rows[0]!.groupId).toBe(groupId);
  expect(rows[0]!.name).toBe("icici");

  const groupRows = db.select().from(schema.categoryGroups).where(eq(schema.categoryGroups.id, groupId)).all();
  expect(groupRows).toHaveLength(1);
  expect(groupRows[0]!.name).toBe("Credit card payments");
});

test("moveBudget covers a red payment envelope (overspend routed through a card)", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 2_000_00 });
  addAccount(db, "icici", { kind: "credit_card" });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  addCategory(db, "fuel", "g1");
  assignBudget(db, { categoryId: "food", month: "2026-07", assignedCents: 200_00 });
  assignBudget(db, { categoryId: "fuel", month: "2026-07", assignedCents: 100_00 });

  addTxn(db, { id: "swipe", accountId: "icici", categoryId: "food", amountCents: -200_00, date: "2026-07-02" });
  addTransfer(db, { group: "p", from: "cash", to: "icici", amountCents: 250_00, date: "2026-07-15" });

  const before = computeBudgetPlan(db, "2026-07", TEST_TODAY);
  const payBefore = findCat(before, ccpay("icici"))!;
  expect(payBefore.availableCents).toBe(-50_00);

  // Food cannot cover it: its card spend would become unfunded and shrink the same envelope.
  moveBudget(db, { month: "2026-07", fromCategoryId: "fuel", toCategoryId: ccpay("icici"), amountCents: 50_00 });

  const after = computeBudgetPlan(db, "2026-07", TEST_TODAY);
  const payAfter = findCat(after, ccpay("icici"))!;
  expect(payAfter.availableCents).toBe(0);
  expect(findCat(after, "fuel")!.assignedCents).toBe(100_00 - 50_00);
});
