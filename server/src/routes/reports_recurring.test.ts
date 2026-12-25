import { expect, test } from "vitest";

import * as schema from "../db/schema.ts";
import { testApp } from "../test_support.ts";

const AS_OF = "2026-09-28";
const LONG_AGO = Date.parse("2025-01-01T00:00:00Z");

interface Report {
  asOf: string;
  upcoming: Array<{ recurrenceId: string; date: string; payeeName: string | null; amountCents: number; accountName: string }>;
  monthly: Array<{ month: string; actualCents: number; committedCents: number }>;
  flags: Array<Record<string, unknown> & { kind: string; recurrenceId: string }>;
}

function makeApp() {
  const { app, db } = testApp();
  db.insert(schema.accounts).values([{ id: "a1", name: "Checking" }, { id: "a2", name: "Savings" }]).run();
  db.insert(schema.categoryGroups).values([
    { id: "g1", name: "Needs" }, { id: "g2", name: "Earnings", isIncome: true },
  ]).run();
  db.insert(schema.categories).values([
    { id: "subs", name: "Subscriptions", groupId: "g1" }, { id: "salary", name: "Salary", groupId: "g2" },
  ]).run();
  return { app, db };
}

type Db = ReturnType<typeof makeApp>["db"];

function schedule(db: Db, row: Partial<typeof schema.recurrences.$inferInsert> & { id: string; amountCents: number; nextDueDate: string }) {
  db.insert(schema.recurrences).values({
    name: row.id, accountId: "a1", cadence: "monthly", createdAt: LONG_AGO, updatedAt: LONG_AGO, ...row,
  }).run();
}

function charge(db: Db, id: string, date: string, amountCents: number, extra: Partial<typeof schema.transactions.$inferInsert> = {}) {
  db.insert(schema.transactions).values({ id, accountId: "a1", date, amountCents, categoryId: "subs", ...extra }).run();
}

async function report(app: ReturnType<typeof makeApp>["app"], asOf = AS_OF): Promise<Report> {
  const response = await app.request(`/api/v1/reports/recurring?asOf=${asOf}`);
  expect(response.status).toBe(200);
  return await response.json() as Report;
}

test("upcoming projects every occurrence in the next 30 days from each schedule's cadence", async () => {
  const { app, db } = makeApp();
  schedule(db, { id: "netflix", payeeName: "Netflix", amountCents: -649_00, nextDueDate: "2026-09-30", anchorDay: 30 });
  // Saved a week ago and never rolled forward: it still projects from there.
  schedule(db, { id: "gym", payeeName: "Gym", amountCents: -500_00, cadence: "weekly", nextDueDate: "2026-09-20" });
  schedule(db, { id: "pay", payeeName: "Employer", amountCents: 90_000_00, nextDueDate: "2026-10-01", accountId: "a2" });
  schedule(db, { id: "insurance", payeeName: "Insurer", amountCents: -12_000_00, cadence: "yearly", nextDueDate: "2027-01-01" });

  const { upcoming } = await report(app);
  expect(upcoming.map((row) => [row.recurrenceId, row.date])).toEqual([
    ["netflix", "2026-09-30"],
    ["pay", "2026-10-01"],
    ["gym", "2026-10-04"],
    ["gym", "2026-10-11"],
    ["gym", "2026-10-18"],
    ["gym", "2026-10-25"],
  ]);
  expect(upcoming[1]).toMatchObject({ payeeName: "Employer", amountCents: 90_000_00, accountName: "Savings" });
});

test("a quarterly schedule on the 31st clamps to short months and recovers", async () => {
  const { app, db } = makeApp();
  schedule(db, {
    id: "rent", payeeName: "Landlord", amountCents: -25_000_00, nextDueDate: "2026-12-31", anchorDay: 31, cadence: "quarterly",
    categoryId: "subs", notes: "flat 4",
  });
  const late = await report(app, "2026-12-31");
  expect(late.upcoming).toEqual([{
    recurrenceId: "rent", date: "2026-12-31", payeeName: "Landlord", amountCents: -25_000_00, accountId: "a1",
    accountName: "Checking", categoryId: "subs", notes: "flat 4", cadence: "quarterly",
  }]);
  // 31 Dec, 31 Mar, 30 Jun, 30 Sep, 31 Dec: the anchor clamps to each month's length instead of drifting.
  expect((await report(app, "2027-03-10")).upcoming.map((row) => row.date)).toEqual(["2027-03-31"]);
  expect((await report(app, "2027-06-05")).upcoming.map((row) => row.date)).toEqual(["2027-06-30"]);
  expect((await report(app, "2027-12-05")).upcoming.map((row) => row.date)).toEqual(["2027-12-31"]);
});

