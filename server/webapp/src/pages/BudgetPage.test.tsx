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
    "GET /api/v1/budget/plan": () => current,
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
