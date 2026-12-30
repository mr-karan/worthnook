/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { Bill, BillsSummary } from "@/lib/types";
import { authStatus, bills, bootstrap, deferred, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { BillsPage } from "./BillsPage";

const bill = (overrides: Partial<Bill>): Bill => ({
  id: "b-rent", name: "Rent", payeeName: "Landlord", accountId: "a-hdfc", categoryId: "c-rent", amountCents: -25_000_00,
  cadence: "monthly", nextDueDate: "2026-12-07", endDate: null, anchorDay: 7, autopay: false, remindDaysBefore: 2, active: true, notes: null,
  createdAt: 0, updatedAt: 0, accountName: "HDFC Savings", categoryName: "Rent", ...overrides,
});

const rent = bill({});
const netflix = bill({ id: "b-netflix", name: "Netflix", payeeName: "Netflix", amountCents: -499_00, autopay: true, categoryId: null, categoryName: null });
const gym = bill({ id: "b-gym", name: "Gym", amountCents: -1_000_00, nextDueDate: "2026-12-20", categoryId: "c-food", categoryName: "Dining out" });
const insurance = bill({ id: "b-ins", name: "Insurance", amountCents: -12_000_00, cadence: "yearly", nextDueDate: "2027-04-01" });

const summary: BillsSummary = {
  ...bills, otherBills: [{ ...insurance, ended: false }],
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

  const lead = await screen.findByRole("region", { name: "Left to pay in December" });
  expect(within(lead).getByText("₹26,000")).toBeTruthy();
  expect(within(lead).getByText("₹499 paid of ₹26,499")).toBeTruthy();

  expect(screen.getAllByRole("button", { name: "Add bill" })).toHaveLength(1);
  expect(calls.filter((call) => call.path.startsWith("/api/v1/bills"))).toEqual([]);
  const dueSoon = screen.getByRole("region", { name: "Due in the next 7 days" });
  expect(within(dueSoon).getByText("· Rent")).toBeTruthy();
  expect(within(dueSoon).getByText("Due tomorrow")).toBeTruthy();
  expect(within(dueSoon).getByText("Covered")).toBeTruthy();
  const upcoming = screen.getByRole("region", { name: "Later this month" });
  // Ready to Assign holds ₹12,500, so nothing is missing yet.
  expect(within(upcoming).getByText("₹1,000 to set aside")).toBeTruthy();
  const paid = screen.getByRole("region", { name: "Paid this month" });
  expect(within(paid).getByText("Autopay")).toBeTruthy();
  expect(within(paid).getByText("· Next due 7 Dec 2026")).toBeTruthy();
  expect(within(paid).getByRole("link", { name: "View payment" })).toBeTruthy();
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

test("a double click pays one bill, and the message can undo it", async () => {
  let paid = false;
  const second = { ...summary.dueSoon[0]!, bill: gym, dueDate: "2026-12-08" };
  const calls = serve({
    "GET /api/v1/bootstrap": () => ({ ...bootstrap, bills: { ...summary, upcoming: [], dueSoon: paid ? [second] : [summary.dueSoon[0]!, second] } }),
    "POST /api/v1/bills/b-rent/mark-paid": () => { paid = true; return { bill: rent, transaction: { id: "t-rent" }, changeId: 41 }; },
    "POST /api/v1/bills/b-gym/mark-paid": { bill: gym, transaction: { id: "t-gym" }, changeId: 42 },
    "POST /api/v1/changes/undo": { changeId: 43 },
  });
  renderPage("/bills", <BillsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Mark Rent paid" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Mark Rent paid" })).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Mark Gym paid" }));
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(calls.find((call) => call.path === "/api/v1/changes/undo")?.body).toEqual({ id: 41 }));
  expect(calls.some((call) => call.path === "/api/v1/bills/b-gym/mark-paid")).toBe(false);
});

