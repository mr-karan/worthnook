/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { BudgetPlan } from "@/api/budget";
import { toast } from "@/components/ui/toast";
import { SessionProvider } from "@/hooks/useSession";
import { resetActiveCurrencyMetadata, setActiveCurrencyMetadata } from "@/lib/money";
import type { User } from "@/lib/types";
import { UndoProvider } from "@/undo/UndoProvider";
import { BudgetPage } from "./BudgetPage";

const boundary = vi.hoisted(() => ({
  get: vi.fn<(path: string) => Promise<unknown>>(),
  post: vi.fn<(path: string, body: unknown) => Promise<unknown>>(),
  session: vi.fn<() => Promise<User | null>>(),
}));
vi.mock("@/lib/api", async (original) => {
  const api = await original<typeof import("@/lib/api")>();
  return { ...api, api: { ...api.api, get: boundary.get, post: boundary.post }, authApi: { ...api.authApi, session: boundary.session } };
});

const plan: BudgetPlan = {
  month: "2026-08",
  period: { startDate: "2026-08-01", endDate: "2026-08-31", elapsedDays: 15, totalDays: 31 },
  readyToAssign: 250_00, readyToAssignParts: { cashCents: 250_00, availableCents: 0, creditOverspentCents: 0 }, targetsNeededCents: 0, underfundedCents: 0,
  totals: { assignedCents: 100_00, activityCents: -800_00, spendingCents: 800_00, monthLeftCents: -700_00, availableCents: 900_00 },
  groups: [{
    groupId: "needs", groupName: "Needs",
    totals: { assignedCents: 100_00, activityCents: 0, spendingCents: 50_00, monthLeftCents: 50_00, availableCents: 60_00 },
    categories: [{ categoryId: "rent", categoryName: "Rent", assignedCents: 100_00, activityCents: -50_00,
      spendingCents: 50_00, monthLeftCents: 50_00, availableCents: 60_00, upcomingCents: 0, isCreditCardPayment: false, cashOverspentCents: 0, creditOverspentCents: 0, target: null, targetProgress: null, status: "empty" }],
  }],
};

let returnedPlan = plan;

beforeEach(() => {
  returnedPlan = plan;
  boundary.session.mockResolvedValue({ id: "dev", name: "Dev", username: "dev" });
  boundary.get.mockImplementation((path) => {
    const url = new URL(path, "https://worthnook.invalid");
    if (url.pathname === "/api/v1/budget/plan") return Promise.resolve(returnedPlan);
    if (url.pathname === "/api/v1/overview") return Promise.resolve({ period: { today: "2026-08-15" } });
    if (url.pathname === "/api/v1/recurrences") return Promise.resolve({ recurrences: [] });
    if (url.pathname === "/api/v1/budget/auto-assign") return Promise.resolve({ strategies: [] });
    throw new Error(`Unexpected GET ${path}`);
  });
  vi.stubGlobal("matchMedia", (query: string): MediaQueryList => ({
    matches: false, media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined,
    addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => true,
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); resetActiveCurrencyMetadata(); });

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><SessionProvider><UndoProvider>
    <MemoryRouter initialEntries={["/budget?month=2026-08"]}><BudgetPage /></MemoryRouter>
  </UndoProvider></SessionProvider></QueryClientProvider>);
}

test("the toolbar leads with Ready to Assign and the summary reads server totals", async () => {
  mount();
  const toolbar = await screen.findByRole("region", { name: "Plan controls" });
  const hero = toolbar.querySelector("[data-slot=ready-to-assign]");
  expect(hero?.textContent).toContain("₹250.00");
  expect(hero?.textContent).toContain("Ready to Assign");
  expect(hero?.getAttribute("data-state")).toBe("pos");
  expect(within(toolbar).getByRole("button", { name: /Auto-Assign/ })).toBeTruthy();
  const summary = screen.getByRole("complementary", { name: /plan summary$/ });
  expect(within(summary).getByText("-₹800.00")).toBeTruthy();
  expect(within(summary).getByText("₹900.00")).toBeTruthy();
  expect(within(summary).queryByText("₹250.00")).toBeNull();
  expect(screen.getByRole("link", { name: "Planning help" }).getAttribute("href")).toBe("https://worthnook.app/docs/plan/");
});

test("Ready to Assign shows its arithmetic from the server's parts", async () => {
  returnedPlan = { ...plan, readyToAssign: 150_00, readyToAssignParts: { cashCents: 1_000_00, availableCents: 600_00, creditOverspentCents: 250_00 } };
  mount();
  const equation = await screen.findByLabelText("How Ready to Assign adds up");
  expect(equation.textContent?.replace(/\s+/g, " ")).toBe(
    "Bank and cash ₹1,000.00 − Available ₹600.00 − Card overspending ₹250.00 = Ready to Assign ₹150.00",
  );
});

test("a month with no card overspending leaves that term out", async () => {
  mount();
  const equation = await screen.findByLabelText("How Ready to Assign adds up");
  expect(equation.textContent).not.toContain("Card overspending");
});

test("selecting a row opens its inspector and closing restores the month context", async () => {
  mount();
  const row = await screen.findByRole("button", { name: "Rent" });
  fireEvent.click(row);
  const inspector = screen.getByRole("complementary", { name: "Rent details" });
  expect(inspector.getAttribute("data-slot")).toBe("plan-inspector");
  expect(row.getAttribute("aria-pressed")).toBe("true");
  expect(row.closest("tr")?.getAttribute("aria-current")).toBe("true");
  expect(screen.queryByRole("complementary", { name: /plan summary$/ })).toBeNull();
  fireEvent.click(within(inspector).getByRole("button", { name: "Show month summary" }));
  expect(row.getAttribute("aria-pressed")).toBe("false");
  expect(row.closest("tr")?.hasAttribute("aria-current")).toBe(false);
  expect(document.activeElement).toBe(row);
  expect(screen.getByRole("complementary", { name: /plan summary$/ })).toBeTruthy();
});

