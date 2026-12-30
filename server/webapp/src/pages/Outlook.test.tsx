/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Call, authStatus, bootstrap, deferred, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { GoalsPage } from "./GoalsPage";
import { ReportsPage } from "./ReportsPage";

beforeEach(() => stubMatchMedia());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const base = { "GET /api/v1/auth/status": authStatus, "GET /api/v1/bootstrap": bootstrap };

test("a dated goal saves the purchase preference through the existing target editor", async () => {
  const calls = mockServer({ ...base, "GET /api/v1/reports/goals": [], "PUT /api/v1/budget/targets/c-food": bootstrap.budget });
  renderPage("/goals", <GoalsPage />);
  await screen.findByText("What are you saving for?");
  fireEvent.click(screen.getByRole("button", { name: "New goal" }));
  fireEvent.change(screen.getByLabelText("Category without a target"), { target: { value: "c-food" } });
  fireEvent.change(screen.getByLabelText(/Amount to have/), { target: { value: "4500" } });
  fireEvent.change(screen.getByLabelText("By"), { target: { value: "2027-03-01" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /Count purchases/ }));
  expect(calls.every(c => c.method === "GET")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.filter(c => c.method !== "GET")).toEqual([
    { method: "PUT", path: "/api/v1/budget/targets/c-food", body: { month: "2026-12",
      target: { kind: "by_date", dueDate: "2027-03-01", repeatMonths: null, countPurchases: true, amountCents: 450000 } } },
  ]));
});

test("review uses the recorded range for merchants and the comparison range for changes", async () => {
  mockServer({ ...base, "GET /api/v1/reports/review": {
    month: "2026-12", startDate: "2026-12-01", endDate: "2026-12-06", netCents: -4000, spendingCents: 4000,
    incomeCents: 0, refundsCents: 0, history: [], goalAssignments: [], previous: { startDate: "2026-11-01", endDate: "2026-11-06" },
    categories: [{ name: "Lunch", categoryId: "food", spendingCents: 4000, deltaCents: -500 }],
    changes: { largest: [{ name: "Rent", categoryId: "rent", deltaCents: 900 }, { name: "Lunch", categoryId: "food", deltaCents: -500 }], otherCount: 2, otherCents: 300, totalCents: 700 },
    payees: [{ payeeName: "Tea & Co", spendingCents: 4000 }],
  } });
  renderPage("/reports", <ReportsPage />);
  const merchant = await screen.findByRole("link", { name: /Tea & Co/ });
  expect(screen.queryByText("Invested")).toBeNull();
  expect(merchant.getAttribute("href")).toBe("/transactions?range=custom&start=2026-12-01&end=2026-12-06&metric=spending&payee=Tea%20%26%20Co");
  expect(screen.getByRole("link", { name: /5 less/ }).getAttribute("href")).toContain("start=2026-11-01&end=2026-11-06&metric=spending&category=food");
  expect(screen.getByRole("link", { name: "₹9 more" }).getAttribute("href")).toContain("start=2026-12-01&end=2026-12-06&metric=spending&category=rent");
  expect(screen.getByText(/₹7 more in all than/)).toBeTruthy();
  expect(screen.getByText("2 other categories").parentElement?.textContent).toContain("₹3 more");
  expect(document.body.textContent).not.toContain("↗");
});

test("forecast edits are read-only and compare the entered amounts in minor units", async () => {
  const calls = mockServer({ ...base, "GET /api/v1/reports/forecast": {
    today: bootstrap.today, openingCents: 50000, hasIncome: true,
    paths: [{ kind: "current", lowCents: 50000, lowDate: bootstrap.today, differenceCents: 0,
      points: [{ date: "2027-01-05", balanceCents: 55000 }] }],
  } });
  renderPage("/reports", <ReportsPage />, "/reports?view=forecast");
  await screen.findByText("Cash less card debt");
  fireEvent.change(screen.getByLabelText(/Extra cost/), { target: { value: "350.50" } });
  fireEvent.change(screen.getByLabelText(/Cut everyday/), { target: { value: "125" } });
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  expect(screen.getByRole("alert").textContent).toContain("cover the cut");
  fireEvent.change(screen.getByLabelText(/^Everyday spending/), { target: { value: "800" } });
  fireEvent.click(screen.getByRole("button", { name: "Compare" }));
  await waitFor(() => expect(calls).toContainEqual(expect.objectContaining({ path: expect.stringContaining("extraCents=35050") })));
  const url = new URL(calls.find(c => c.path.includes("extraCents="))!.path, "https://worthnook.test");
  expect(Object.fromEntries(url.searchParams)).toEqual({ months: "6", everydayCents: "80000", extraCents: "35050", cutCents: "12500" });
  expect(calls.every(c => c.method === "GET")).toBe(true);
});