test("a new bill is sent as a negative amount on its account", async () => {
  const calls = serve({ "POST /api/v1/bills": { bill: rent } });
  renderPage("/bills", <BillsPage />);

  await screen.findByRole("region", { name: "Left to pay in December" });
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
  expect(screen.getByText("1 repeating charge isn’t in your bills yet.")).toBeTruthy();
  const due = screen.getByRole("region", { name: "Due in the next 7 days" });
  expect(due.compareDocumentPosition(review) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Review" }));
  await waitFor(() => expect(review.closest("details")?.open).toBe(true));
  fireEvent.click(await screen.findByRole("button", { name: "Add as bill" }));
  expect((screen.getByLabelText("Payee") as HTMLInputElement).value).toBe("Lunchbox");
  expect(Number((screen.getByLabelText("Amount") as HTMLInputElement).value)).toBe(100);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(calls.every(c => c.method === "GET")).toBe(true);
});

test("saving a schedule keeps income positive and a bill negative", async () => {
  const salary = bill({ id: "b-salary", name: "Salary", amountCents: 90_000_00, categoryId: null, categoryName: null });
  const calls = serve({
    "GET /api/v1/bootstrap": { ...bootstrap, bills: { ...summary, otherBills: [salary, insurance].map((row) => ({ ...row, ended: false })) } },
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

test("an ignored charge stays hidden", async () => {
  const charge = { accountId: "a-hdfc", categoryId: null, payeeName: "Lunchbox", amountCents: -10000, nextDueDate: "2026-12-20", firstDate: "2026-09-20" };
  serve({ "GET /api/v1/reports/recurring": { asOf: bootstrap.today, flags: [], monthly: [], suggestions: [charge] } });
  window.localStorage.removeItem("worthnook_ignored_charges");
  renderPage("/bills", <BillsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Review" }));
  fireEvent.click(await screen.findByRole("button", { name: "Ignore Lunchbox" }));
  expect(screen.queryByText(/repeating charge/)).toBeNull();
  cleanup();
  renderPage("/bills", <BillsPage />);
  await screen.findByRole("region", { name: "Left to pay in December" });
  expect(screen.queryByText(/repeating charge/)).toBeNull();
  window.localStorage.removeItem("worthnook_ignored_charges");
});

test("overdue bills lead, next month's first bills show at month end, and a gap no money can fill is short", async () => {
  const late = { ...summary.dueSoon[0]!, bill: gym, dueDate: "2026-12-01", daysUntilDue: -28, status: "overdue" as const, covered: false, shortCents: 20_000_00 };
  const next = { ...summary.dueSoon[0]!, dueDate: "2027-01-02", daysUntilDue: 4, covered: false, shortCents: 25_000_00 };
  const totals = { ...bills.totals, committedCents: 0, unpaidCents: 0, paidCents: 0 };
  serve({ "GET /api/v1/bootstrap": { ...bootstrap, bills: { ...bills, totals, dueSoon: [late, next] } } });
  renderPage("/bills", <BillsPage />);
  const overdue = await screen.findByRole("region", { name: "Overdue" });
  expect(within(overdue).getByText("Short by ₹20,000")).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Due in the next 7 days" })).getByText("2 Jan 2027")).toBeTruthy();
  // January's plan funds it.
  expect(screen.getByText("₹25,000 to set aside")).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Left to pay in December" })).getByText(/1 Dec/)).toBeTruthy();
  expect(screen.getByText(/never pays bills or connects to your bank/)).toBeTruthy();
});

test("a new bill starts on a bank account, not a card, and Save stays outside the part that scrolls", async () => {
  const [bank] = bootstrap.accounts;
  serve({ "GET /api/v1/bootstrap": { ...bootstrap, bills: summary, accounts: [{ ...bank, id: "a-card", name: "Card", kind: "credit_card" }, bank] } });
  renderPage("/bills", <BillsPage />);
  await screen.findByRole("region", { name: "Left to pay in December" });
  fireEvent.click(screen.getByRole("button", { name: "Add bill" }));
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText(bank!.name);
  const save = dialog.querySelector("button[type=submit]")!;
  expect(save.closest(".overflow-y-auto")).toBeNull();
  expect(dialog.querySelector(".overflow-y-auto")).toBeTruthy();
});

test("Skip this one moves the bill on without a payment, says when it is next due, and can be undone", async () => {
  const calls = serve({
    "POST /api/v1/bills/b-rent/skip": { bill: { ...rent, nextDueDate: "2027-01-07" }, changeId: 51 },
    "POST /api/v1/changes/undo": { id: 52 },
  });
  renderPage("/bills", <BillsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "More for Rent" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Skip this one" }));
  expect(await screen.findByText("Rent skipped. Next due 7 Jan 2027.")).toBeTruthy();
  expect(calls.find((call) => call.path === "/api/v1/bills/b-rent/skip")?.body).toEqual({ dueDate: "2026-12-07" });
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(calls.find((call) => call.path === "/api/v1/changes/undo")?.body).toEqual({ id: 51 }));
});

test("a bill can end on a date, and a one-off sends none", async () => {
  const calls = serve({ "POST /api/v1/bills": { bill: rent } });
  renderPage("/bills", <BillsPage />);
  const posts = () => calls.filter((call) => call.method === "POST" && call.path === "/api/v1/bills").map((call) => call.body);
  await screen.findByRole("region", { name: "Left to pay in December" });
  fireEvent.click(screen.getByRole("button", { name: "Add bill" }));
  await within(screen.getByRole("dialog")).findByText("HDFC Savings");
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Loan" } });
  fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "799" } });
  const end = screen.getByLabelText("Ends on (optional)");
  const save = () => fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
  fireEvent.change(end, { target: { value: "1 Dec 2026" } });
  save();
  expect(await screen.findByText("Choose 6 Dec 2026 or later, or leave this empty.")).toBeTruthy();
  fireEvent.change(end, { target: { value: "next year" } });
  save();
  await waitFor(() => expect(end.getAttribute("aria-invalid")).toBe("true"));
  expect(posts()).toEqual([]);
  fireEvent.change(end, { target: { value: "6 Jun 2027" } });
  fireEvent.change(screen.getByLabelText("Repeats"), { target: { value: "once" } });
  expect(screen.queryByLabelText("Ends on (optional)")).toBeNull();
  save();
  await waitFor(() => expect(posts()).toMatchObject([{ cadence: "once", endDate: null }]));
});

test("a bill that has ended says so, and can be made active again with a later end date", async () => {
  const loan = bill({ id: "b-loan", name: "Loan", active: false, nextDueDate: "2027-01-07", endDate: "2026-12-31" });
  const calls = serve({
    "GET /api/v1/bootstrap": { ...bootstrap, bills: { ...summary, otherBills: [{ ...loan, ended: true }],
      paidThisMonth: [{ ...summary.paidThisMonth[0]!, bill: loan }] } },
    "PATCH /api/v1/bills/b-loan": { bill: loan },
  });
  renderPage("/bills", <BillsPage />);
  const others = within(await screen.findByRole("region", { name: "Other bills" }));
  expect(others.getByText("Ended")).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Paid this month" })).getByText("· Last payment")).toBeTruthy();
  fireEvent.click(others.getByRole("button", { name: "Edit Loan" }));
  fireEvent.click(await screen.findByRole("switch", { name: "Make this bill active again" }));
  fireEvent.change(screen.getByLabelText("Ends on (optional)"), { target: { value: "31 Dec 2027" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.find((call) => call.method === "PATCH")?.body).toMatchObject({ active: true, endDate: "2027-12-31" }));
});
