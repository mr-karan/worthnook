/** @vitest-environment jsdom */
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { Standing } from "@/api/standing";
import { setActiveCurrencyMetadata } from "@/lib/money";
import { expectNoSeriousAxeViolations } from "@/test/accessibility";

const state = vi.hoisted(() => ({ data: undefined as Standing | undefined }));
vi.mock("@/api/standing", () => ({
  useStanding: () => ({ data: state.data, isLoading: false, isError: false, error: null, refetch: vi.fn() }),
}));

import { BigPicture, WhereYouStand } from "./WhereYouStand";

function fixture(): Standing {
  return {
    currencyCode: "INR", month: "2026-10", today: "2026-10-16", nextSalaryDate: "2026-11-01",
    readyToAssign: { cents: 39_500_00, state: "unassigned" },
    actions: {
      overspent: { cents: 4_500_00, categories: [{ categoryId: "food", name: "Food", availableCents: -4_500_00 }] },
      underfunded: { count: 2, cents: 6_000_00 },
      cardBills: [
        { accountId: "axis", name: "Axis", dueDate: "2026-10-07", owedCents: 900_00, envelopeAvailableCents: 900_00, shortCents: 0, state: "overdue" },
        { accountId: "card", name: "HDFC Regalia", dueDate: "2026-10-25", owedCents: 3_000_00, envelopeAvailableCents: 3_000_00, shortCents: 0, state: "covered" },
        { accountId: "card2", name: "Amex", dueDate: "2026-10-28", owedCents: 2_000_00, envelopeAvailableCents: 500_00, shortCents: 1_500_00, state: "short" },
        { accountId: "travel", name: "Forex card", dueDate: "2026-10-30", owedCents: 1_000_00, envelopeAvailableCents: null, shortCents: 1_000_00, state: "not_in_plan" },
      ],
      bankMessages: { count: 0 },
    },
    runway: { months: 1.7, averageMonthlySpendingCents: 25_000_00, basisMonths: 2, ageOfMoneyDays: 23 },
    netPosition: { assetsCents: 48_900_00, debtsCents: 6_400_00, netCents: 42_500_00 },
    setup: { hasAccount: true, hasAssigned: true, hasTransaction: true },
  };
}

beforeEach(() => {
  setActiveCurrencyMetadata("INR", 2);
  state.data = fixture();
});
afterEach(cleanup);

function view() {
  return render(<MemoryRouter><WhereYouStand enabled /><BigPicture enabled /></MemoryRouter>);
}

test("each action row links to its fix and shows the server's figures", async () => {
  const { container } = view();
  const actions = within(screen.getAllByRole("list")[0]!);
  expect(actions.getByRole("link", { name: /Food is overspent by ₹4,500.00/ }).getAttribute("href")).toBe("/budget?filter=overspent");
  expect(actions.getByRole("link", { name: /2 targets need ₹6,000.00/ }).getAttribute("href")).toBe("/budget?filter=underfunded");
  const bill = (name: RegExp) => actions.getByRole("link", { name });
  const covered = bill(/^Covered\s*HDFC Regalia bill ₹3,000.00 is due .*covers it\.$/);
  expect(covered.getAttribute("href")).toBe("/transactions?accounts=card");
  expect(covered.getAttribute("data-tone")).toBe("ok");
  const overdue = bill(/^Overdue\s*Axis bill ₹900.00 was due [^.]*\.$/);
  expect(overdue.getAttribute("data-tone")).toBe("danger");
  expect(bill(/^Short\s*Amex bill .* short by ₹1,500.00\.$/).getAttribute("data-tone")).toBe("warning");
  const notInPlan = bill(/^Not in plan\s*Forex card .* This card is not in the plan\.$/);
  expect(notInPlan.getAttribute("data-tone")).toBe("muted");
  expect(notInPlan.textContent).not.toContain("set aside");
  expect(actions.queryByText(/Review/)).toBeNull();
  expect(screen.getByRole("link", { name: /Ready to Assign/ }).textContent).toContain("₹39,500.00");
  expect(screen.getByText("1.7 months")).toBeTruthy();
  expect(screen.getByText(/average over the last 2 months/)).toBeTruthy();
  expect(screen.getByText("Age of Money").closest("li")?.textContent).toBe("Age of MoneyThe average time money stays before you spend it.23 days");
  const net = screen.getByRole("link", { name: /Net position/ });
  expect(net.textContent).toContain("₹42,500.00");
  expect(net.textContent).toContain("Assets ₹48,900.00 · Debts ₹6,400.00");
  await expectNoSeriousAxeViolations(container);
});

test("a settled month says nothing needs action and over-assignment says what to do", () => {
  const data = fixture();
  state.data = {
    ...data,
    readyToAssign: { cents: -1_000_00, state: "over_assigned" },
    actions: { overspent: { cents: 0, categories: [] }, underfunded: { count: 0, cents: 0 }, cardBills: [], bankMessages: { count: 0 } },
    runway: { months: null, averageMonthlySpendingCents: null, basisMonths: 0, ageOfMoneyDays: null },
  };
  view();
  expect(screen.getByText("Nothing needs action now.")).toBeTruthy();
  expect(screen.getByRole("link", { name: /Assigned more than you have/ }).textContent).toContain("-₹1,000.00");
  const runway = document.querySelector("[data-slot=standing-runway]");
  expect(runway?.tagName).toBe("P");
  expect(runway?.textContent).toBe("Runway and Age of Money show after one full month of spending.");
  expect(screen.queryByText("No history yet")).toBeNull();
});

test("a known Age of Money joins the quiet runway line", () => {
  state.data = { ...fixture(), runway: { months: null, averageMonthlySpendingCents: null, basisMonths: 0, ageOfMoneyDays: 4 } };
  view();
  expect(document.querySelector("[data-slot=standing-runway]")?.textContent)
    .toBe("Runway shows after one full month of spending. Age of Money: 4 days, the average time money stays before you spend it.");
});
