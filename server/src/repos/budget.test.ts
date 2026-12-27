import { eq } from "drizzle-orm";
import { expect, test } from "vitest";

import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import {
  canonicalCreditCardPaymentCategoryId,
  canonicalCreditCardPaymentsGroupId,
} from "../canonical_ids.ts";
import { assignBudget, computeBudgetPlan, moveBudget, CategoryNotFoundError } from "./budget.ts";
import { applyAutoAssign } from "./auto_assign.ts";
import { migratedTestDb } from "../db/test_database.ts";

const makeDb = (): Db => migratedTestDb();

const at = 1_700_000_000_000;
const TEST_TODAY = "2026-08-15";

function addAccount(
  db: Db,
  id: string,
  o: { openingBalanceCents?: number; kind?: schema.AccountKind } = {},
) {
  db.insert(schema.accounts)
    .values({
      id,
      name: id,
      kind: o.kind ?? "checking",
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
  o: { id: string; accountId: string; categoryId: string; amountCents: number; nextDueDate: string },
) {
  db.insert(schema.recurrences)
    .values({
      id: o.id,
      accountId: o.accountId,
      categoryId: o.categoryId,
      amountCents: o.amountCents,
      name: o.id,
      cadence: "monthly",
      nextDueDate: o.nextDueDate,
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

test("income categories are never envelopes", () => {
  const db = makeDb();
  addAccount(db, "a1");
  addGroup(db, "income", { isIncome: true });
  addGroup(db, "spending");
  addCategory(db, "salary", "income");
  addCategory(db, "food", "spending");
  addTxn(db, { id: "pay", accountId: "a1", categoryId: "salary", amountCents: 500_00, date: "2026-05-01" });

  const month = "2026-05";
  expect(() => assignBudget(db, { categoryId: "salary", month, assignedCents: 500 })).toThrow();
  expect(() => moveBudget(db, { month, fromCategoryId: "food", toCategoryId: "salary", amountCents: 50_00 })).toThrow(CategoryNotFoundError);
  expect(() => moveBudget(db, { month, fromCategoryId: "salary", toCategoryId: "food", amountCents: 50_00 })).toThrow(CategoryNotFoundError);
  expect(db.select().from(schema.budgets).all()).toEqual([]);
  const plan = computeBudgetPlan(db, month, TEST_TODAY);
  expect(plan.groups.map((g) => g.groupId)).toEqual(["spending"]);
  expect(plan.readyToAssign).toBe(500_00);
});

test("a move takes from one envelope, or from Ready to Assign, and gives to another", () => {
  const db = makeDb();
  addAccount(db, "a1", { openingBalanceCents: 1_000_00 });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  addCategory(db, "rent", "g1");
  const month = "2026-01";
  moveBudget(db, { month, fromCategoryId: null, toCategoryId: "food", amountCents: 300_00 });
  // Rent has no row yet, so lending from it starts one below zero.
  expect(moveBudget(db, { month, fromCategoryId: "rent", toCategoryId: "food", amountCents: 100_00 }))
    .toMatchObject({ from: { categoryId: "rent", assignedCents: -100_00 }, to: { categoryId: "food", assignedCents: 400_00 } });
  expect(computeBudgetPlan(db, month, TEST_TODAY).readyToAssign).toBe(700_00);
});

test("upcomingCents: every unpaid occurrence ahead in the month counts; ones past today this month do not", () => {
  const db = makeDb();
  addAccount(db, "a1");
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  addCategory(db, "rent", "g1");
  addRecurrence(db, { id: "r1", accountId: "a1", categoryId: "food", amountCents: -50_00, nextDueDate: "2026-08-20" });
  addRecurrence(db, { id: "r2", accountId: "a1", categoryId: "food", amountCents: -30_00, nextDueDate: "2026-08-10" });
  addRecurrence(db, { id: "r3", accountId: "a1", categoryId: "rent", amountCents: -1000_00, nextDueDate: "2026-08-25" });
  addRecurrence(db, { id: "r4", accountId: "a1", categoryId: "food", amountCents: -70_00, nextDueDate: "2026-09-05" });

  const aug = computeBudgetPlan(db, "2026-08", TEST_TODAY);
  expect(findCat(aug, "food")!.upcomingCents).toBe(50_00);
  expect(findCat(aug, "rent")!.upcomingCents).toBe(1000_00);

  // September holds r1 and r2's next monthly occurrences beside r4.
  const sep = computeBudgetPlan(db, "2026-09", TEST_TODAY);
  expect(findCat(sep, "food")!.upcomingCents).toBe(50_00 + 30_00 + 70_00);
});

const ccpay = canonicalCreditCardPaymentCategoryId;

test("credit overspending stays card debt until it is covered, on the card that was used", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 1_000_00 });
  addAccount(db, "icici", { kind: "credit_card" });
  addAccount(db, "hdfc", { kind: "credit_card" });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  addTxn(db, { id: "swiggy", accountId: "icici", categoryId: "food", amountCents: -850_00, date: "2026-07-05" });

  const july = computeBudgetPlan(db, "2026-07", TEST_TODAY);
  expect(findCat(july, "food")).toMatchObject({ availableCents: -850_00, creditOverspentCents: 850_00, cashOverspentCents: 0, status: "overspent_card" });
  expect(july.readyToAssignParts).toEqual({ cashCents: 1_000_00, availableCents: -850_00, creditOverspentCents: 850_00, laterAssignedCents: 0 });
  expect(july.readyToAssign).toBe(1_000_00);
  const august = computeBudgetPlan(db, "2026-08", TEST_TODAY);
  expect([findCat(august, "food")!.availableCents, august.readyToAssign]).toEqual([0, 1_000_00]);

  moveBudget(db, { month: "2026-07", fromCategoryId: null, toCategoryId: "food", amountCents: 850_00 });
  const covered = computeBudgetPlan(db, "2026-07", TEST_TODAY);
  expect(findCat(covered, "food")).toMatchObject({ availableCents: 0, creditOverspentCents: 0, status: "empty" });
  expect(findCat(covered, ccpay("icici"))).toMatchObject({ categoryName: "icici", isCreditCardPayment: true, activityCents: 850_00, availableCents: 850_00 });
  expect(findCat(covered, ccpay("hdfc"))!.availableCents).toBe(0);
  expect(covered.readyToAssign).toBe(150_00);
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

test("a legacy card can be read without writes and its first assignment creates exactly one envelope", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 1_000_00 });
  addAccount(db, "icici", { kind: "credit_card" });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");

  computeBudgetPlan(db, "2026-06", TEST_TODAY);
  computeBudgetPlan(db, "2026-06", TEST_TODAY);

  const catId = ccpay("icici");
  const groupId = canonicalCreditCardPaymentsGroupId();
  expect(db.select().from(schema.categories).where(eq(schema.categories.id, catId)).get()).toBeUndefined();
  assignBudget(db, { month: "2026-06", categoryId: catId, assignedCents: 100 });
  const rows = db.select().from(schema.categories).where(eq(schema.categories.id, catId)).all();
  expect(rows).toHaveLength(1);
  expect(rows[0]!.groupId).toBe(groupId);
  expect(rows[0]!.name).toBe("icici");

  const groupRows = db.select().from(schema.categoryGroups).where(eq(schema.categoryGroups.id, groupId)).all();
  expect(groupRows).toHaveLength(1);
  expect(groupRows[0]!.name).toBe("Credit card payments");
});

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

test("moving debt from one card to another pays neither from its envelope", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 5_000_00 });
  addAccount(db, "icici", { kind: "credit_card" });
  addAccount(db, "hdfc", { kind: "credit_card" });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  assignBudget(db, { categoryId: "food", month: "2026-03", assignedCents: 500_00 });
  addTxn(db, { id: "swipe", accountId: "icici", categoryId: "food", amountCents: -300_00, date: "2026-03-05" });
  addTransfer(db, { group: "balance-transfer", from: "hdfc", to: "icici", amountCents: 300_00, date: "2026-03-20" });

  const plan = computeBudgetPlan(db, "2026-03", TEST_TODAY);
  expect(findCat(plan, ccpay("icici"))!.availableCents).toBe(300_00);
  expect(findCat(plan, ccpay("hdfc"))!.availableCents).toBe(0);
});

