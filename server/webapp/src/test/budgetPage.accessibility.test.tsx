/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { BudgetPlan } from "@/api/budget";
import { BudgetPage } from "@/pages/BudgetPage";
import { expectNoSeriousAxeViolations } from "./accessibility";

const basePlan: BudgetPlan = {
  month: "2026-08",
  period: { startDate: "2026-08-01", endDate: "2026-08-31", elapsedDays: 15, totalDays: 31 },
  readyToAssign: 3_500_00, readyToAssignParts: { cashCents: 3_500_00, availableCents: 0, creditOverspentCents: 0, laterAssignedCents: 0 }, targetsNeededCents: 0, underfundedCents: 0,
  totals: { assignedCents: 17_000_00, activityCents: 0, spendingCents: 17_120_00, monthLeftCents: -120_00, availableCents: -120_00 },
  groups: [
    {
      groupId: "cards",
      groupName: "Credit card payments",
      totals: { assignedCents: 0, activityCents: 0, spendingCents: 0, monthLeftCents: 0, availableCents: 0 },
      categories: [{
        categoryId: "card-payment",
        categoryName: "Synthetic Card",
        assignedCents: 0,
        activityCents: 0,
        availableCents: 0,
        spendingCents: 0,
        monthLeftCents: 0,
        upcomingCents: 800_00,
        isCreditCardPayment: true, cashOverspentCents: 0, creditOverspentCents: 0, target: null, targetProgress: null, status: "empty", spend: { budgetCents: 0, percent: null, state: "none" },
      }],
    },
    {
      groupId: "needs",
      groupName: "Needs",
      totals: { assignedCents: 17_000_00, activityCents: 0, spendingCents: 17_120_00, monthLeftCents: -120_00, availableCents: -120_00 },
      categories: [{
        categoryId: "groceries",
        categoryName: "Groceries",
        assignedCents: 8_000_00,
        activityCents: -8_120_00,
        availableCents: -120_00,
        spendingCents: 8_120_00,
        monthLeftCents: -120_00,
        // ₹880 scheduled against a ₹120 overdraft: one ₹1,000 need, not ₹1,120.
        upcomingCents: 880_00,
        isCreditCardPayment: false, cashOverspentCents: 0, creditOverspentCents: 0, target: null, targetProgress: null, status: "overspent", spend: { budgetCents: 0, percent: null, state: "none" },
      }, {
        categoryId: "rent",
        categoryName: "Rent",
        assignedCents: 9_000_00,
        activityCents: -9_000_00,
        availableCents: 0,
        spendingCents: 9_000_00,
        monthLeftCents: 0,
        upcomingCents: 0,
        isCreditCardPayment: false, cashOverspentCents: 0, creditOverspentCents: 0, target: null, targetProgress: null, status: "empty", spend: { budgetCents: 0, percent: null, state: "none" },
      }],
    },
  ],
};

function required<T>(value: T | null | undefined, label: string): T {
  if (value == null) throw new Error(`${label} is missing`);
  return value;
}

/** The plan the mocked query serves; tests needing another money position reassign it. */
let plan: BudgetPlan = basePlan;

const mutation = {
  mutate: vi.fn(),
  mutateAsync: vi.fn().mockResolvedValue(basePlan),
  isPending: false,
};

vi.mock("@/hooks/useSession", () => ({
  useSignedIn: () => true,
}));
vi.mock("@/api/householdToday", () => ({
  useHouseholdToday: () => ({ today: "2026-08-15", month: "2026-08", isError: false }),
}));


/** jsdom has no matchMedia; stubbed so each suite picks one of the two Plan layouts. */
const viewport = vi.hoisted(() => ({ stacked: false }));
vi.mock("@/hooks/useMediaQuery", () => ({ useMediaQuery: () => viewport.stacked }));

