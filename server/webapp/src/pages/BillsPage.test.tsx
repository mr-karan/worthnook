/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { Bill, BillsSummary } from "@/lib/types";
import { authStatus, bills, bootstrap, deferred, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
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
  ...bills, otherBills: [insurance],
  dueSoon: [{ bill: rent, dueDate: "2026-12-07", canMarkPaid: true, daysUntilDue: 1, status: "due_soon", amountCents: 25_000_00,
    envelopeAvailableCents: 25_000_00, categoryName: "Rent", accountName: "HDFC Savings", covered: true, shortCents: 0 }],
  upcoming: [{ bill: gym, dueDate: "2026-12-20", canMarkPaid: true, daysUntilDue: 14, status: "upcoming", amountCents: 1_000_00,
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
    ...extra,
  });
}

test("the lead card and sections show the month's bills as the server totals them", async () => {
  const calls = serve();
  renderPage("/bills", <BillsPage />);

  const lead = await screen.findByRole("region", { name: "Left to pay" });
  expect(within(lead).getByText("₹26,000")).toBeTruthy();
  expect(within(lead).getByText("₹499 paid of ₹26,499")).toBeTruthy();

  expect(screen.getAllByRole("button", { name: "Add bill" })).toHaveLength(1);
  expect(calls.filter((call) => call.path.startsWith("/api/v1/bills"))).toEqual([]);
  const dueSoon = screen.getByRole("region", { name: "Due soon" });
  expect(within(dueSoon).getByText("Due tomorrow")).toBeTruthy();
  expect(within(dueSoon).getByText("Covered")).toBeTruthy();
  const upcoming = screen.getByRole("region", { name: "Upcoming" });
  expect(within(upcoming).getByText("Short by ₹1,000")).toBeTruthy();
  const paid = screen.getByRole("region", { name: "Paid this month" });
  expect(within(paid).getByText("Autopay")).toBeTruthy();
  const later = screen.getByRole("region", { name: "Other bills" });
  expect(within(later).getByRole("button", { name: "Edit Insurance" })).toBeTruthy();
});

test("Mark paid books the payment with a retry key and refreshes the ledger", async () => {
  let summaryReads = 0;
  const calls = serve({
    "GET /api/v1/bootstrap": () => { summaryReads += 1; return { ...bootstrap, bills: summary }; },
    "POST /api/v1/bills/b-rent/mark-paid": { bill: rent, transaction: { id: "t-rent" } },
  });
  renderPage("/bills", <BillsPage />);

  fireEvent.click(await screen.findByRole("button", { name: "Mark Rent paid" }));

  await waitFor(() => expect(calls.some((call) => call.path === "/api/v1/bills/b-rent/mark-paid")).toBe(true));
  const body = calls.find((call) => call.path === "/api/v1/bills/b-rent/mark-paid")?.body as { id: string };
  expect(body).toEqual({ id: expect.any(String), dueDate: "2026-12-07" });
  expect(body.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(await screen.findByText("Rent paid")).toBeTruthy();
  await waitFor(() => expect(summaryReads).toBeGreaterThan(1));
});

test("a new bill is sent as a negative amount on its account", async () => {
  const calls = serve({ "POST /api/v1/bills": { bill: rent } });
  renderPage("/bills", <BillsPage />);

  await screen.findByRole("region", { name: "Left to pay" });
  fireEvent.click(screen.getByRole("button", { name: "Add bill" }));
  await within(screen.getByRole("dialog")).findByText("HDFC Savings");
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Broadband" } });
  fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "799" } });
  fireEvent.change(screen.getByLabelText("Repeats"), { target: { value: "quarterly" } });
  fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);

  await waitFor(() => expect(calls.some((call) => call.method === "POST" && call.path === "/api/v1/bills")).toBe(true));
  expect(calls.some((call) => call.path === "/api/v1/accounts")).toBe(false);
  expect(calls.find((call) => call.method === "POST" && call.path === "/api/v1/bills")?.body).toMatchObject({
    name: "Broadband", amountCents: -799_00, cadence: "quarterly", accountId: "a-hdfc", nextDueDate: "2026-12-06", autopay: false, remindDaysBefore: 2,
  });
});