test("a card refund on its own is not negative overspending", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 1_000_00 });
  addAccount(db, "icici", { kind: "credit_card" });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  addTxn(db, { id: "refund", accountId: "icici", categoryId: "food", amountCents: 50_00, date: "2026-07-05" });

  const plan = computeBudgetPlan(db, "2026-07", TEST_TODAY);
  expect(findCat(plan, "food")).toMatchObject({ availableCents: 50_00, creditOverspentCents: 0 });
  expect(plan.readyToAssignParts.creditOverspentCents).toBe(0);
});

test("average spending covers at most the last 12 months", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 5_000_00 });
  addGroup(db, "g1");
  addCategory(db, "food", "g1");
  addTxn(db, { id: "old", accountId: "cash", categoryId: "food", amountCents: -9_999_00, date: "2025-01-31" });
  addTxn(db, { id: "first", accountId: "cash", categoryId: "food", amountCents: -120_00, date: "2025-02-01" });
  addTxn(db, { id: "last", accountId: "cash", categoryId: "food", amountCents: -240_00, date: "2026-01-31" });
  addTxn(db, { id: "now", accountId: "cash", categoryId: "food", amountCents: -9_999_00, date: "2026-02-01" });
  // Something every month, or the history would start after the gap.
  addCategory(db, "rent", "g1");
  for (let i = 1; i <= 12; i++) addTxn(db, { id: `rent-${i}`, accountId: "cash", categoryId: "rent", amountCents: -100, date: `2025-${String(i).padStart(2, "0")}-10` });

  applyAutoAssign(db, { month: "2026-02", today: TEST_TODAY, strategy: "average_spent" });
  expect(findCat(computeBudgetPlan(db, "2026-02", TEST_TODAY), "food")!.assignedCents).toBe(30_00);
});

