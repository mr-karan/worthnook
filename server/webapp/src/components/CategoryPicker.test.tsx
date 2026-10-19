/** @vitest-environment jsdom */
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { BudgetCategoryPlan, BudgetPlan } from "@/api/budget";
import { setActiveCurrencyMetadata } from "@/lib/money";

const plan = vi.hoisted(() => ({ data: undefined as BudgetPlan | undefined, months: [] as string[] }));
vi.mock("@/api/householdToday", () => ({ useHouseholdToday: (enabled: boolean) => ({ month: enabled ? "2026-10" : null }) }));
vi.mock("@/api/budget", () => ({
  useBudgetPlan: (month: string, enabled: boolean) => {
    if (enabled) plan.months.push(month);
    return { data: enabled ? plan.data : undefined };
  },
}));

import { CategoryPicker } from "./CategoryPicker";

function envelope(categoryId: string, availableCents: number, status: BudgetCategoryPlan["status"]): BudgetCategoryPlan {
  return { categoryId, categoryName: categoryId, assignedCents: 0, activityCents: 0, availableCents, spendingCents: 0,
    monthLeftCents: 0, upcomingCents: 0, isCreditCardPayment: false, target: null, targetProgress: null, status,
    cashOverspentCents: 0, creditOverspentCents: 0 };
}

beforeEach(() => {
  setActiveCurrencyMetadata("INR", 2);
  plan.data = undefined;
  plan.months = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Picker() {
  const [value, setValue] = useState<string | null>(null);
  return <><output aria-label="Chosen category">{value}</output><CategoryPicker value={value} onChange={setValue} groups={[
    { group: "Everyday", categories: [{ id: "food", name: "Food" }, { id: "fuel", name: "Fuel" }] },
    { group: "Home", categories: [{ id: "rent", name: "Rent" }, { id: "home-food", name: "Food" }] },
  ]} /></>;
}

test("search finds a grouped category and Uncategorised clears it", async () => {
  render(<Picker />);
  fireEvent.click(screen.getByRole("button", { name: "Uncategorised" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Find category" }), { target: { value: "rent" } });
  fireEvent.click(await screen.findByRole("option", { name: /^Rent/ }));
  fireEvent.click(screen.getByRole("button", { name: "Rent" }));
  fireEvent.click(await screen.findByRole("option", { name: "Uncategorised" }));
  expect(screen.getByRole("button", { name: "Uncategorised" })).toBeTruthy();
});


test("same-name categories retain their identity across groups", async () => {
  render(<Picker />);
  fireEvent.click(screen.getByRole("button", { name: "Uncategorised" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Find category" }), { target: { value: "Home" } });
  fireEvent.click(await screen.findByRole("option", { name: /^Food/ }));
  expect(screen.getByLabelText("Chosen category").textContent).toBe("home-food");
});

test("each envelope shows this month's Available in the server's status tone", async () => {
  const totals = { assignedCents: 0, activityCents: 0, spendingCents: 0, monthLeftCents: 0, availableCents: 0 };
  plan.data = {
    month: "2026-10", period: { startDate: "2026-10-01", endDate: "2026-10-31", elapsedDays: 16, totalDays: 31 },
    readyToAssign: 0, readyToAssignParts: { cashCents: 0, availableCents: 0, creditOverspentCents: 0 }, totals, targetsNeededCents: 0, underfundedCents: 0,
    groups: [{ groupId: "g", groupName: "Everyday", totals,
      categories: [envelope("food", -450_00, "overspent"), envelope("rent", 12_000_00, "funded")] }],
  };
  render(<Picker />);
  expect(plan.months).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Uncategorised" }));
  // The first Food is the Everyday one; Home's Food has no envelope here.
  const [food] = await screen.findAllByRole("option", { name: /^Food/ });
  expect(plan.months).toContain("2026-10");
  const foodAvailable = food?.querySelector("[data-slot=category-available]");
  expect(foodAvailable?.textContent).toBe("-₹450.00");
  expect(foodAvailable?.className).toContain("text-destructive");
  expect((await screen.findByRole("option", { name: /^Rent/ })).textContent).toContain("₹12,000.00");
  // A category outside the plan, such as one with no envelope this month, shows no figure.
  expect((await screen.findByRole("option", { name: /^Fuel/ })).querySelector("[data-slot=category-available]")).toBeNull();
});

test("an empty ledger says categories come from Plan, even while searching", async () => {
  render(<MemoryRouter><CategoryPicker value={null} onChange={vi.fn()} groups={[]} /></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "Uncategorised" }));
  const link = await screen.findByRole("link", { name: "Set them up in Plan." });
  expect(link.getAttribute("href")).toBe("/budget");
  expect(link.parentElement?.textContent).toBe("No categories yet. Set them up in Plan.");
  fireEvent.change(screen.getByRole("combobox", { name: "Find category" }), { target: { value: "Food" } });
  expect(screen.getByRole("link", { name: "Set them up in Plan." })).toBeTruthy();
  expect(screen.queryByText("No category found.")).toBeNull();
});
