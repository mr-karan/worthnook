/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { BudgetCategoryPlan } from "@/api/budget";
import { setActiveCurrencyMetadata } from "@/lib/money";
import { TargetCard } from "./TargetCard";

const setTarget = { mutate: vi.fn(), isPending: false };
const clearTarget = { mutate: vi.fn(), isPending: false };
const autoAssign = { mutate: vi.fn(), isPending: false };

vi.mock("@/api/budget", async (loadOriginal) => ({
  ...(await loadOriginal<typeof import("@/api/budget")>()),
  useSetTarget: () => setTarget,
  useClearTarget: () => clearTarget,
  useAutoAssign: () => autoAssign,
}));

vi.mock("@/undo/UndoProvider", () => ({ useUndo: () => ({ trackAssignBatch: vi.fn() }) }));

// parseMajorUnits refuses to parse until the shell installs the server's currency.
beforeEach(() => setActiveCurrencyMetadata("INR", 2));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const rent: BudgetCategoryPlan = {
  categoryId: "rent", categoryName: "Rent", assignedCents: 10_000_00, activityCents: 0, availableCents: 10_000_00,
  spendingCents: 0, monthLeftCents: 10_000_00, upcomingCents: 0, isCreditCardPayment: false, cashOverspentCents: 0, creditOverspentCents: 0,
  target: null, targetProgress: null, status: "funded", spend: { budgetCents: 0, percent: null, state: "none" },
};

test("creating a monthly target sends the typed shape the server parses", () => {
  render(<TargetCard category={rent} month="2026-10" readyToAssign={50_000_00} />);
  fireEvent.click(screen.getByRole("button", { name: "Create target" }));
  fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: "25000" } });
  fireEvent.change(screen.getByLabelText("By"), { target: { value: "5" } });
  fireEvent.click(screen.getByRole("button", { name: "Save target" }));
  expect(setTarget.mutate).toHaveBeenCalledWith(
    { month: "2026-10", categoryId: "rent", target: { kind: "monthly", behavior: "set_aside", amountCents: 25_000_00, dueDay: 5 } },
    expect.anything(),
  );
});

test("a by-date target needs a date before it saves", () => {
  render(<TargetCard category={rent} month="2026-10" readyToAssign={50_000_00} />);
  fireEvent.click(screen.getByRole("button", { name: "Create target" }));
  fireEvent.click(screen.getByRole("tab", { name: "By date" }));
  fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: "120000" } });
  fireEvent.click(screen.getByRole("button", { name: "Save target" }));
  expect(setTarget.mutate).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("By"), { target: { value: "2027-03-31" } });
  fireEvent.change(screen.getByLabelText("Repeat"), { target: { value: "12" } });
  fireEvent.click(screen.getByRole("button", { name: "Save target" }));
  expect(setTarget.mutate).toHaveBeenCalledWith(
    expect.objectContaining({ target: { kind: "by_date", amountCents: 120_000_00, dueDate: "2027-03-31", repeatMonths: 12 } }),
    expect.anything(),
  );
});

test("meeting the target asks the server's Auto-Assign for this one category", () => {
  const underfunded: BudgetCategoryPlan = {
    ...rent,
    status: "underfunded", spend: { budgetCents: 0, percent: null, state: "none" },
    target: { kind: "monthly", behavior: "set_aside", amountCents: 25_000_00, dueDay: null },
    targetProgress: { neededCents: 25_000_00, toGoCents: 15_000_00, dueDate: null, expired: false },
  };
  render(<TargetCard category={underfunded} month="2026-10" readyToAssign={50_000_00} />);
  expect(screen.getByText("Set aside ₹25,000.00 each month")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Assign ₹15,000.00 to meet the target" }));
  expect(autoAssign.mutate).toHaveBeenCalledWith(
    { month: "2026-10", strategy: "underfunded", categoryIds: ["rent"] },
    expect.anything(),
  );
});

test("with nothing ready to assign the card points at moving money instead", () => {
  const underfunded: BudgetCategoryPlan = {
    ...rent,
    status: "underfunded", spend: { budgetCents: 0, percent: null, state: "none" },
    target: { kind: "monthly", behavior: "set_aside", amountCents: 25_000_00, dueDay: null },
    targetProgress: { neededCents: 25_000_00, toGoCents: 15_000_00, dueDate: null, expired: false },
  };
  render(<TargetCard category={underfunded} month="2026-10" readyToAssign={0} />);
  expect(screen.queryByRole("button", { name: /to meet the target/ })).toBeNull();
  expect(screen.getByText(/Move money from another category/)).toBeTruthy();
});