test("schedules due the same day read in payee order", async () => {
  const { app, db } = makeApp();
  schedule(db, { id: "a", payeeName: "Zomato Gold", amountCents: -99_00, nextDueDate: "2026-10-01" });
  schedule(db, { id: "b", payeeName: "Airtel", amountCents: -499_00, nextDueDate: "2026-10-01" });
  expect((await report(app)).upcoming.map((row) => row.payeeName)).toEqual(["Airtel", "Zomato Gold"]);
});

test("monthly actuals count only spending on scheduled payees, beside the monthly-equivalent commitment", async () => {
  const { app, db } = makeApp();
  schedule(db, { id: "netflix", payeeName: "Netflix", amountCents: -649_00, nextDueDate: "2026-10-05", anchorDay: 5 });
  schedule(db, { id: "gym", payeeName: "Gym", amountCents: -500_00, cadence: "weekly", nextDueDate: "2026-10-05" });
  // Incoming schedules are not commitments, and one with no payee has nothing to match, so the line leaves both out.
  schedule(db, { id: "pay", payeeName: "Employer", amountCents: 90_000_00, nextDueDate: "2026-10-01" });
  schedule(db, { id: "sip", amountCents: -25_000_00, nextDueDate: "2026-10-05" });

  charge(db, "n-aug", "2026-08-05", -649_00, { payeeName: "Netflix" });
  charge(db, "n-refund", "2026-08-09", 100_00, { payeeName: "Netflix" });
  charge(db, "g-aug", "2026-08-12", -500_00, { payeeName: "Gym" });
  // A transfer to a payee called Gym is not spending on the gym.
  charge(db, "g-transfer", "2026-08-13", -2_000_00, { payeeName: "Gym", categoryId: null, transferGroupId: "tg", transferAccountId: "a2" });
  charge(db, "g-transfer-in", "2026-08-13", 2_000_00, { accountId: "a2", payeeName: "Gym", categoryId: null, transferGroupId: "tg", transferAccountId: "a1" });
  charge(db, "coffee", "2026-08-14", -300_00, { payeeName: "Cafe" });
  charge(db, "old", "2025-09-30", -649_00, { payeeName: "Netflix" });
  charge(db, "first-month", "2025-10-05", -649_00, { payeeName: "Netflix" });

  const { monthly } = await report(app);
  expect(monthly.map((row) => row.month)).toEqual([
    "2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03",
    "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09",
  ]);
  // 649 + 500 * 52 / 12 = 2815.67
  expect(new Set(monthly.map((row) => row.committedCents))).toEqual(new Set([2_815_67]));
  expect(monthly.find((row) => row.month === "2026-08")?.actualCents).toBe(649_00 - 100_00 + 500_00);
  expect(monthly[0]?.actualCents).toBe(649_00);
  expect(monthly.find((row) => row.month === "2026-07")?.actualCents).toBe(0);
});

test("price_change flags a latest charge more than 5% off the schedule, ignoring refunds", async () => {
  const { app, db } = makeApp();
  schedule(db, { id: "netflix", payeeName: "Netflix", amountCents: -649_00, nextDueDate: "2026-10-05" });
  schedule(db, { id: "music", payeeName: "Music", amountCents: -119_00, nextDueDate: "2026-10-10" });
  charge(db, "n-aug", "2026-08-05", -649_00, { payeeName: "Netflix" });
  charge(db, "n-sep", "2026-09-05", -799_00, { payeeName: "Netflix" });
  charge(db, "n-sep-refund", "2026-09-07", 50_00, { payeeName: "Netflix" });
  // 124 against 119 is 4.2%: within tolerance.
  charge(db, "m-sep", "2026-09-10", -124_00, { payeeName: "Music" });
  charge(db, "n-future", "2026-10-05", -649_00, { payeeName: "Netflix" });

  const { flags } = await report(app);
  expect(flags).toEqual([{
    kind: "price_change", recurrenceId: "netflix", payeeName: "Netflix",
    expectedCents: 649_00, latestCents: 799_00, annualChangeCents: 1800_00, latestDate: "2026-09-05",
  }]);
});

