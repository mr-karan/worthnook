import { afterEach, expect, test, vi } from "vitest";
import * as s from "../db/schema.ts";
import { send, testApp } from "../test_support.ts";
import { forecast, goals, spendingRoom } from "./outlook.ts";
import { recurringReport } from "./recurring.ts";

afterEach(() => vi.useRealTimers());

function ledger() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-04-10T12:00:00Z"));
  const { app, db } = testApp();
  db.insert(s.accounts).values({ id: "bank", name: "Bank", openingBalanceCents: 100000 }).run();
  db.insert(s.categoryGroups).values({ id: "g", name: "Home" }).run();
  db.insert(s.categories).values(["trip", "food"].map(id => ({ id, name: id, groupId: "g" }))).run();
  const charge = (id: string, date: string, amountCents: number, categoryId: string | null = "food") =>
    db.insert(s.transactions).values({ id, payeeName: "Shop", accountId: "bank", date, amountCents, categoryId }).run();
  const schedule = (id: string, nextDueDate: string, amountCents: number) => db.insert(s.recurrences).values({
    id, nextDueDate, name: id, payeeName: "Shop", accountId: "bank", amountCents, cadence: "monthly",
    categoryId: amountCents < 0 ? "food" : null,
  }).run();
  return { app, db, charge, schedule };
}

test("protect bills, unassigned cash and goals once, even with future income already entered", () => {
  const { db, charge, schedule } = ledger();
  db.insert(s.budgets).values([{ month: "2026-04", categoryId: "food", assignedCents: 50000 },
    { month: "2026-04", categoryId: "trip", assignedCents: 60000 }]).run();
  db.insert(s.categoryTargets).values({ categoryId: "trip", kind: "by_date", dueDate: "2026-08-10", amountCents: 60000 }).run();
  expect(spendingRoom(db)).toMatchObject({ availableCents: 40000, days: 21, payday: null });
  schedule("rent", "2026-04-12", -10000);
  db.update(s.recurrences).set({ categoryId: null }).run();
  charge("salary", "2026-04-20", 100000, null);
  expect(spendingRoom(db)).toMatchObject({ availableCents: 30000, days: 10, dailyCents: 3000, through: "2026-04-19" });
});

test("a goal that starts later is paced from its first month", () => {
  const { db } = ledger();
  db.insert(s.categoryTargets).values({ categoryId: "trip", kind: "by_date", dueDate: "2026-11-20", amountCents: 40000, startMonth: "2026-08" }).run();
  expect(goals(db)[0]).toMatchObject({ dueDate: "2026-11-20", starts: "2026-08-01", requiredCents: 10000, gapCents: 40000, completion: "2026-11-01" });
  expect(goals(db, "trip", 40000)[0]?.completion).toBe("2026-08-01");
  db.update(s.categoryTargets).set({ startMonth: "2026-04" }).run();
  expect(goals(db)[0]).toMatchObject({ starts: "2026-04-10", requiredCents: 5000 });

  // A monthly target until then does not hide the goal.
  db.update(s.categoryTargets).set({ startMonth: "2026-08" }).run();
  db.insert(s.categoryTargets).values({ categoryId: "trip", kind: "monthly", behavior: "set_aside", amountCents: 100, endMonth: "2026-07" }).run();
  expect(goals(db)).toMatchObject([{ starts: "2026-08-01", requiredCents: 10000 }]);
});

test("funding a trip keeps ticket purchases in progress, refunds net out and replenishing counts only cash", async () => {
  const { db, app, charge } = ledger();
  db.insert(s.budgets).values({ month: "2026-03", categoryId: "trip", assignedCents: 60000 }).run();
  charge("flights", "2026-03-10", -27000, "trip");
  charge("refund", "2026-03-25", 2000, "trip");
  const target = { kind: "by_date", amountCents: 100000, dueDate: "2026-07-20", repeatMonths: null };
  const set = (countPurchases: boolean) => send(app, "PUT", "/api/v1/budget/targets/trip",
    { month: "2026-04", target: { ...target, countPurchases } });
  expect((await set(true)).status).toBe(200);
  expect(goals(db, "trip", 10000)[0]).toMatchObject({ coveredCents: 60000, countedCents: 25000, availableCents: 35000,
    completion: "2026-07-01", requiredCents: 10000 });
  expect(goals(db, "trip", 0)[0]?.completion).toBeNull();
  expect((await set(false)).status).toBe(200);
  expect(goals(db)[0]).toMatchObject({ coveredCents: 35000, countedCents: null, requiredCents: 16250 });
});

test("a debit before the paycheck can go negative even when monthly closing balances are positive", () => {
  const { db, schedule } = ledger();
  schedule("rent", "2026-04-12", -105000);
  schedule("pay", "2026-04-13", 120000);
  const { paths } = forecast(db, 3, 5000, 10000, 5000);
  expect(paths.map(p => p.points.at(-1)?.balanceCents)).toEqual([130000, 100000, 115000]);
  expect(paths[0]).toMatchObject({ lowCents: -10000, lowDate: "2026-04-12" });
  expect(paths.map(p => p.differenceCents)).toEqual([0, -30000, -15000]);
  expect(forecast(db, 3, 5000, 10000, 5000).openingCents).toBe(100000);
});

test("review excludes future entries, links net changes to the correct prior window, and rejects invalid scenarios", async () => {
  const { app, charge } = ledger();
  charge("march", "2026-03-04", -700);
  charge("later", "2026-03-20", -250);
  charge("purchase", "2026-04-03", -500);
  charge("refund", "2026-04-06", 100);
  charge("future", "2026-04-16", -150);
  const get = (path: string) => send(app, "GET", "/api/v1/reports/" + path);
  expect((await get("review")).body).toMatchObject({ netCents: -400, incomeCents: 0, spendingCents: 400,
    categories: [{ deltaCents: -300 }], payees: [{ spendingCents: 400 }], previous: { endDate: "2026-03-10" } });
  for (const path of ["review?month=2026-05", "forecast?months=4", "forecast?cutCents=1",
    "goals?monthlyCents=-2", "spending-room?fake=true"]) expect((await get(path)).status).toBe(400);
});

