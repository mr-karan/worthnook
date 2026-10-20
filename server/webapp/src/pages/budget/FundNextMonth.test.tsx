/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { MonthAhead } from "@/api/monthAhead";
import { setActiveCurrencyMetadata } from "@/lib/money";
import { expectNoSeriousAxeViolations } from "@/test/accessibility";

const state = vi.hoisted(() => ({ data: undefined as MonthAhead | undefined }));
const autoAssign = { mutate: vi.fn(), isPending: false };
vi.mock("@/api/monthAhead", () => ({ useMonthAhead: () => ({ data: state.data }) }));
vi.mock("@/api/budget", async (loadOriginal) => ({
  ...(await loadOriginal<typeof import("@/api/budget")>()),
  useAutoAssign: () => autoAssign,
}));
vi.mock("@/undo/UndoProvider", () => ({ useUndo: () => ({ trackAssignBatch: vi.fn() }) }));

import { FundNextMonth } from "./FundNextMonth";

function fixture(): MonthAhead {
  return {
    today: "2026-10-27", month: "2026-10", state: "current", fundedThrough: "2026-10-31", daysAhead: 4,
    next: { month: "2026-11", startDate: "2026-11-01", endDate: "2026-11-30",
      targetsCostCents: 4_27_560_00, neededCents: 4_27_560_00, assignedCents: 0, toGoCents: 4_27_560_00, assignableCents: 4_27_560_00 },
    expectedIncome: { cents: 4_27_663_00, basisMonths: 2 },
  };
}

beforeEach(() => {
  setActiveCurrencyMetadata("INR", 2);
  state.data = fixture();
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

test("shows next month's targets against expected income and funds next month at its targets", async () => {
  const { container } = render(<FundNextMonth month="2026-10" />);
  expect(screen.getByRole("heading", { name: "Next month: November" })).toBeTruthy();
  expect(container.querySelector("[data-slot=targets-vs-income]")?.textContent).toBe("₹4,27,560.00 of ₹4,27,663.00");
  fireEvent.click(screen.getByRole("button", { name: "Fund November ₹4,27,560.00" }));
  expect(autoAssign.mutate).toHaveBeenCalledWith({ month: "2026-11", strategy: "underfunded" }, expect.anything());
  await expectNoSeriousAxeViolations(container);
});

test("a funded next month offers no action", () => {
  state.data = { ...fixture(), state: "ahead", next: { ...fixture().next, assignedCents: 4_27_560_00, toGoCents: 0, assignableCents: 0 } };
  render(<FundNextMonth month="2026-10" />);
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByText("November is funded.")).toBeTruthy();
});

test("Ready to Assign short of the need says how much it covers", () => {
  state.data = { ...fixture(), next: { ...fixture().next, assignableCents: 1_00_000_00 } };
  render(<FundNextMonth month="2026-10" />);
  expect(screen.getByText(/Ready to Assign covers ₹1,00,000.00 of it now\./)).toBeTruthy();
});

test("only the current month shows it", () => {
  const { container } = render(<FundNextMonth month="2026-11" />);
  expect(container.innerHTML).toBe("");
});

test("expected income names its basis", () => {
  render(<FundNextMonth month="2026-10" />);
  expect(screen.getByText("Expected income is the lower of your last 2 complete months of income.")).toBeTruthy();
});
