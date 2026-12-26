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