test("creating a goal closes the editor when the saved plan removes the last eligible category", async () => {
  const before = structuredClone(bootstrap);
  before.budget.groups[0].categories.splice(0, 1);
  const after = structuredClone(before);
  after.budget.groups[0].categories[0].target = { kind: "by_date", amountCents: 450000, dueDate: "2027-03-01", repeatMonths: null };
  const post = deferred<typeof before.budget>();
  const refresh = deferred<typeof before>();
  let reads = 0;
  mockServer({ ...base, "GET /api/v1/reports/goals": [],
    "GET /api/v1/bootstrap": () => ++reads === 1 ? before : refresh.promise,
    "PUT /api/v1/budget/targets/c-food": () => post.promise,
  });
  renderPage("/goals", <GoalsPage />);
  await screen.findByText("What are you saving for?");
  fireEvent.click(screen.getByRole("button", { name: "New goal" }));
  const category = screen.getByLabelText("Category without a target");
  fireEvent.change(category, { target: { value: "c-food" } });
  fireEvent.change(screen.getByLabelText(/Amount to have/), { target: { value: "4500" } });
  fireEvent.change(screen.getByLabelText("By"), { target: { value: "2027-03-01" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(category.hasAttribute("disabled")).toBe(true));
  post.resolve(after.budget);
  await waitFor(() => expect(screen.queryByLabelText("Category without a target")).toBeNull());
  expect(reads).toBe(2);
  refresh.resolve(after);
});

test("contribution previews wait for typing to pause and preserve minor units", async () => {
  const goal = { categoryId: "c-food", name: "Trip", dueDate: "2027-12-01", monthlyCents: 10000, gapCents: 500000,
    targetCents: 500000, coveredCents: 0, availableCents: 0, countedCents: null, completion: null, requiredCents: null, history: [] };
  const pending = deferred<typeof goal[]>();
  let first: AbortSignal | null | undefined;
  const calls = mockServer({ ...base, "GET /api/v1/reports/goals": (call: Call, init: RequestInit) => {
    if (!call.path.includes("monthlyCents=90000")) return [goal];
    first = init.signal;
    return pending.promise;
  } });
  renderPage("/goals", <GoalsPage />);
  const input = await screen.findByLabelText("Monthly contribution for Trip");
  expect(input).toHaveProperty("value", "100");
  fireEvent.change(input, { target: { value: "900" } });
  const trials = () => calls.filter(c => c.path.includes("monthlyCents")).map(c => c.path);
  expect(trials()).toEqual([]);
  await waitFor(() => expect(trials()).toHaveLength(1));
  fireEvent.change(input, { target: { value: "123.45" } });
  expect(trials()).toHaveLength(1);
  await waitFor(() => expect(trials()).toEqual([
    "/api/v1/reports/goals?categoryId=c-food&monthlyCents=90000",
    "/api/v1/reports/goals?categoryId=c-food&monthlyCents=12345",
  ]));
  expect(first?.aborted).toBe(true);
  pending.resolve([goal]);
});

test("the monthly review mounts additional merchants only while expanded", async () => {
  mockServer({ ...base, "GET /api/v1/reports/review": {
    month: "2026-12", startDate: "2026-12-01", endDate: "2026-12-06", netCents: -4000, spendingCents: 4000,
    incomeCents: 0, refundsCents: 0, history: [], goalAssignments: [], previous: null, categories: [],
    payees: Array.from({ length: 500 }, (_, i) => ({ payeeName: "Shop " + i, spendingCents: 4000 })),
  } });
  renderPage("/reports", <ReportsPage />);
  const summary = await screen.findByText("Show 495 more");
  expect(screen.queryByText("Shop 499")).toBeNull();
  fireEvent.click(summary);
  await screen.findByText("Shop 499");
  fireEvent.click(summary);
  await waitFor(() => expect(screen.queryByText("Shop 499")).toBeNull());
});

test("a month without contributions still links to investment activity when the group exists", async () => {
  mockServer({ ...base, "GET /api/v1/bootstrap": { ...bootstrap, categoryGroups: [{ isInvesting: true }] },
    "GET /api/v1/reports/review": { month: "2026-12", startDate: "2026-12-01", endDate: "2026-12-06",
      netCents: 6000, spendingCents: 4000, incomeCents: 10000, investingCents: 0, refundsCents: 0,
      history: [], goalAssignments: [], previous: null, categories: [], payees: [] } });
  renderPage("/reports", <ReportsPage />);
  expect((await screen.findByRole("link", { name: /Invested.*0/ })).getAttribute("href")).toContain("metric=investing");
  expect(screen.getByRole("link", { name: /Income less spending.*60/ })).toBeTruthy();
});

test("a goal in an investing group opens the matching contribution history", async () => {
  const categories = bootstrap.categoryGroups.map(g => ({ ...g, isInvesting: true }));
  mockServer({ ...base, "GET /api/v1/bootstrap": { ...bootstrap, categoryGroups: categories },
    "GET /api/v1/reports/goals": [{ categoryId: "c-food", name: "Fund", dueDate: "2027-12-01",
      monthlyCents: 10000, gapCents: 0, targetCents: 500000, coveredCents: 500000, countedCents: null,
      history: [{ month: "2026-12", startDate: "2026-12-01", endDate: "2026-12-31", assignedCents: 5000, spendingCents: 5000 }] }] });
  renderPage("/goals", <GoalsPage />);
  fireEvent.click(await screen.findByText("Last 12 months"));
  expect((await screen.findByRole("link", { name: /50 invested/ })).getAttribute("href")).toContain("metric=investing&category=c-food");
});

test("cards being paid off have their own section, and a card with a balance can be chosen", async () => {
  const debt = { categoryId: "pay-amex", name: "Amex", dueDate: null, owedCents: 300000, starts: "2026-12-06", targetCents: 300000, availableCents: 50000, coveredCents: 50000,
    countedCents: null, gapCents: 250000, requiredCents: null, monthlyCents: 75000, completion: "2027-03-01", history: [
      { month: "2026-12", startDate: "2026-12-01", endDate: "2026-12-31", assignedCents: 50000, spendingCents: 20000 }, { month: "2026-11", startDate: "2026-11-01", endDate: "2026-11-30", assignedCents: 0, spendingCents: 20000 }] };
  const budget = structuredClone(bootstrap.budget);
  budget.groups.push({ ...budget.groups[0]!, groupId: "g-cards", categories: [{ ...budget.groups[0]!.categories[0]!, categoryId: "pay-amex", categoryName: "Amex", isCreditCardPayment: true }] });
  budget.groups[0]!.categories[1]!.hidden = true;
  mockServer({ ...base, "GET /api/v1/bootstrap": { ...bootstrap, budget }, "GET /api/v1/reports/goals": [debt] });
  renderPage("/goals", <GoalsPage />);
  const section = await screen.findByRole("region", { name: "Paying off debt" });
  expect(section.textContent).toContain("₹750 every month");
  expect(section.textContent).toContain("set aside of ₹3,000 owed");
  expect(section.textContent).toMatch(/Paid off by .*2027/);
  expect(section.textContent).not.toMatch(/due date has passed|spent|Nov/);
  fireEvent.click(screen.getByRole("button", { name: "New goal" }));
  const options = Array.from(screen.getByLabelText<HTMLSelectElement>("Category without a target").options, option => option.text);
  expect(options).toEqual(["Choose a category without a target", "Rent", "Pay off Amex balance (₹3,000)"]);
  fireEvent.change(screen.getByLabelText("Category without a target"), { target: { value: "pay-amex" } });
  expect(screen.getByLabelText("Pay off by")).toBeTruthy();
});

test.each([[23, "23 days"], [1, "1 day"], [null, null]])("age of money is shown for %s", async (days, text) => {
  mockServer({ ...base, "GET /api/v1/reports/age-of-money": { days }, "GET /api/v1/reports/review": { month: "2026-12", startDate: "2026-12-01", endDate: "2026-12-06",
    netCents: 0, spendingCents: 0, incomeCents: 0, investingCents: 0, refundsCents: 0, history: [], goalAssignments: [], previous: null, categories: [], payees: [] } });
  renderPage("/reports", <ReportsPage />);
  await screen.findByText("Biggest changes");
  if (text) {
    expect((await screen.findByText("Age of money")).parentElement!.textContent).toBe(`Age of money${text}Average days between receiving money and spending it.`);
  } else {
    await new Promise(done => setTimeout(done, 50));
    expect(screen.queryByText("Age of money")).toBeNull();
  }
});