test("discover three monthly charges across February, suppress tracked and ambiguous merchants", () => {
  const { db, charge, schedule } = ledger();
  const read = () => recurringReport(db, "2026-04-10", "UTC");
  charge("jan", "2026-01-31", -150);
  charge("feb", "2026-02-28", -150);
  expect(read().suggestions).toEqual([]);
  charge("mar", "2026-03-31", -150);
  expect(read().suggestions).toMatchObject([{ payeeName: "Shop", nextDueDate: "2026-04-30" }]);
  schedule("first", "2026-04-30", -100);
  schedule("second", "2026-04-30", -200);
  expect(read()).toMatchObject({ suggestions: [], flags: [] });
});

test("a fully funded annual premium stays protected and an overdrawn paying account blocks the estimate", () => {
  const { db, schedule } = ledger();
  db.insert(s.budgets).values([{ month: "2026-04", categoryId: "trip", assignedCents: 15000 },
    { month: "2026-04", categoryId: "food", assignedCents: 30000 }]).run();
  schedule("insurance", "2027-02-10", -30000);
  db.update(s.recurrences).set({ cadence: "yearly" }).run();
  expect(spendingRoom(db).availableCents).toBe(15000);
  db.insert(s.accounts).values({ id: "other", name: "Other", openingBalanceCents: 1000 }).run();
  db.update(s.recurrences).set({ accountId: "other", nextDueDate: "2026-04-15" }).run();
  expect(spendingRoom(db)).toMatchObject({ shortfallCents: 29000, availableCents: 0,
    heldBack: [{ reason: "account", name: "Other", cents: 15000, belowCents: 29000 }] });
});

test("an account below zero takes only its shortfall from everyday money, and the steps add up", () => {
  const { db } = ledger();
  db.insert(s.accounts).values({ id: "wallet", name: "Wallet", openingBalanceCents: -500 }).run();
  db.insert(s.budgets).values({ month: "2026-04", categoryId: "food", assignedCents: 60000 }).run();
  const room = spendingRoom(db);
  expect(room).toMatchObject({ everydayCents: 60000, availableCents: 59500, heldBack: [{ reason: "account", name: "Wallet", cents: 500 }] });
  // Assigned more than there is, so the plan's own gap comes off too.
  db.update(s.budgets).set({ assignedCents: 100000 }).run();
  const over = spendingRoom(db);
  expect(over).toMatchObject({ availableCents: 99000, heldBack: [{ reason: "plan", cents: 500 }, { reason: "account", cents: 500 }] });
  for (const { everydayCents, availableCents, heldBack } of [room, over]) {
    expect(everydayCents - heldBack.reduce((sum, row) => sum + row.cents, 0)).toBe(availableCents);
  }
});

test("repeat goals reset purchases by household month and skip a contribution already made", async () => {
  const { db, app, charge } = ledger();
  db.update(s.settings).set({ salaryDay: 5 }).run();
  db.insert(s.budgets).values([{ month: "2026-02", categoryId: "trip", assignedCents: 8000 },
    { month: "2026-04", categoryId: "trip", assignedCents: 1000 }]).run();
  db.insert(s.categoryTargets).values({ categoryId: "trip", kind: "by_date", behavior: "spend",
    amountCents: 10000, dueDate: "2026-05-20", repeatMonths: 2 }).run();
  charge("past", "2026-04-04", -2000, "trip");
  charge("now", "2026-04-05", -1500, "trip");
  expect(goals(db)[0]).toMatchObject({ countedCents: 1500, coveredCents: 7000, starts: "2026-05-05",
    requiredCents: 3000, completion: "2026-07-05" });
  expect((await send(app, "GET", "/api/v1/reports/review")).body.goalAssignments)
    .toEqual([{ categoryId: "trip", name: "trip", assignedCents: 1000 }]);
});

test("accounts below zero, or going below within 14 days, are named with the first shortfall", () => {
  const { db, schedule } = ledger();
  db.insert(s.accounts).values([{ id: "wallet", name: "Wallet", openingBalanceCents: -500 }, { id: "card", name: "Card", kind: "credit_card", openingBalanceCents: -900 }]).run();
  schedule("rent", "2026-04-13", -100500);
  expect(spendingRoom(db).shortAccounts).toEqual([
    { accountId: "bank", name: "Bank", date: "2026-04-13", shortCents: 500 },
    { accountId: "wallet", name: "Wallet", date: null, shortCents: 500 },
  ]);
  db.update(s.recurrences).set({ nextDueDate: "2026-04-25" }).run();
  expect(spendingRoom(db).shortAccounts).toMatchObject([{ accountId: "wallet" }]);
});

test("a review lists the five biggest changes and the rest as one figure that adds up", async () => {
  const { db, app, charge } = ledger();
  charge("before", "2026-03-05", -1000);
  [100, 200, 300, 400, 500, 600].forEach((cents, i) => {
    db.insert(s.categories).values({ id: "c" + i, name: "C" + i, groupId: "g" }).run();
    charge("t" + i, "2026-04-05", -cents, "c" + i);
  });
  const { body } = await send(app, "GET", "/api/v1/reports/review");
  expect(body.changes).toMatchObject({ otherCount: 2, otherCents: 300, totalCents: 1100 });
  expect(body.changes.largest.map((row: { deltaCents: number }) => row.deltaCents)).toEqual([-1000, 600, 500, 400, 300]);
});