test("averages start after the last empty month, so an old import does not dilute them", () => {
  const db = makeDb();
  addAccount(db, "cash", { openingBalanceCents: 5_000_00 });
  addAccount(db, "old");
  addGroup(db, "g1");
  for (const id of ["food", "loan", "house"]) addCategory(db, id, "g1");
  // The old project ends in January, February is empty and the household starts in March.
  for (const date of ["2025-11-10", "2025-12-10", "2026-01-31"]) {
    addTxn(db, { id: `house-${date}`, accountId: "old", categoryId: "house", amountCents: -9_000_00, date });
    addTxn(db, { id: `loan-${date}`, accountId: "old", categoryId: "loan", amountCents: -700_00, date });
  }
  for (const month of ["2026-03", "2026-04", "2026-05"]) {
    addTxn(db, { id: `food-${month}`, accountId: "cash", categoryId: "food", amountCents: -100_00, date: `${month}-05` });
    addTxn(db, { id: `loan-${month}`, accountId: "cash", categoryId: "loan", amountCents: -80_00, date: `${month}-05` });
    assignBudget(db, { categoryId: "food", month, assignedCents: 120_00 });
  }
  const average = (month: string, strategy: "average_spent" | "average_assigned") => {
    applyAutoAssign(db, { month, today: TEST_TODAY, strategy });
    const plan = computeBudgetPlan(db, month, TEST_TODAY);
    return ["food", "loan", "house"].map((id) => findCat(plan, id)!.assignedCents);
  };
  expect(average("2026-06", "average_spent")).toEqual([100_00, 80_00, 0]);
  expect(average("2026-06", "average_assigned")).toEqual([120_00, 0, 0]);
  applyAutoAssign(db, { month: "2026-06", today: TEST_TODAY, strategy: "reset_assigned" });
  // Planning past an empty June still uses March to May, and counts June as a month without spending.
  expect(average("2026-07", "average_spent")).toEqual([75_00, 60_00, 0]);
});
