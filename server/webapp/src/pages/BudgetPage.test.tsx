/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { authStatus, bootstrap, mockServer, plan, renderPage, stubMatchMedia } from "@/test/harness";
import { BudgetPage } from "./BudgetPage";

beforeEach(() => stubMatchMedia());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function serve(extra: Record<string, unknown> = {}) {
  return mockServer({
    "GET /api/v1/auth/status": authStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/budget/plan": plan,
    "GET /api/v1/budget/auto-assign": { strategies: [] },
    ...extra,
  });
}

test("the plan shows Ready to Assign, its groups and the overspent filter", async () => {
  serve();
  renderPage("/budget", <BudgetPage />);

  await screen.findByText("Bills", { selector: "[data-slot=plan-group-name]" });
  const hero = document.querySelector("[data-slot=ready-to-assign]");
  expect(hero?.textContent).toContain("Ready to Assign");
  expect(hero?.textContent).toContain("₹12,500");
  expect(screen.getByText("Bills", { selector: "[data-slot=plan-group-name]" })).toBeTruthy();
  expect(screen.getAllByRole("row").filter((row) => row.getAttribute("data-slot") === "plan-category")).toHaveLength(2);

  fireEvent.click(screen.getByRole("button", { name: "1 overspent" }));
  await waitFor(() => expect(screen.getAllByRole("row").filter((row) => row.getAttribute("data-slot") === "plan-category")).toHaveLength(1));
  expect(screen.getByText("Dining out", { selector: "[data-slot=plan-category-name]" })).toBeTruthy();
});

test("editing Assigned posts the new amount and paints the plan the server returns", async () => {
  let current = plan;
  const calls = serve({
    "GET /api/v1/bootstrap": () => ({ ...bootstrap, budget: current }),
    "POST /api/v1/budget/assign": () => (current = { ...plan, readyToAssign: 11_500_00 }),
  });
  renderPage("/budget", <BudgetPage />);

  // The narrow layout repeats the control inside the row; either opens the same editor.
  fireEvent.click((await screen.findAllByRole("button", { name: "Edit assigned amount for Dining out: ₹5,000.00" }))[0]!);
  const input = screen.getByRole("textbox", { name: "Assigned to Dining out" });
  fireEvent.change(input, { target: { value: "6000" } });
  fireEvent.keyDown(input, { key: "Enter" });

  await waitFor(() => expect(calls.find((call) => call.path === "/api/v1/budget/assign")?.body).toEqual({
    categoryId: "c-food", month: "2026-12", assignedCents: 6_000_00,
  }));
  await waitFor(() => expect(document.querySelector("[data-slot=ready-to-assign]")?.textContent).toContain("₹11,500"));
  expect(calls.filter((c) => c.path.startsWith("/api/v1/budget/plan"))).toHaveLength(0);
});

test("a group takes a new category from its row", async () => {
  const calls = serve({ "POST /api/v1/categories": { category: { id: "c-new" } } });
  renderPage("/budget", <BudgetPage />);

  fireEvent.click(await screen.findByRole("button", { name: "Add a category to Bills" }));
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Internet" } });
  fireEvent.submit(dialog.querySelector("form")!);

  await waitFor(() => expect(calls.find((call) => call.path === "/api/v1/categories")?.body).toEqual({ name: "Internet", groupId: "g-bills" }));
});

test("search finds an envelope by name or group, and combines with its funding status", async () => {
  const calls = serve();
  renderPage("/budget", <BudgetPage />);
  const search = await screen.findByRole("searchbox", { name: "Find a category or group" });
  const visible = () => Array.from(document.querySelectorAll("[data-slot=plan-category-name]"), (el) => el.textContent);
  fireEvent.change(search, { target: { value: "  BiLLs  " } });
  expect(visible()).toHaveLength(2);
  fireEvent.change(search, { target: { value: "Dining" } });
  expect(visible()).toEqual(["Dining out"]);
  fireEvent.click(screen.getByRole("button", { name: "1 overspent" }));
  fireEvent.change(search, { target: { value: "Rent" } });
  expect(visible()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(visible()).toHaveLength(2);
  expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
});

test("a first category can be created when the server has no plan rows for its empty group", async () => {
  const blank = { ...plan, groups: [] };
  const calls = serve({
    "GET /api/v1/bootstrap": { ...bootstrap, budget: blank, categories: [], categoryGroups: [
      { id: "salary", name: "Income", isIncome: true, sortOrder: 0 }, ...bootstrap.categoryGroups,
    ] },
    "GET /api/v1/budget/plan": blank,
    "POST /api/v1/categories": { category: { id: "first" } },
  });
  renderPage("/budget", <BudgetPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Add" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Add category" }));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).queryByRole("option", { name: "Income" })).toBeNull();
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Rent" } });
  fireEvent.submit(dialog.querySelector("form")!);
  await waitFor(() => expect(calls.find((c) => c.method === "POST")?.body).toEqual({ name: "Rent", groupId: "g-bills" }));
});

test("switching categories closes a pending target draft before it can apply to the wrong envelope", async () => {
  serve();
  renderPage("/budget", <BudgetPage />);
  const category = (name: string) => screen.findByText(name, { selector: "[data-slot=plan-category-name]" });
  fireEvent.click(await category("Rent"));
  fireEvent.click(await screen.findByRole("button", { name: "Create target" }));
  expect(screen.getByRole("region", { name: "Edit target" })).toBeTruthy();
  fireEvent.click(await category("Dining out"));
  expect(await screen.findByRole("complementary", { name: "Dining out details" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Edit target" })).toBeNull();
});

test("the selected month can change without retaining a stale assignment editor", async () => {
  const next = { ...plan, month: "2027-01", readyToAssign: 1_100_00 };
  const calls = serve({ "GET /api/v1/budget/plan": next });
  renderPage("/budget", <BudgetPage />);
  fireEvent.click((await screen.findAllByRole("button", { name: /Edit assigned amount for Dining out/ }))[0]!);
  fireEvent.click(screen.getByRole("button", { name: "Next month" }));
  await waitFor(() => expect(document.querySelector("[data-slot=ready-to-assign]")?.textContent).toContain("₹1,100"));
  expect(calls.filter((c) => c.path.startsWith("/api/v1/budget/plan")).map((c) => c.path)).toEqual(["/api/v1/budget/plan?month=2027-01"]);
  expect(screen.queryByRole("textbox", { name: "Assigned to Dining out" })).toBeNull();
});
