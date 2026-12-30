import { afterEach, expect, test, vi } from "vitest";
import { send, testApp } from "../test_support.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function sipLedger() {
  vi.setSystemTime(new Date("2026-10-16T12:00Z"));
  let serial = 0;
  vi.spyOn(crypto, "randomUUID").mockImplementation(() =>
    `00000000-0000-4000-8000-${String(++serial).padStart(12, "0")}`);
  const { app } = testApp();
  async function request(path: string, data?: unknown, method = data ? "POST" : "GET") {
    const { status, body } = await send(app, method, "/api/v1/" + path, data);
    expect(status, path + " " + JSON.stringify(body)).toBeLessThan(300);
    return body;
  }
  const { ids } = await request("bootstrap/apply", {
    id: crypto.randomUUID(),
    accounts: [{ key: "bank", name: "Bank", openingBalanceCents: 1000000 }, { key: "card", name: "Card", kind: "credit_card" }],
    categoryGroups: [{ key: "funds", name: "Funds" }],
    categories: [{ key: "sip", name: "SIP", groupKey: "funds", target: { kind: "monthly", behavior: "refill", dueDay: 5, amountCents: 15000 } }],
    assignments: [{ categoryKey: "sip", assignedCents: 20000 }],
    bills: [{ key: "fund", accountKey: "bank", categoryKey: "sip", name: "Fund", amountCents: -10000,
      cadence: "monthly", nextDueDate: "2026-11-05" }],
  });
  const accountId = ids.accounts.bank;
  const categoryId = ids.categories.sip;
  for (const month of ["08", "09", "10"]) {
    await request("transactions", { accountId, categoryId, date: `2026-${month}-05`, amountCents: -10000, payeeName: "Index" });
  }
  await request("transactions", { accountId: ids.accounts.card, categoryId, date: "2026-10-06", amountCents: -5000, payeeName: "Fund" });
  await request("transactions", { accountId, categoryId, date: "2026-10-07", amountCents: 2000 });
  await request("transactions", { accountId, date: "2026-10-08", amountCents: -900, payeeName: "Lunch" });
  await request("transactions", { accountId, date: "2026-10-09", amountCents: 60000 });
  await request("transactions", { accountId, categoryId, date: "2026-10-18", amountCents: 500 });
  async function planning() {
    return {
      plan: await request("budget/plan"),
      preview: await request("budget/preview", { month: "2026-10", scenario: { kind: "payday" } }),
      bills: await request("bills/summary"),
      room: await request("reports/spending-room"),
      cash: await request("cash-flow"),
    };
  }
  return { app, request, planning, categoryId, groupId: ids.categoryGroups.funds };
}

test("SIPs in an ordinary group preserve the original report and plan responses", async () => {
  const { request, planning } = await sipLedger();
  const responses: Record<string, unknown> = { ...await planning(), overview: await request("overview") };
  for (const report of ["period?startDate=2026-10-01&endDate=2026-10-16", "history", "breakdown", "trends",
    "income-expense", "age-of-money", "recurring", "goals", "forecast", "review"]) {
    responses[report] = await request("reports/" + report);
  }
  // Only zero-valued additions to the original contract may disappear from this comparison.
  const original = JSON.stringify(responses, (key, value) => {
    if (key === "investingCents" && value === 0) return undefined;
    if (key === "investing" && value.totalCents === 0 && value.cells.every((n: number) => n === 0)) return undefined;
    return value;
  }, 2);
  await expect(original).toMatchFileSnapshot("./fixtures/sip-ledger.json");
});

test("investing changes reporting retroactively without changing the budget, bills or cash flow", async () => {
  const { request, planning, groupId, categoryId } = await sipLedger();
  const before = await planning();
  const recurring = await request("reports/recurring");
  // The Fund bill has no payee; these charges match it on account, category and amount.
  expect(recurring.suggestions).toEqual([]);
  await request("category-groups/" + groupId, { isInvesting: true }, "PATCH");
  expect(await planning()).toEqual(before);
  expect(await request("reports/recurring")).toEqual(recurring);
  expect((await request("payees/suggestions")).suggestions).toContainEqual(expect.objectContaining({ payeeName: "Index" }));
  expect((await request("budget/snapshot")).categories).toContainEqual(expect.objectContaining({ id: categoryId, isInvesting: true }));
  const totals = { investingCents: 13000, spendingCents: 900, incomeCents: 60000, refundsCents: 0 };
  expect(await request("overview")).toMatchObject({
    flows: { ...totals, grossCents: 900 }, comparison: { previousSpendingCents: 0, deltaCents: null },
    categories: [{ name: "Uncategorised", cents: 900 }], otherCategoryCents: 0,
  });
  expect(await request("reports/review")).toMatchObject({
    ...totals, previous: null, netCents: 59100, payees: [{ payeeName: "Lunch" }],
  });
  const dates = "startDate=2026-10-01&endDate=2026-10-16";
  expect(await request("reports/period?" + dates)).toMatchObject({ ...totals, netCents: 59100 });
  const search = "transactions/search?totals=register&" + dates;
  expect((await request(search)).totals).toMatchObject({ ...totals, incomeAfterSpendingCents: 59100 });
  expect((await request(search + "&metric=investing")).totals).toMatchObject({ entryCount: 3, metricCents: 13000 });
  expect((await request(search + "&filterFlow=spend")).totals.entryCount).toBe(1);
  expect(await request("reports/breakdown")).toMatchObject({ spendingCents: 900, stats: { largestOutflow: { payeeName: "Lunch" } } });
  expect(await request("reports/trends")).toMatchObject({ totalCents: 900, categories: [{ name: "Uncategorised" }] });
  expect(await request("reports/income-expense")).toMatchObject({
    investing: { cells: [10000, 10000, 12500] }, netIncome: { cells: [0, 0, 59100] },
  });
  expect(await request("reports/history?months=1")).toMatchObject([{ ...totals, investingCents: 12500 }]);
  expect(await request("reports/period?startDate=2026-10-07&endDate=2026-10-07"))
    .toMatchObject({ investingCents: -2000, spendingCents: 0, incomeCents: 0, refundsCents: 0 });
});

test("income and investing are exclusive on create, bootstrap and partial updates", async () => {
  const { app, request, groupId } = await sipLedger();
  const both = { name: "Invalid", isIncome: true, isInvesting: true };
  expect((await send(app, "POST", "/api/v1/category-groups", both)).status).toBe(400);
  expect((await send(app, "POST", "/api/v1/bootstrap/apply", {
    id: crypto.randomUUID(), categoryGroups: [{ key: "invalid", ...both }],
  })).status).toBe(400);
  const path = "/api/v1/category-groups/" + groupId;
  await request("category-groups/" + groupId, { isInvesting: true }, "PATCH");
  expect((await send(app, "PATCH", path, { isIncome: true })).status).toBe(400);
  expect((await send(app, "PATCH", path, { isIncome: true, isInvesting: false })).status).toBe(409);
});
