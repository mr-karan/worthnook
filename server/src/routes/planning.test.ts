import { afterEach, expect, test, vi } from "vitest";
import { accounts, budgets, categories, categoryGroups, categoryTargets, recurrences, transactions } from "../db/schema.ts";
import { applyPlan, previewPlan } from "../repos/planning.ts";
import { send, testApp } from "../test_support.ts";

const month = "2026-12";
const date = month + "-12";
afterEach(() => vi.useRealTimers());

function ledger(cash = 37_500_00) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(date + "T12:00:00Z"));
  const { db, app } = testApp();
  db.insert(accounts).values({ id: "bank", name: "Bank", openingBalanceCents: cash, createdAt: 1 }).run();
  db.insert(categoryGroups).values({ id: "g", name: "Plan" }).run();
  db.insert(categories).values(["Dining", "Rent", "Trip"].map((id, sortOrder) => ({ id, groupId: "g", name: id, sortOrder }))).run();
  db.insert(budgets).values({ month, categoryId: "Rent", assignedCents: 25_000_00 }).run();
  db.insert(recurrences).values({ id: "rent", name: "Lease", categoryId: "Rent", accountId: "bank",
    amountCents: -25_000_00, nextDueDate: month + "-10", cadence: "monthly", anchorDay: 10 }).run();
  const preview = (scenario: unknown) => send(app, "POST", "/api/v1/budget/preview", { month, scenario });
  const apply = ({ scenario, revision }: { scenario: unknown; revision: string }) =>
    send(app, "POST", "/api/v1/budget/apply", { month, scenario, revision });
  const compare = (options: unknown) => send(app, "POST", "/api/v1/budget/compare", { month, options });
  return { db, preview, compare, apply, count: () => db.$client.query("SELECT total_changes() AS n").get() };
}

test("comparison shares one starting balance, and choosing an option invalidates the other two", async () => {
  const { compare, apply, count } = ledger();
  const options = [1, 3, 6].map(months => ({ name: String(months),
    scenario: { kind: "purchase", categoryId: "Dining", amountCents: 3_000_00, months } }));
  const before = count();
  for (const invalid of [options.slice(1, 2), [...options, options[0]], [options[0], options[0]]]) {
    expect((await compare(invalid)).status).toBe(400);
  }
  const { body } = await compare(options);
  expect(count()).toEqual(before);
  expect(JSON.parse(decodeURIComponent(body.reviewPath.split("#compare=")[1]))).toEqual({ month, options });
  const [one, three, six] = body.options;
  expect(one.preview.readyAfterCents).toBe(9_500_00);
  expect(three.preview.readyAfterCents).toBe(3_500_00);
  expect(six.preview).toMatchObject({ shortCents: 5_500_00, canApply: false });
  expect((await apply(three.preview)).body.readyToAssign).toBe(3_500_00);
  expect((await apply(one.preview)).status).toBe(409);
  expect((await apply(six.preview)).status).toBe(409);
});

test("a failure on the second assignment rolls back the entire plan", () => {
  const { db } = ledger();
  const before = db.select().from(budgets).all();
  const preview = previewPlan(db, { month, scenario: { kind: "assign", assignments: [
    { categoryId: "Dining", assignedCents: 700 }, { categoryId: "Trip", assignedCents: 200 },
  ] } });
  db.$client.run(`CREATE TRIGGER fail_second BEFORE INSERT ON budgets
    WHEN NEW.category_id = 'Trip' AND EXISTS (SELECT 1 FROM budgets WHERE category_id = 'Dining')
    BEGIN SELECT RAISE(ABORT, 'second assignment failed'); END`);
  expect(() => applyPlan(db, preview)).toThrow();
  expect(db.select().from(budgets).all()).toEqual(before);
});