test("stale flags a schedule with no charge within two cadence intervals before asOf", async () => {
  const { app, db } = makeApp();
  schedule(db, { id: "magazine", payeeName: "Magazine", amountCents: -300_00, nextDueDate: "2026-10-15" });
  schedule(db, { id: "never", payeeName: "Cloud", amountCents: -200_00, nextDueDate: "2026-10-01" });
  schedule(db, { id: "gym", payeeName: "Gym", amountCents: -500_00, cadence: "weekly", nextDueDate: "2026-10-05" });
  // Names no payee, so no charge could ever match it: not a question to ask.
  schedule(db, { id: "sip", amountCents: -25_000_00, nextDueDate: "2026-10-05" });
  // Saved last week: it has not had two intervals to miss a charge.
  schedule(db, { id: "new", payeeName: "Climbing", amountCents: -900_00, nextDueDate: "2026-10-02", createdAt: Date.parse("2026-09-20T00:00:00Z") });
  charge(db, "mag-jun", "2026-06-15", -300_00, { payeeName: "Magazine" });
  charge(db, "gym-sep", "2026-09-15", -500_00, { payeeName: "Gym" });

  const { flags } = await report(app);
  expect(flags).toEqual([
    { kind: "stale", recurrenceId: "magazine", payeeName: "Magazine", expectedSince: "2026-07-28", lastSeenDate: "2026-06-15" },
    { kind: "stale", recurrenceId: "never", payeeName: "Cloud", expectedSince: "2026-07-28", lastSeenDate: null },
  ]);
});

test("asOf is validated and the query is strict", async () => {
  const { app } = makeApp();
  const bad = await app.request("/api/v1/reports/recurring?asOf=2026-02-30");
  expect(bad.status).toBe(400);
  expect(await bad.json()).toMatchObject({ code: "validation_failed" });
  const unknown = await app.request("/api/v1/reports/recurring?asof=2026-09-28");
  expect(unknown.status).toBe(400);
  expect(await unknown.json()).toMatchObject({ code: "validation_failed" });
  const empty = await report(app);
  expect(empty).toMatchObject({ asOf: AS_OF, upcoming: [], flags: [] });
  expect(empty.monthly.every((row) => row.actualCents === 0 && row.committedCents === 0)).toBe(true);
});

test("upcoming agrees with Bills after a manual payment and ignores future purchases", async () => {
  const { app, db } = makeApp();
  schedule(db, { id: "gym", payeeName: "Gym", amountCents: -500_00, nextDueDate: "2026-10-05" });
  charge(db, "gym-sep", "2026-09-28", -500_00, { payeeName: "GYM" });
  expect((await report(app, "2026-09-27")).upcoming).toHaveLength(1);
  expect((await report(app)).upcoming).toEqual([]);
});

test("latest charge ignores ambiguous, wrong-category and refunded candidates but trusts explicit links", async () => {
  const { app, db } = makeApp();
  for (const [id, payeeName] of [["one", "Shared"], ["two", "SHARED"], ["three", "Shop"]] as const) {
    schedule(db, { id, payeeName, categoryId: "subs", amountCents: -100, nextDueDate: "2026-10-01" });
  }
  charge(db, "linked", "2026-09-01", -150, { recurrenceId: "one", payeeName: "Different" });
  charge(db, "ambiguous", "2026-09-02", -300, { payeeName: "Shared" });
  charge(db, "shop", "2026-09-03", -180, { payeeName: "Shop" });
  charge(db, "refund", "2026-09-04", 200, { payeeName: "Shop" });
  charge(db, "unrelated", "2026-09-05", -260, { payeeName: "Shop", categoryId: null });
  expect((await report(app)).flags).toMatchObject([
    { recurrenceId: "one", latestCents: 150 }, { recurrenceId: "three", latestCents: 180 },
  ]);
});
