/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, expect, test, vi } from "vitest";

import type { BudgetCategoryPlan } from "@/api/budget";
import type { Recurrence } from "@/api/recurrences";
import { api } from "@/lib/api";
import { expectNoSeriousAxeViolations } from "@/test/accessibility";
import { formatPeriodDate } from "@/pages/overview/periodDates";
import { PlanCommitments } from "./PlanCommitments";

const schedule: Recurrence = {
  id: "rent-schedule", accountId: "bank", categoryId: "rent", payeeName: "Synthetic Landlord",
  amountCents: -900_00, notes: "Saved agreement", cadence: "monthly", interval: 1,
  nextDate: "2026-08-01", anchorDay: 1, createdAt: 1, updatedAt: 1,
};
const category: BudgetCategoryPlan = {
  categoryId: "rent", categoryName: "Rent", assignedCents: 0, activityCents: 0, availableCents: 0,
  spendingCents: 0, monthLeftCents: 0, upcomingCents: 900_00, isCreditCardPayment: false, cashOverspentCents: 0, creditOverspentCents: 0, target: null, targetProgress: null, status: "empty",
  spend: { budgetCents: 0, percent: null, state: "none" },
};
let schedules = [schedule];
let schedulesError = false;
let loading = false;
const retrySchedules = vi.fn();
vi.mock("@/api/recurrences", async (original) => ({
  ...await original<typeof import("@/api/recurrences")>(),
  useRecurrences: () => ({ data: schedules, isError: schedulesError, isLoading: loading, refetch: retrySchedules }),
}));
afterEach(() => {
  cleanup(); schedules = [schedule]; schedulesError = false; loading = false; vi.clearAllMocks(); vi.restoreAllMocks();
});
function mount(categories = [category], month = "2026-08") {
  const select = vi.fn();
  const view = render(<MemoryRouter><PlanCommitments period={{ startDate: `${month}-01`, endDate: `${month}-31` }} categories={categories} onSelectCategory={select} /></MemoryRouter>);
  return { ...view, select };
}

test("uncategorised and already budgeted schedules remain evidence, never an additional funding total", async () => {
  schedules = [schedule, { ...schedule, id: "uncat", categoryId: null, payeeName: "Uncategorised bill" }, { ...schedule, id: "income", amountCents: 1500_00, payeeName: "Income" }];
  const { select, container } = mount();
  expect(container.querySelector("[data-slot=schedules-summary]")?.textContent)
    .toBe(`2 schedules, next due ${formatPeriodDate(schedule.nextDate)}.`);
  expect(container.textContent).toContain("Not added to the plan totals");
  expect(screen.queryByText("Uncategorised bill")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  expect(screen.getByText("Uncategorised bill")).toBeTruthy();
  expect(screen.queryByText("Income")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Actions for Synthetic Landlord" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Open Rent" }));
  expect(select).toHaveBeenCalledWith("rent");
  await expectNoSeriousAxeViolations(container);
});

test("schedules before and after the selected month stay in separate collapsed groups", () => {
  schedules = [
    { ...schedule, id: "earlier", nextDate: "2026-07-15", payeeName: "Earlier bill" },
    schedule,
    { ...schedule, id: "later", nextDate: "2026-11-15", payeeName: "Later bill" },
  ];
  mount();
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  expect(screen.getByText("Synthetic Landlord")).toBeTruthy();
  expect(screen.queryByText("Earlier bill")).toBeNull();
  expect(screen.queryByText("Later bill")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Later (1)" }));
  expect(screen.queryByText("Earlier bill")).toBeNull();
  expect(screen.getByText("Later bill")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Earlier (1)" }));
  expect(screen.getByText("Earlier bill")).toBeTruthy();
});

test("a failed schedule read suppresses stale figures rather than showing them", () => {
  schedulesError = true;
  mount();
  expect(screen.getAllByText("Could not load schedules.").length).toBeGreaterThan(0);
  expect(screen.queryByText("Synthetic Landlord")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(retrySchedules).toHaveBeenCalledOnce();
});

test("loading and empty sources never certify no payment obligations", () => {
  schedules = []; loading = true;
  mount([]);
  expect(screen.getAllByText("Loading schedules…").length).toBeGreaterThan(0);
  expect(screen.queryByText(/Bills without a schedule do not show here/)).toBeNull();
  cleanup(); loading = false; mount([]);
  expect(screen.getByText("No outgoing schedules.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  expect(screen.getByText(/Bills without a schedule do not show here/)).toBeTruthy();
});

test("unnamed schedules use their category and show a human next date in a list", () => {
  schedules = [{ ...schedule, payeeName: null, nextDate: "2026-08-15" }];
  const { container } = mount();
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  const item = screen.getByRole("listitem");
  expect(within(item).getByText("Rent")).toBeTruthy();
  expect(within(item).getByText("Rent · every month")).toBeTruthy();
  const date = within(item).getByText(formatPeriodDate("2026-08-15"));
  expect(date.getAttribute("datetime")).toBe("2026-08-15");
  expect(date.textContent).not.toBe("2026-08-15");
  expect(screen.queryByText("Scheduled payment")).toBeNull();
  expect(container.textContent).not.toContain("Not due in the selected month");
  fireEvent.click(within(item).getByRole("button", { name: "Actions for Rent" }));
  expect(screen.getByRole("menuitem", { name: "Account activity" }).getAttribute("href"))
    .toBe("/transactions?accounts=bank&range=all");
});

test("a schedule without a payee or category uses its note without inventing a name", () => {
  schedules = [{ ...schedule, payeeName: null, categoryId: null, notes: "Index SIP" }];
  mount([]);
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  expect(screen.getByText("Index SIP")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Actions for Index SIP" })).toBeTruthy();
});

test("the list adds, edits and deletes schedules through their dialogs", async () => {
  const del = vi.spyOn(api, "del").mockResolvedValue({ deleted: true, id: schedule.id });
  vi.spyOn(api, "get").mockResolvedValue({ accounts: [], categories: [], groups: [], payees: [] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><PlanCommitments period={{ startDate: "2026-08-01", endDate: "2026-08-31" }} categories={[category]} onSelectCategory={vi.fn()} /></MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  fireEvent.click(screen.getByRole("button", { name: "Add schedule" }));
  expect(await screen.findByRole("heading", { name: "Add schedule" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  fireEvent.click(screen.getByRole("button", { name: "Actions for Synthetic Landlord" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit schedule" }));
  expect(await screen.findByRole("heading", { name: "Edit schedule" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  fireEvent.click(screen.getByRole("button", { name: "Actions for Synthetic Landlord" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete schedule" }));
  const confirm = await screen.findByRole("alertdialog");
  fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(del).toHaveBeenCalledWith("/api/v1/recurrences/rent-schedule"));
});
