/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { Bill, BillsSummary } from "@/lib/types";
import { authStatus, bills, bootstrap, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { BillsPage } from "./BillsPage";

const bill = (overrides: Partial<Bill>): Bill => ({
  id: "b-rent", name: "Rent", payeeName: "Landlord", accountId: "a-hdfc", categoryId: "c-rent", amountCents: -25_000_00,
  cadence: "monthly", nextDueDate: "2026-12-07", anchorDay: 7, autopay: false, remindDaysBefore: 2, active: true, notes: null,
  createdAt: 0, updatedAt: 0, accountName: "HDFC Savings", categoryName: "Rent", ...overrides,
});

const rent = bill({});
const netflix = bill({ id: "b-netflix", name: "Netflix", payeeName: "Netflix", amountCents: -499_00, autopay: true, categoryId: null, categoryName: null });
const gym = bill({ id: "b-gym", name: "Gym", amountCents: -1_000_00, nextDueDate: "2026-12-20", categoryId: "c-food", categoryName: "Dining out" });
const insurance = bill({ id: "b-ins", name: "Insurance", amountCents: -12_000_00, cadence: "yearly", nextDueDate: "2027-04-01" });

const summary: BillsSummary = {
  ...bills,
  dueSoon: [{ bill: rent, dueDate: "2026-12-07", daysUntilDue: 1, status: "due_soon", amountCents: 25_000_00,
    envelopeAvailableCents: 25_000_00, categoryName: "Rent", accountName: "HDFC Savings", covered: true, shortCents: 0 }],
  upcoming: [{ bill: gym, dueDate: "2026-12-20", daysUntilDue: 14, status: "upcoming", amountCents: 1_000_00,
    envelopeAvailableCents: -500_00, categoryName: "Dining out", accountName: "HDFC Savings", covered: false, shortCents: 1_000_00 }],
  paidThisMonth: [{ bill: netflix, transactionId: "t-netflix", paidDate: "2026-12-02", paidAmountCents: 499_00, matchedBy: "linked",
    accountName: "HDFC Savings", categoryName: null }],
};

beforeEach(() => stubMatchMedia());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function serve(extra: Record<string, unknown> = {}) {
  return mockServer({
    "GET /api/v1/auth/status": authStatus,
    "GET /api/v1/bootstrap": { ...bootstrap, bills: summary },
    "GET /api/v1/bills/summary": summary,
    "GET /api/v1/bills": { bills: [rent, netflix, gym, insurance] },
    "GET /api/v1/accounts": { accounts: bootstrap.accounts },
    ...extra,
  });
}

test("the lead card and sections show the month's bills as the server totals them", async () => {
  serve();
  renderPage("/bills", <BillsPage />);

  const lead = await screen.findByRole("region", { name: "Monthly fixed bills" });
  expect(within(lead).getByText("₹26,499")).toBeTruthy();
  expect(within(lead).getByText("₹499.00")).toBeTruthy();
  expect(within(lead).getByText("₹25,000.00")).toBeTruthy();

  const dueSoon = screen.getByRole("region", { name: "Due soon" });
  expect(within(dueSoon).getByText("Due tomorrow")).toBeTruthy();
  expect(within(dueSoon).getByText("Covered")).toBeTruthy();
  const upcoming = screen.getByRole("region", { name: "Upcoming" });
  expect(within(upcoming).getByText("Short by ₹1,000.00")).toBeTruthy();
  const paid = screen.getByRole("region", { name: "Paid this month" });
  expect(within(paid).getByText("Autopay")).toBeTruthy();
  const later = screen.getByRole("region", { name: "Later" });
  expect(within(later).getByRole("button", { name: "Edit Insurance" })).toBeTruthy();
});

test("Mark paid books the payment with a retry key and refreshes the ledger", async () => {
  let summaryReads = 0;
  const calls = serve({
    "GET /api/v1/bills/summary": () => { summaryReads += 1; return summary; },
    "POST /api/v1/bills/b-rent/mark-paid": { bill: rent, transaction: { id: "t-rent" } },
  });
  renderPage("/bills", <BillsPage />);

  fireEvent.click(await screen.findByRole("button", { name: "Mark Rent paid" }));

  await waitFor(() => expect(calls.some((call) => call.path === "/api/v1/bills/b-rent/mark-paid")).toBe(true));
  const body = calls.find((call) => call.path === "/api/v1/bills/b-rent/mark-paid")?.body as { id: string };
  expect(Object.keys(body)).toEqual(["id"]);
  expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(await screen.findByText("Rent paid")).toBeTruthy();
  await waitFor(() => expect(summaryReads).toBeGreaterThan(0));
});

test("a new bill is sent as a negative amount on its account", async () => {
  const calls = serve({ "POST /api/v1/bills": { bill: rent } });
  renderPage("/bills", <BillsPage />);

  fireEvent.click((await screen.findAllByRole("button", { name: "Add bill" }))[0]!);
  await within(screen.getByRole("dialog")).findByText("HDFC Savings");
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Broadband" } });
  fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "799" } });
  fireEvent.change(screen.getByLabelText("Repeats"), { target: { value: "quarterly" } });
  fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);

  await waitFor(() => expect(calls.some((call) => call.method === "POST" && call.path === "/api/v1/bills")).toBe(true));
  expect(calls.find((call) => call.method === "POST" && call.path === "/api/v1/bills")?.body).toMatchObject({
    name: "Broadband", amountCents: -799_00, cadence: "quarterly", accountId: "a-hdfc", nextDueDate: "2026-12-06", autopay: false, remindDaysBefore: 2,
  });
});

test("with no bills the page invites the first one", async () => {
  serve({
    "GET /api/v1/bills/summary": { ...bills, totals: { committedCents: 0, paidCents: 0, overdueCents: 0, dueSoonCents: 0, upcomingCents: 0 } },
    "GET /api/v1/bills": { bills: [] },
  });
  renderPage("/bills", <BillsPage />);
  expect(await screen.findByText("No bills yet.")).toBeTruthy();
});