vi.mock("@/api/monthAhead", () => ({ useMonthAhead: () => ({ data: undefined, isLoading: false, isError: false, error: null }) }));
vi.mock("@/api/budget", async (loadOriginal) => {
  const original = await loadOriginal<typeof import("@/api/budget")>();
  return {
    ...original,
    useBudgetPlan: () => ({ data: plan, isLoading: false, isError: false, error: null, refetch: vi.fn() }),
    useAssignBudget: () => mutation,
    useMoveBudget: () => mutation,
    useSetTarget: () => mutation,
    useClearTarget: () => mutation,
    useAutoAssign: () => mutation,
    useAutoAssignPreview: () => ({ data: { strategies: [] }, isLoading: false, isError: false }),
  };
});

vi.mock("@/undo/UndoProvider", () => ({
  useUndo: () => ({ trackAssign: vi.fn(), trackMove: vi.fn(), trackAssignBatch: vi.fn() }),
}));

vi.mock("@/api/recurrences", () => ({
  useRecurrences: () => ({ data: [], isLoading: false, isError: false }),
}));

afterEach(() => {
  cleanup();
  plan = basePlan;
  viewport.stacked = false;
  mutation.mutate.mockClear();
});

describe("Budget rendered accessibility", () => {
  const toolbar = () => screen.getByRole("region", { name: "Plan controls" });

  test("has no serious or critical axe violations with funded and overspent rows", async () => {
    const view = render(<MemoryRouter><BudgetPage /></MemoryRouter>);
    await expectNoSeriousAxeViolations(view.container);
  });

  test("applies Left resolution filters from the URL", () => {
    render(<MemoryRouter initialEntries={["/budget?filter=overspent"]}><BudgetPage /></MemoryRouter>);
    expect(screen.getByRole("button", { name: "1 overspent" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Groceries")).toBeTruthy();
    expect(screen.queryByText("Rent")).toBeNull();
  });

  // The filter reads the server's status word; the browser never derives state.
  test("filters read the server's status, not the figures", () => {
    const cards = required(basePlan.groups[0], "Card group");
    const needs = required(basePlan.groups[1], "Needs group");
    const groceries = required(needs.categories[0], "Groceries");
    const rent = required(needs.categories[1], "Rent");
    plan = {
      ...basePlan,
      groups: [cards, {
        ...needs,
        categories: [
          { ...groceries, availableCents: -41_159_00, status: "funded", spend: { budgetCents: 0, percent: null, state: "none" } },
          { ...rent, availableCents: 500_00, status: "overspent", spend: { budgetCents: 0, percent: null, state: "none" } },
        ],
      }],
    };
    render(<MemoryRouter initialEntries={["/budget?filter=overspent"]}><BudgetPage /></MemoryRouter>);
    expect(screen.getByRole("button", { name: "1 overspent" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Rent")).toBeTruthy();
    expect(screen.queryByText("Groceries")).toBeNull();
  });

  test("the toolbar leads with Ready to Assign", () => {
    render(<MemoryRouter><BudgetPage /></MemoryRouter>);
    const hero = required(toolbar().querySelector("[data-slot=ready-to-assign]"), "Ready to Assign");
    expect(hero.textContent).toContain("₹3,500.00");
    expect(hero.textContent).toContain("Ready to Assign");
  });

  test("the default inspector states the month and its targets in the grid's own words", () => {
    plan = { ...basePlan, targetsNeededCents: 12_000_00, underfundedCents: 3_000_00 };
    render(<MemoryRouter><BudgetPage /></MemoryRouter>);
    const summary = screen.getByRole("complementary", { name: /plan summary$/ });
    expect(summary.textContent).toContain("Available");
    expect(summary.textContent).toContain("Cost of this month₹12,000.00");
    expect(summary.textContent).toContain("Still needed₹3,000.00");
    fireEvent.click(within(summary).getByRole("button", { name: "What these figures mean" }));
    expect(summary.textContent).toContain("Money in bank and cash accounts that has no category yet.");
    expect(summary.textContent).toContain("What the targets ask for beyond this month's assignments.");
  });

  test("with nothing left to assign the banner says so", () => {
    plan = { ...basePlan, readyToAssign: 0 };
    render(<MemoryRouter><BudgetPage /></MemoryRouter>);
    expect(toolbar().textContent).toContain("All money assigned");
  });

  test("negative Ready to Assign says money was over-assigned", () => {
    plan = { ...basePlan, readyToAssign: -500_00 };
    render(<MemoryRouter><BudgetPage /></MemoryRouter>);
    expect(toolbar().textContent).toContain("Assigned more than you have");
    expect(toolbar().querySelector("[data-slot=ready-to-assign]")?.getAttribute("data-state")).toBe("neg");
    expect(screen.getByRole("button", { name: "1 overspent" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Review overspending" })).toBeNull();
  });

  test("an unstarted plan suppresses the zero-value furniture", async () => {
    plan = { month: "2026-08", period: basePlan.period, readyToAssign: 0, readyToAssignParts: { cashCents: 0, availableCents: 0, creditOverspentCents: 0, laterAssignedCents: 0 }, targetsNeededCents: 0, underfundedCents: 0, groups: [], totals: { assignedCents: 0, activityCents: 0, spendingCents: 0, monthLeftCents: 0, availableCents: 0 } };
    const view = render(<MemoryRouter><BudgetPage /></MemoryRouter>);
    const text = view.container.textContent ?? "";

    expect(toolbar().textContent).toContain("No plan yet");
    expect(toolbar().textContent).not.toContain("All money assigned");
    expect(screen.queryByRole("button", { name: "Fund due items" })).toBeNull();
    expect(screen.queryByRole("complementary", { name: /plan summary$/ })).toBeNull();
    expect(text).not.toContain("0 categories");
    expect(screen.queryByRole("group", { name: "Plan filters" })).toBeNull();
    expect(text).not.toContain("0 overspent");

    expect(screen.getByText("No categories yet.")).toBeTruthy();
    expect(screen.getByText("Use a starter plan below to add them.")).toBeTruthy();
    expect(text).not.toContain("Add category groups");
    await expectNoSeriousAxeViolations(view.container);
  });

  // A lone card leaves /categories empty while the plan reports a synthesised payment group.
  test("a plan holding only the synthesised card-payment category is still unstarted", async () => {
    const cards = required(basePlan.groups[0], "Card group");
    plan = { month: "2026-08", period: basePlan.period, readyToAssign: 0, readyToAssignParts: { cashCents: 0, availableCents: 0, creditOverspentCents: 0, laterAssignedCents: 0 }, targetsNeededCents: 0, underfundedCents: 0, groups: [cards], totals: cards.totals };
    const view = render(<MemoryRouter><BudgetPage /></MemoryRouter>);
    const text = view.container.textContent ?? "";

    expect(toolbar().textContent).toContain("No plan yet");
    expect(toolbar().textContent).not.toContain("All money assigned");
    expect(screen.queryByRole("complementary", { name: /plan summary$/ })).toBeNull();
    expect(text).not.toContain("1 category in the plan");
    expect(screen.queryByRole("group", { name: "Plan filters" })).toBeNull();

    expect(screen.getByText("Synthetic Card")).toBeTruthy();
    await expectNoSeriousAxeViolations(view.container);
  });

  test("an unstarted plan with money still names the money and offers no Auto-Assign", () => {
    plan = { month: "2026-08", period: basePlan.period, readyToAssign: 5_000_00, readyToAssignParts: { cashCents: 5_000_00, availableCents: 0, creditOverspentCents: 0, laterAssignedCents: 0 }, targetsNeededCents: 0, underfundedCents: 0, groups: [], totals: { assignedCents: 0, activityCents: 0, spendingCents: 0, monthLeftCents: 0, availableCents: 0 } };
    render(<MemoryRouter><BudgetPage /></MemoryRouter>);
    expect(toolbar().textContent).toContain("Ready to Assign");
    expect(toolbar().textContent).toContain("5,000.00");
    expect(screen.queryByRole("button", { name: /Auto-Assign/ })).toBeNull();
  });

  // Over-assigning is not overspending: unallocated goes negative while every category has money.
  test("over-assigning without an overspent category offers no empty review", () => {
    plan = {
      ...basePlan,
      readyToAssign: -500_00, readyToAssignParts: { cashCents: -500_00, availableCents: 0, creditOverspentCents: 0, laterAssignedCents: 0 }, targetsNeededCents: 0, underfundedCents: 0,
      groups: basePlan.groups.map((group) => ({
        ...group,
        categories: group.categories.map((category) => ({
          ...category,
          activityCents: 0,
          spendingCents: 0,
          monthLeftCents: category.assignedCents,
          availableCents: Math.max(0, category.assignedCents),
          status: category.assignedCents > 0 ? "funded" as const : "empty" as const,
        })),
      })),
    };
    render(<MemoryRouter><BudgetPage /></MemoryRouter>);
    expect(toolbar().textContent).toContain("Assigned more than you have");
    expect(screen.getByRole("button", { name: "0 overspent" }).hasAttribute("disabled")).toBe(true);
  });
});

describe("manual category planning", () => {
  test("a category accepts a person-entered amount without a generated funding step", () => {
    render(<MemoryRouter><BudgetPage /></MemoryRouter>);
    fireEvent.click(screen.getByText("Groceries"));
    const inspector = screen.getByRole("complementary", { name: "Groceries details" });
    expect(within(inspector).queryByRole("button", { name: /^Plan ₹/ })).toBeNull();
    const plannedButtons = screen.getAllByRole("button", { name: /^Edit assigned amount for Groceries:/ });
    const plannedButton = plannedButtons[0];
    if (!plannedButton) throw new Error("Manual planned amount control is missing");
    fireEvent.click(plannedButton);
    const amount = screen.getByRole("textbox", { name: "Assigned to Groceries" });
    expect(amount.getAttribute("inputmode")).toBe("decimal");
    expect(screen.queryByRole("button", { name: /^Plan ₹/ })).toBeNull();
  });

  test("the inspector states carryover, assignment and activity as separate server facts", () => {
    const groups = basePlan.groups;
    const cards = groups[0];
    const needs = groups[1];
    if (!cards || !needs) throw new Error("Plan fixture is incomplete");
    const groceries = needs.categories[0];
    if (!groceries) throw new Error("Groceries fixture is missing");
    const adjusted = { ...groceries, assignedCents: 8_000_00, activityCents: -8_120_00, availableCents: 40_600_00, upcomingCents: 0, status: "funded" as const, spend: { budgetCents: 0, percent: null, state: "none" as const } };
    plan = { ...basePlan, groups: [cards, { ...needs, categories: [adjusted] }] };
    render(<MemoryRouter><BudgetPage /></MemoryRouter>);
    fireEvent.click(screen.getByText("Groceries"));

    const inspector = screen.getByRole("complementary", { name: "Groceries details" });
    expect(inspector.textContent).toContain("Carried over₹40,720.00");
    expect(inspector.textContent).toContain("Assigned this month₹8,000.00");
    expect(inspector.textContent).toContain("Spent this month-₹8,120.00");
    expect(within(inspector).getByRole("button", { name: "Create target" })).toBeTruthy();
  });
});


test("plan summary uses server totals even when displayed category rows disagree", () => {
  const cards = required(basePlan.groups[0], "Card group");
  const needs = required(basePlan.groups[1], "Needs group");
  plan = { ...basePlan,
    totals: { assignedCents: 17_000_00, activityCents: -863_00, spendingCents: 863_00, monthLeftCents: 16_137_00, availableCents: 16_137_00 },
    groups: [
      { ...cards, totals: { assignedCents: 0, activityCents: 0, spendingCents: 0, monthLeftCents: 0, availableCents: 0 } },
      { ...needs, totals: { assignedCents: 17_000_00, activityCents: -863_00, spendingCents: 863_00, monthLeftCents: 16_137_00, availableCents: 16_137_00 } },
    ],
  };
  render(<MemoryRouter><BudgetPage /></MemoryRouter>);
  const summary = screen.getByRole("complementary", { name: /plan summary$/ });
  expect(within(summary).getByText(/863\.00/)).toBeTruthy();
  expect(within(summary).queryByText(/17,120\.00/)).toBeNull();
});

test("the grid shows Assigned, Spent and Available, with the balance as a status chip", () => {
  const cards = required(basePlan.groups[0], "Card group");
  const needs = required(basePlan.groups[1], "Needs group");
  const source = required(needs.categories[0], "Groceries");
  const groceries = { ...source,
    assignedCents: 17_000_00, activityCents: -16_224_00, spendingCents: 16_224_00,
    monthLeftCents: 776_00, availableCents: -41_159_00, upcomingCents: 0, status: "overspent" as const, spend: { budgetCents: 0, percent: null, state: "none" as const } };
  plan = { ...basePlan, groups: [cards, { ...needs, categories: [groceries] }] };
  render(<MemoryRouter><BudgetPage /></MemoryRouter>);
  const headers = screen.getAllByRole("columnheader").map((cell) => cell.textContent);
  expect(headers).toEqual(["Category", "Assigned", "Spent", "Available"]);
  const row = required(screen.getByText("Groceries").closest("tr"), "Groceries row");
  const pill = within(row).getByRole("button", { name: "Move money for Groceries: Overspent, -₹41,159.00 available" });
  expect(pill.querySelector('[data-slot="badge"]')?.getAttribute("data-status")).toBe("overspent");
  expect(within(row).getByText("Overspent ₹41,159.00")).toBeTruthy();
});

// Below 82rem the inline panel lands off-screen, so selection opens a sheet portaled out of the container.
describe("stacked Plan: a selected category answers in a sheet", () => {
  const row = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });

  test("selecting a category opens a modal sheet naming it, and keeps the month summary", async () => {
    viewport.stacked = true;
    const view = render(<MemoryRouter><BudgetPage /></MemoryRouter>);

    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(row("Groceries"));

    const sheet = screen.getByRole("dialog");
    expect(sheet).not.toBeNull();
    const title = required(sheet.querySelector("[data-slot=sheet-title]"), "Sheet title");
    expect(title.textContent).toBe("Groceries");
    const inspector = screen.getByRole("complementary", { name: "Groceries details" });
    expect(sheet.contains(inspector)).toBe(true);
    // The sheet reframes the panel's figures, it does not recompute them.
    expect(inspector.textContent).toContain("Overspent ₹120.00");
    expect(within(inspector).queryByRole("button", { name: /^Plan ₹/ })).toBeNull();
    // The modal sheet makes the page inert, so the summary only has to stay rendered.
    expect(view.container.querySelector("aside[aria-label$='plan summary']")).toBeTruthy();
    await expectNoSeriousAxeViolations(view.baseElement);
  });

  test("closing hands focus back to the row that opened it and changes no money", () => {
    viewport.stacked = true;
    render(<MemoryRouter><BudgetPage /></MemoryRouter>);
    const trigger = row("Groceries");
    fireEvent.click(trigger);

    fireEvent.click(screen.getByRole("button", { name: "Back to plan" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    // Closing clears the selection so the row can open its sheet again.
    fireEvent.click(trigger);
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(mutation.mutate).not.toHaveBeenCalled();
  });

  // One overlay at a time: the sheet's Cover overspending renders the form inside the sheet.
  test("the Available chip opens the move-money form without selecting the row", () => {
    viewport.stacked = true;
    render(<MemoryRouter><BudgetPage /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: /^Move money for Groceries/ }));
    expect(screen.queryByRole("complementary", { name: "Groceries details" })).toBeNull();
    expect(screen.getByLabelText(/^Amount/)).toBeTruthy();
  });

  test("the sheet's Cover overspending opens its form in place, not as a second overlay", () => {
    viewport.stacked = true;
    render(<MemoryRouter><BudgetPage /></MemoryRouter>);
    fireEvent.click(row("Groceries"));
    const sheet = screen.getByRole("dialog");
    fireEvent.click(within(sheet).getByRole("button", { name: "Cover overspending" }));
    expect(sheet.contains(screen.getByLabelText(/^Amount/))).toBe(true);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  test("the card reservation sheet keeps its non-spending wording", () => {
    viewport.stacked = true;
    render(<MemoryRouter><BudgetPage /></MemoryRouter>);
    fireEvent.click(row("Synthetic Card"));

    const inspector = screen.getByRole("complementary", { name: "Synthetic Card details" });
    expect(inspector.textContent).toContain("Card payment · not spending");
    expect(inspector.textContent).toContain("Scheduled this month");
    expect(inspector.textContent).toContain("800.00");
    expect(screen.queryByRole("button", { name: /^Plan ₹/ })).toBeNull();
  });

  test("Escape closes it and returns focus, exactly like the visible control", () => {
    viewport.stacked = true;
    render(<MemoryRouter><BudgetPage /></MemoryRouter>);
    const trigger = row("Groceries");
    fireEvent.click(trigger);

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  test("the sheet is named for its category, so it is not announced as 'dialog'", () => {
    viewport.stacked = true;
    render(<MemoryRouter><BudgetPage /></MemoryRouter>);
    fireEvent.click(row("Groceries"));

    const sheet = screen.getByRole("dialog");
    const labelledBy = required(sheet.getAttribute("aria-labelledby"), "Sheet label id");
    const title = required(document.getElementById(labelledBy), "Sheet title");
    expect(title.textContent).toBe("Groceries");
  });

  // Rotating across the breakpoint with a selection must not leave two Reallocate controls on one envelope.
  test("crossing the breakpoint moves the inspector, never duplicates it", () => {
    viewport.stacked = true;
    const view = render(<MemoryRouter><BudgetPage /></MemoryRouter>);
    fireEvent.click(row("Groceries"));
    expect(screen.getAllByRole("complementary", { name: "Groceries details" })).toHaveLength(1);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);

    viewport.stacked = false;
    view.rerender(<MemoryRouter><BudgetPage /></MemoryRouter>);
    expect(screen.getAllByRole("complementary", { name: "Groceries details" })).toHaveLength(1);
    expect(screen.queryAllByRole("dialog")).toHaveLength(0);

    viewport.stacked = true;
    view.rerender(<MemoryRouter><BudgetPage /></MemoryRouter>);
    expect(screen.getAllByRole("complementary", { name: "Groceries details" })).toHaveLength(1);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  test("with the inspector column present the panel stays inline, with no overlay", () => {
    render(<MemoryRouter><BudgetPage /></MemoryRouter>);
    fireEvent.click(row("Groceries"));

    expect(screen.getByRole("complementary", { name: "Groceries details" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "Back to plan" })).toBeNull();
  });
});

test("card overspending reads as a card warning, cash overspending as a deficit", () => {
  const cards = required(basePlan.groups[0], "Card group");
  const needs = required(basePlan.groups[1], "Needs group");
  const groceries = required(needs.categories[0], "Groceries");
  const rent = required(needs.categories[1], "Rent");
  plan = { ...basePlan, groups: [cards, { ...needs, categories: [
    { ...groceries, availableCents: -850_00, status: "overspent_card", spend: { budgetCents: 0, percent: null, state: "none" }, creditOverspentCents: 850_00, cashOverspentCents: 0 },
    { ...rent, availableCents: -300_00, status: "overspent", spend: { budgetCents: 0, percent: null, state: "none" }, creditOverspentCents: 0, cashOverspentCents: 300_00 },
  ] }] };
  render(<MemoryRouter><BudgetPage /></MemoryRouter>);
  const groceriesRow = required(screen.getByText("Groceries").closest("tr"), "Groceries row");
  expect(within(groceriesRow).getByText("Overspent on card ₹850.00")).toBeTruthy();
  expect(groceriesRow.querySelector("[data-overspent]")?.getAttribute("data-overspent")).toBe("credit");
  const rentRow = required(screen.getByText("Rent").closest("tr"), "Rent row");
  expect(within(rentRow).getByText("Overspent ₹300.00")).toBeTruthy();
  expect(rentRow.querySelector("[data-overspent]")?.getAttribute("data-overspent")).toBe("cash");
  expect(screen.getByRole("button", { name: "2 overspent" })).toBeTruthy();
});