test("cover uses ready money before rent, including when rent is overdue; retry and stale undo cannot apply", async () => {
  const { db, preview, apply, count } = ledger();
  db.insert(transactions).values({ id: "food", accountId: "bank", categoryId: "Dining", amountCents: -500_00, date }).run();
  const before = count();
  const { body } = await preview({ kind: "cover", categoryId: "Dining" });
  expect(count()).toEqual(before);
  expect(body).toMatchObject({ canApply: true, readyBeforeCents: 12_500_00, readyAfterCents: 12_000_00,
    changes: [{ categoryId: "Dining", beforeCents: -500_00, afterCents: 0 }] });
  const result = await apply(body);
  expect(result.body.readyToAssign).toBe(12_000_00);
  expect((await apply(body)).status).toBe(409);
  expect((await apply(result.body.undo)).body.readyToAssign).toBe(12_500_00);
  expect((await apply(result.body.undo)).status).toBe(409);
  expect((await preview({ ...body.scenario, fromCategoryId: "Rent" })).body).toMatchObject({ shortCents: 500_00, canApply: false });
});

test("purchase preserves bill money and savings until explicitly chosen, then shows a pace and funds only the gap", async () => {
  const { db, preview, apply } = ledger(31_000_00);
  db.insert(budgets).values({ month, categoryId: "Trip", assignedCents: 6_000_00 }).run();
  db.insert(categoryTargets).values({ categoryId: "Trip", kind: "by_date", amountCents: 24_000_00, dueDate: "2027-03-31" }).run();
  const scenario = { kind: "purchase", categoryId: "Dining", amountCents: 3_000_00 };
  expect((await preview(scenario)).body).toMatchObject({ shortCents: 3_000_00, canApply: false });
  const { body } = await preview({ ...scenario, fromCategoryId: "Trip" });
  expect(body.changes).toContainEqual(expect.objectContaining({ categoryId: "Trip", goalDelayDays: 16, monthlyPaceCents: 6_000_00 }));
  expect(JSON.parse(decodeURIComponent(body.reviewPath.split("#review=")[1]))).toEqual({ month, scenario: body.scenario });
  expect((await apply(body)).status).toBe(200);
  expect(db.select().from(transactions).all()).toEqual([]);
  expect((await preview(scenario)).body).toMatchObject({ canApply: false, shortCents: 0, changes: [{ beforeCents: 3_000_00, afterCents: 0 }] });
});

test("payday fills overdue and later bills in order, avoids counting a target twice, and ignores expected deposits", async () => {
  const { db, preview, apply } = ledger(28_000_00);
  db.update(budgets).set({ assignedCents: 0 }).run();
  db.insert(categoryTargets).values({ categoryId: "Rent", kind: "monthly", behavior: "refill", amountCents: 25_000_00 }).run();
  db.insert(recurrences).values([
    { id: "b", name: "Hotel", categoryId: "Trip", accountId: "bank", amountCents: -5_000_00, nextDueDate: month + "-17", cadence: "monthly" },
    { id: "pay", name: "Salary", accountId: "bank", amountCents: 1_00_000_00, nextDueDate: month + "-25", cadence: "monthly" },
  ]).run();
  const { body } = await preview({ kind: "payday" });
  expect(body).toMatchObject({ canApply: true, readyAfterCents: 0, shortCents: 2_000_00 });
  expect(body.changes).toEqual(expect.arrayContaining([
    expect.objectContaining({ categoryId: "Rent", assignedCents: 25_000_00 }),
    expect.objectContaining({ categoryId: "Trip", assignedCents: 3_000_00 }),
  ]));
  expect((await apply(body)).body.readyToAssign).toBe(0);
});

test("custom plans validate all rows, bind the exact terms, reject stale funding and undo the entire batch", async () => {
  const { db, preview, apply } = ledger();
  const a = { categoryId: "Dining", assignedCents: 1200 };
  const b = { categoryId: "Trip", assignedCents: 3400 };
  const scenario = { kind: "assign", assignments: [a, b] };
  for (const assignments of [[], [a, a], [{ ...a, other: 1 }], [{ ...b, assignedCents: 0.4 }]]) {
    expect((await preview({ ...scenario, assignments })).status).toBe(400);
  }
  const { body } = await preview(scenario);
  expect((await apply({ ...body, scenario: { ...scenario, assignments: [a] } })).status).toBe(409);
  db.insert(transactions).values({ id: "fee", accountId: "bank", amountCents: -20, date }).run();
  expect((await apply(body)).status).toBe(409);
  expect(db.select().from(budgets).all()).toHaveLength(1);
  const fresh = await preview(scenario);
  const applied = await apply(fresh.body);
  expect(applied.body.changes).toHaveLength(2);
  expect((await apply(applied.body.undo)).body.readyToAssign).toBe(fresh.body.readyBeforeCents);
});