test("with no bills the page invites the first one", async () => {
  serve({
    "GET /api/v1/bootstrap": { ...bootstrap, bills: { ...bills, totals: { committedCents: 0, unpaidCents: 0, paidCents: 0, overdueCents: 0, dueSoonCents: 0, upcomingCents: 0 } } },
  });
  renderPage("/bills", <BillsPage />);
  expect(await screen.findByText("No bills yet.")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Add bill" })).toHaveLength(1);
});

test("later weeks stay visible without offering to pay the wrong week", async () => {
  const next = { ...summary.dueSoon[0]!, dueDate: "2026-12-14", daysUntilDue: 8, canMarkPaid: false, status: "upcoming" as const };
  serve({ "GET /api/v1/bootstrap": { ...bootstrap, bills: { ...summary, upcoming: [next] } } });
  renderPage("/bills", <BillsPage />);
  expect(await screen.findByText("In 8 days")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Mark Rent paid" })).toHaveLength(1);
});

test("retrying after a lost reply sends the same payment ID and due date", async () => {
  const path = "/api/v1/bills/b-rent/mark-paid";
  const calls = serve({ [`POST ${path}`]: () => new Response('{"error":"Reply lost."}', { status: 502 }) });
  renderPage("/bills", <BillsPage />);
  const button = await screen.findByRole("button", { name: "Mark Rent paid" });
  fireEvent.click(button);
  await waitFor(() => expect(calls.filter((call) => call.path === path)).toHaveLength(1));
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  fireEvent.click(button);
  await waitFor(() => expect(calls.filter((call) => call.path === path)).toHaveLength(2));
  const [first, second] = calls.filter((call) => call.path === path);
  expect(second?.body).toEqual(first?.body);
});

test.each([true, false])("reviewing an existing payment only writes after choosing to link it (%s) or book a new one", async (link) => {
  const due = { ...summary.dueSoon[0]!, paymentOptions: [
    { id: "existing", date: "2026-12-05", amountCents: -24_500_00 },
    { id: "other", date: "2026-12-06", amountCents: -2_000_00 },
  ] };
  const path = "/api/v1/bills/b-rent/mark-paid";
  const calls = serve({
    "GET /api/v1/bootstrap": { ...bootstrap, bills: { ...summary, dueSoon: [due] } },
    [`POST ${path}`]: { bill: rent, transaction: { id: "existing" } },
  });
  renderPage("/bills", <BillsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Mark Rent paid" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Mark Rent paid" }));
  expect(dialog.getAllByRole("button", { name: /Link ₹/ })).toHaveLength(2);
  expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
  fireEvent.click(dialog.getByRole("button", { name: link ? /Link ₹24,500.00.*Dec/ : /Record new payment.*₹25,000.00/ }));
  await waitFor(() => expect(calls.filter((c) => c.path === path).map((c) => c.body)).toEqual([
    link ? { transactionId: "existing", dueDate: due.dueDate } : { id: expect.any(String), dueDate: due.dueDate },
  ]));
});

test("deleting a bill requires a separate confirmation, and cancelling keeps the draft", async () => {
  const calls = serve({ "DELETE /api/v1/bills/b-rent": { deleted: true } });
  renderPage("/bills", <BillsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit Rent" }));
  const name = await screen.findByDisplayValue("Rent");
  fireEvent.change(name, { target: { value: "New rent" } });
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  const confirm = await screen.findByRole("alertdialog", { name: "Delete Rent?" });
  expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
  expect(await screen.findByDisplayValue("New rent")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  fireEvent.click(await screen.findByRole("button", { name: "Delete bill" }));
  await waitFor(() => expect(calls.filter((call) => call.method === "DELETE").map((call) => call.path)).toEqual(["/api/v1/bills/b-rent"]));
});

test("a recurring suggestion prefills a draft and never schedules without confirmation", async () => {
  const boot = deferred<typeof bootstrap>();
  const calls = serve({ "GET /api/v1/bootstrap": () => boot.promise, "GET /api/v1/reports/recurring": { asOf: bootstrap.today, flags: [], monthly: [],
    suggestions: [{ accountId: "a-hdfc", categoryId: "c-food", payeeName: "Lunchbox", amountCents: -10000,
      nextDueDate: "2026-12-20", firstDate: "2026-09-20" }] } });
  renderPage("/bills", <BillsPage />);
  await waitFor(() => expect(calls.some(c => c.path.endsWith("/reports/recurring"))).toBe(true));
  boot.resolve({ ...bootstrap, bills: summary });
  const review = await screen.findByText("Recurring charges · 1 to review");
  expect(review.closest("details")?.open).toBe(false);
  const due = screen.getByRole("region", { name: "Due soon" });
  expect(due.compareDocumentPosition(review) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(review);
  fireEvent.click(await screen.findByRole("button", { name: "Review as bill" }));
  expect((screen.getByLabelText("Payee") as HTMLInputElement).value).toBe("Lunchbox");
  expect(Number((screen.getByLabelText("Amount") as HTMLInputElement).value)).toBe(100);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(calls.every(c => c.method === "GET")).toBe(true);
});

test("saving a schedule keeps income positive and a bill negative", async () => {
  const salary = bill({ id: "b-salary", name: "Salary", amountCents: 90_000_00, categoryId: null, categoryName: null });
  const calls = serve({
    "GET /api/v1/bootstrap": { ...bootstrap, bills: { ...summary, otherBills: [salary, insurance] } },
    "PATCH /api/v1/bills/b-salary": { bill: salary }, "PATCH /api/v1/bills/b-ins": { bill: insurance },
  });
  renderPage("/bills", <BillsPage />);
  for (const name of ["Salary", "Insurance"]) {
    fireEvent.click(await screen.findByRole("button", { name: `Edit ${name}` }));
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
  }
  expect(calls.filter((c) => c.method === "PATCH").map((c) => (c.body as { amountCents: number }).amountCents)).toEqual([90_000_00, -12_000_00]);
});

test("a payment another device changed says so and shows the bill as it is now", async () => {
  // An unlinked charge already covers the bill's own date, so the shown date is a later one.
  const due = { ...summary.dueSoon[0]!, dueDate: "2027-01-07" };
  let current: BillsSummary = { ...summary, dueSoon: [due] };
  const calls = serve({
    "GET /api/v1/bootstrap": () => ({ ...bootstrap, bills: current }),
    "POST /api/v1/bills/b-rent/mark-paid": () => {
      current = { ...summary, dueSoon: [] };
      return Response.json({ error: "Rent changed on another device." }, { status: 409 });
    },
  });
  renderPage("/bills", <BillsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Mark Rent paid" }));
  expect(await screen.findByText("Rent changed on another device.")).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("button", { name: "Mark Rent paid" })).toBeNull());
  expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({ dueDate: "2027-01-07" });
});