test("card payment rows show the server's activity and open their inspector", async () => {
  returnedPlan = { ...plan, groups: [{
    groupId: "cards", groupName: "Credit card payments",
    totals: { assignedCents: 0, activityCents: 200_00, spendingCents: 0, monthLeftCents: 0, availableCents: 200_00 },
    categories: [{ categoryId: "card", categoryName: "Household card", assignedCents: 0,
      activityCents: 200_00, spendingCents: 0, monthLeftCents: 0, availableCents: 200_00,
      upcomingCents: 0, isCreditCardPayment: true, cashOverspentCents: 0, creditOverspentCents: 0, target: null, targetProgress: null, status: "funded" }],
  }, ...plan.groups] };
  mount();
  const trigger = await screen.findByRole("button", { name: "Household card" });
  const row = trigger.closest("tr");
  if (!row) throw new Error("Category row is missing");
  const cells = within(row).getAllByRole("cell");
  expect(cells).toHaveLength(4);
  expect(cells[2]?.textContent).toBe("₹200.00");
  expect(within(row).getByRole("button", { name: "Move money for Household card: Target met, ₹200.00 available" })).toBeTruthy();
  expect(screen.getByRole("button", { name: /Credit card payments Not spending/ })).toBeTruthy();
  fireEvent.click(cells[2] ?? row);
  const inspector = screen.getByRole("complementary", { name: "Household card details" });
  expect(inspector.textContent).toContain("Card payment · not spending");
  expect(within(inspector).queryByRole("button", { name: "Create target" })).toBeNull();
});

test("group controls collapse only their children; category triggers have no chevrons", async () => {
  mount();
  const trigger = await screen.findByRole("button", { name: "Rent" });
  expect(trigger.querySelector("svg:not([data-slot=category-mark])")).toBeNull();
  expect(trigger.querySelector("[data-slot=category-mark]")).toBeTruthy();
  const group = screen.getByRole("button", { name: "Needs 1 category" });
  expect(group.querySelector("svg")).toBeTruthy();
  fireEvent.click(group);
  expect(group.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("button", { name: "Rent" })).toBeNull();
  fireEvent.click(group);
  expect(screen.getByRole("button", { name: "Rent" })).toBeTruthy();
});

async function openAssignedEditor() {
  // The users response sets the plan scale; without it every amount parse refuses.
  setActiveCurrencyMetadata("INR", 2);
  mount();
  const [cell] = await screen.findAllByRole("button", { name: "Edit assigned amount for Rent" });
  if (!cell) throw new Error("Assigned cell is missing");
  fireEvent.click(cell);
  const input = screen.getByRole("textbox", { name: "Assigned to Rent" });
  if (!(input instanceof HTMLInputElement)) throw new Error("Assigned editor is not an input");
  return input;
}

function deferredPost() {
  let settle: { resolve: (value: unknown) => void; reject: (error: unknown) => void } | undefined;
  boundary.post.mockImplementation(() => new Promise((resolve, reject) => { settle = { resolve, reject }; }));
  return () => {
    if (!settle) throw new Error("No assign request was sent");
    return settle;
  };
}

// The cursor sat after "100.00", so typing 5000 gave "100.005000".
test("opening the Assigned editor selects the current amount so typing replaces it", async () => {
  const input = await openAssignedEditor();
  expect(input.value).toBe("100.00");
  expect(document.activeElement).toBe(input);
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);
});

// The cell snapped back to the old amount for the whole round trip.
test("an Assigned edit shows the typed amount while it saves", async () => {
  const pending = deferredPost();
  const input = await openAssignedEditor();
  fireEvent.change(input, { target: { value: "5000" } });
  fireEvent.keyDown(input, { key: "Enter" });

  const [saving] = await screen.findAllByRole("button", { name: "Saving ₹5,000.00 for Rent" });
  expect(saving?.getAttribute("aria-busy")).toBe("true");
  expect(saving?.textContent).toBe("₹5,000.00");
  expect(boundary.post).toHaveBeenCalledWith("/api/v1/budget/assign", { categoryId: "rent", month: "2026-08", assignedCents: 5_000_00 });

  const saved = { ...plan, groups: plan.groups.map((group) => ({ ...group, categories: group.categories.map((category) => ({ ...category, assignedCents: 5_000_00 })) })) };
  await act(async () => { pending().resolve(saved); });
  const [cell] = screen.getAllByRole("button", { name: "Edit assigned amount for Rent" });
  expect(cell?.textContent).toBe("₹5,000.00");
});

test("a refused Assigned edit goes back to the stored amount", async () => {
  const pending = deferredPost();
  const input = await openAssignedEditor();
  fireEvent.change(input, { target: { value: "5000" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(await screen.findAllByRole("button", { name: "Saving ₹5,000.00 for Rent" })).toHaveLength(1);

  await act(async () => { pending().reject(new Error("Plan refused.")); });
  const [cell] = screen.getAllByRole("button", { name: "Edit assigned amount for Rent" });
  expect(cell?.textContent).toBe("₹100.00");
});

// "12.345" said only "Enter a valid amount.", not why.
test("an Assigned amount with too many decimals names the reason and saves nothing", async () => {
  const shown = vi.spyOn(toast, "add");
  const input = await openAssignedEditor();
  fireEvent.change(input, { target: { value: "12.345" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(shown).toHaveBeenCalledWith({ title: "Use 2 decimal places or fewer.", type: "error" });
  expect(boundary.post).not.toHaveBeenCalled();
  shown.mockRestore();
});
