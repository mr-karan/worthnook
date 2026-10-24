/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, test } from "vitest";

import type { BudgetCategoryPlan } from "@/api/budget";
import { fmtCents } from "@/lib/money";
import { expectNoSeriousAxeViolations } from "@/test/accessibility";
import { BudgetBurnDown } from "./BudgetBurnDown";

afterEach(cleanup);

const PERIOD = { startDate: "2026-08-01", endDate: "2026-08-31", elapsedDays: 15, totalDays: 31 };
const category = (categoryId: string, assignedCents: number, spendingCents: number, isCreditCardPayment = false): BudgetCategoryPlan => ({
  categoryId, categoryName: categoryId, assignedCents, activityCents: -spendingCents, availableCents: assignedCents - spendingCents,
  spendingCents, monthLeftCents: assignedCents - spendingCents, upcomingCents: 0, isCreditCardPayment, cashOverspentCents: 0, creditOverspentCents: 0, target: null, targetProgress: null, status: "empty", spend: { budgetCents: 0, percent: null, state: "none" },
});

function view(categories: BudgetCategoryPlan[]) {
  return render(<MemoryRouter><BudgetBurnDown categories={categories} period={PERIOD} /></MemoryRouter>);
}

test("each envelope names its spending, plan and status in text, with a bar per status", async () => {
  const rendered = view([
    category("Groceries", 8_000_00, 8_120_00),
    category("Fuel", 1_000_00, 700_00),
    category("Rent", 9_000_00, 0),
    category("Card", 500_00, 0, true),
  ]);
  expect(rendered.container.querySelector("[data-slot=burn-down-summary]")?.textContent).toBe("1 over budget, 1 ahead of pace.");
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  const rows = [...rendered.container.querySelectorAll("[data-slot=burn-down-row]")];
  expect(rows.map((row) => row.textContent)).toEqual([
    `GroceriesOver budget${fmtCents(8_120_00)} of ${fmtCents(8_000_00)}`,
    `FuelAhead of pace${fmtCents(700_00)} of ${fmtCents(1_000_00)}`,
    `RentOn pace${fmtCents(0)} of ${fmtCents(9_000_00)}`,
  ]);
  expect(rows[0]?.getAttribute("href")).toBe("/transactions?range=custom&start=2026-08-01&end=2026-08-31&metric=spending&category=Groceries");
  const bars = [...rendered.container.querySelectorAll("[data-slot=burn-down-bar]")];
  expect(bars.map((bar) => [bar.getAttribute("data-status"), bar.getAttribute("fill")])).toEqual([
    ["over-budget", "var(--money-out)"],
    ["over-pace", "var(--warning)"],
    ["on-pace", "var(--money-in)"],
  ]);
  expect(rendered.container.querySelector(".recharts-reference-line")).not.toBeNull();
  expect(rendered.container.textContent).toContain("15 of 31 days gone");
  await expectNoSeriousAxeViolations(rendered.container);
});

test("the chart stays closed until asked for, under a summary of what it holds", () => {
  view([category("Fuel", 1_000_00, 300_00), category("Rent", 9_000_00, 0)]);
  expect(screen.getByText("All 2 categories on pace.")).toBeTruthy();
  expect(screen.queryByText("Fuel")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  expect(screen.getByText("Fuel")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Hide" }));
  expect(screen.queryByText("Fuel")).toBeNull();
});

test("a plan with nothing budgeted draws nothing", () => {
  const rendered = view([category("Card", 500_00, 0, true), category("Fuel", 0, 700_00)]);
  expect(rendered.container.innerHTML).toBe("");
});

test("a bar past 150% of its plan is cut at the cap, says so, and keeps its exact amount", () => {
  const rendered = view([category("Fuel", 1_000_00, 2_500_00), category("Rent", 9_000_00, 1_000_00)]);
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  expect(rendered.container.textContent).toContain("Bars stop at 150% of plan.");
  expect(rendered.container.textContent).toContain(`${fmtCents(2_500_00)} of ${fmtCents(1_000_00)}`);
  const bars = [...rendered.container.querySelectorAll("[data-slot=burn-down-bar]")];
  expect(bars.map((bar) => bar.hasAttribute("data-cut"))).toEqual([true, false]);
});

test("the decorative chart takes no keyboard focus; the rows beside it carry the links", () => {
  const rendered = view([category("Fuel", 1_000_00, 300_00)]);
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  const chart = rendered.container.querySelector("[data-slot=chart]")!;
  expect(chart.getAttribute("aria-hidden")).toBe("true");
  expect(chart.querySelector("[tabindex='0']")).toBeNull();
});