test("payday covers card purchases through spending envelopes before topping up past card debt", async () => {
  const { db, preview, apply } = ledger(28_000_00);
  db.insert(accounts).values({ id: "card", name: "Card", kind: "credit_card", openingBalanceCents: -1_000_00, paymentDueDay: 23 }).run();
  db.insert(transactions).values({ id: "card-expense", accountId: "card", categoryId: "Dining", amountCents: -500_00, date }).run();
  const { body } = await preview({ kind: "payday" });
  expect(body.changes).toContainEqual(expect.objectContaining({ categoryName: "Card", afterCents: 1_500_00, assignedCents: 1_000_00 }));
  expect(body.readyAfterCents).toBe(1_500_00);
  const saved = await apply(body);
  expect(saved.body.readyToAssign).toBe(body.readyAfterCents);
  expect((await preview({ kind: "payday" })).body.changes).toEqual([]);
  expect((await apply(saved.body.undo)).body.readyToAssign).toBe(body.readyBeforeCents);
});

test("payday uses past spending for unplanned categories, counting this month's purchases and rollover once", async () => {
  const { db, preview, apply } = ledger();
  db.insert(budgets).values({ month: "2026-11", categoryId: "Dining", assignedCents: 2_300_00 }).run();
  db.insert(transactions).values([
    { id: "dinner", accountId: "bank", categoryId: "Dining", amountCents: -2_000_00, date: "2026-11-14" },
    { id: "lunch", accountId: "bank", categoryId: "Dining", amountCents: -200_00, date },
  ]).run();
  const { body } = await preview({ kind: "payday" });
  expect(body.changes).toMatchObject([{ categoryName: "Dining", reason: "average", assignedCents: 1_700_00, afterCents: 1_800_00 }]);
  expect((await apply(body)).status).toBe(200);
  expect((await preview({ kind: "payday" })).body.changes).toEqual([]);
});

test("a repeated purchase reserves its full cost up front, with no credit for future income", async () => {
  const { db, preview, apply } = ledger(26_000_00);
  db.insert(transactions).values({ id: "future", accountId: "bank", amountCents: 90_000_00, date: "2026-12-25" }).run();
  const request = { kind: "purchase", categoryId: "Dining", amountCents: 200_00, months: 6 };
  expect((await preview({ ...request, months: 13 })).status).toBe(400);
  expect((await preview({ ...request, amountCents: Number.MAX_SAFE_INTEGER })).status).toBe(400);
  const { body } = await preview(request);
  expect(body).toMatchObject({ shortCents: 200_00, purchaseTotalCents: 1200_00, canApply: false });
  expect((await apply(body)).status).toBe(422);
  const fit = (await preview({ ...request, months: 5 })).body;
  expect(fit).toMatchObject({ canApply: true, shortCents: 0, purchaseTotalCents: 1_000_00 });
  expect((await apply(fit)).status).toBe(200);
});

test("payday and a purchase use only money that is here and not held for a bill", async () => {
  const { db, preview } = ledger(26_000_00);
  expect((await preview({ kind: "purchase", categoryId: "Rent", amountCents: 700_00 })).body)
    .toMatchObject({ canApply: true, shortCents: 0, changes: [{ categoryId: "Rent", assignedCents: 25_700_00 }] });
  db.insert(categoryTargets).values({ categoryId: "Trip", kind: "monthly", behavior: "set_aside", amountCents: 5_000_00 }).run();
  db.insert(transactions).values({ id: "future", accountId: "bank", amountCents: 90_000_00, date: "2026-12-25" }).run();
  expect((await preview({ kind: "payday" })).body)
    .toMatchObject({ canApply: true, changes: [{ categoryId: "Trip", assignedCents: 1_000_00 }] });
});
