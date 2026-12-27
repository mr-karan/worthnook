/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { PlanPreview, PreviewInput } from "@/api/planning";
import { SessionSync } from "@/hooks/useSession";
import { UNAUTHORIZED_EVENT } from "@/lib/api";
import { type Call, authStatus, bootstrap, deferred, mockServer, plan, renderPage, stubMatchMedia } from "@/test/harness";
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
  const details = await screen.findByRole("complementary", { name: "Dining out details" });
  expect(within(details).getByText("Carried over").nextSibling?.textContent).toBe("₹0");
  expect(screen.queryByRole("region", { name: "Edit target" })).toBeNull();
});

test("a target that starts later says so, and editing it keeps its start", async () => {
  const target = { kind: "monthly", behavior: "refill", amountCents: 50000, dueDay: null, startMonth: "2027-01" };
  const later = { ...plan, groups: plan.groups.map(g => ({ ...g, categories: g.categories.map(c => c.categoryName === "Rent" ? { ...c, target, targetProgress: null } : c) })) };
  const calls = serve({ "GET /api/v1/bootstrap": { ...bootstrap, budget: later }, "PUT /api/v1/budget/targets/c-rent": later });
  renderPage("/budget", <BudgetPage />);
  fireEvent.click(await screen.findByText("Rent", { selector: "[data-slot=plan-category-name]" }));
  const card = await screen.findByRole("region", { name: "Target" });
  expect(card.textContent).toContain("Starts in January 2027.");
  const save = async () => {
    fireEvent.click(within(await screen.findByRole("region", { name: "Target" })).getByRole("button", { name: "Edit" }));
    return screen.getByRole("combobox", { name: "Starts" });
  };
  await save();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  const sent = () => calls.filter(c => c.method === "PUT").map(c => (c.body as { target: unknown }).target);
  await waitFor(() => expect(sent()).toEqual([target]));
  fireEvent.change(await save(), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent()).toHaveLength(2));
  expect(sent()[1]).not.toHaveProperty("startMonth");
});

test("a temporary target names what follows it, and Save and Remove touch only its months", async () => {
  const usual = { kind: "monthly", behavior: "set_aside", amountCents: 20_000_00, dueDay: null };
  const target = { ...usual, amountCents: 48_000_00, startMonth: "2026-11", endMonth: "2027-02" };
  const budget = { ...plan, groups: plan.groups.map(g => ({ ...g, categories: g.categories.map(c => c.categoryName === "Rent" ? { ...c, target, laterTargets: [{ ...usual, startMonth: "2027-03" }] } : c) })) };
  const calls = serve({ "GET /api/v1/bootstrap": { ...bootstrap, budget }, "PUT /api/v1/budget/targets/c-rent": budget, "DELETE /api/v1/budget/targets/c-rent": budget });
  renderPage("/budget", <BudgetPage />);
  fireEvent.click(await screen.findByText("Rent", { selector: "[data-slot=plan-category-name]" }));
  const edit = async () => fireEvent.click(within(await screen.findByRole("region", { name: "Target" })).getByRole("button", { name: "Edit" }));
  const { textContent } = await screen.findByRole("region", { name: "Target" });
  expect(textContent).toContain("From March 2027: Set aside ₹20,000 each month");
  expect(textContent).not.toContain("Ends after");
  await edit();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.find(c => c.method === "PUT")?.body).toMatchObject({ target }));
  await edit();
  fireEvent.change(screen.getByRole("combobox", { name: "Starts" }), { target: { value: "2027-05" } });
  expect((screen.getByRole("combobox", { name: "Last month" }) as HTMLSelectElement).value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(calls.find(c => c.method === "DELETE")?.path).toMatch(/c-rent\?month=[-\d]+&startMonth=2026-11&endMonth=2027-02$/));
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

const suggested: PlanPreview = {
  month: plan.month, revision: "v1", scenario: { kind: "cover", categoryId: "c-food", amountCents: 500_00 },
  readyBeforeCents: 12_500_00, readyAfterCents: 12_000_00, shortCents: 0, canApply: true, warnings: [], reviewPath: "",
  changes: [{ categoryId: "c-food", categoryName: "Dining out", beforeCents: -500_00, afterCents: 0,
    previousAssignedCents: 5000_00, assignedCents: 5500_00, reason: "overspent", goalDelayDays: null, monthlyPaceCents: null }],
};

test("covering dining out previews the unassigned money first and never defaults to rent", async () => {
  const calls = serve({ "POST /api/v1/budget/preview": suggested });
  renderPage("/budget", <BudgetPage />);
  fireEvent.click(await screen.findByRole("button", { name: /Move money for Dining out/ }));
  const dialog = await screen.findByRole("dialog", { name: "Cover overspending" });
  expect(await within(dialog).findByText("₹12,000")).toBeTruthy();
  expect(calls.filter(c => c.method === "POST").map(c => c.body)).toEqual([{
    month: plan.month, scenario: { kind: "cover", categoryId: "c-food", amountCents: 500_00 },
  }]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(calls.some(c => c.path.includes("apply"))).toBe(false);
});

test("payday edits re-preview the total, then apply and undo with the server's exact revisions", async () => {
  const undo = { month: plan.month, revision: "undo-2", scenario: { kind: "assign", assignments: [
    { categoryId: "c-food", assignedCents: 5000_00 },
  ] } };
  const calls = serve({
    "POST /api/v1/budget/preview": ({ body }: Call) => {
      const { scenario } = body as PreviewInput;
      return scenario.kind === "payday" ? { ...suggested, scenario } : {
        ...suggested, scenario, readyAfterCents: 11_500_00, revision: "v2",
        changes: [{ ...suggested.changes[0], assignedCents: 6000_00, afterCents: 500_00 }],
      };
    },
    "POST /api/v1/budget/apply": { ...plan, undo },
  });
  renderPage("/budget", <BudgetPage />, "/budget?preview=payday");
  fireEvent.click(await screen.findByRole("button", { name: "Adjust amounts" }));
  const input = screen.getByRole("textbox", { name: "Dining out" });
  expect((input as HTMLInputElement).value).toBe("5500.00");
  fireEvent.change(input, { target: { value: "6000" } });
  expect(screen.getByRole("button", { name: "Apply plan" }).hasAttribute("disabled")).toBe(true);
  await screen.findByText("₹11,500");
  fireEvent.click(screen.getByRole("button", { name: "Apply plan" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Plan payday" })).toBeNull());
  fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
  await waitFor(() => expect(calls.filter(c => c.path.endsWith("/apply")).map(c => c.body)).toEqual([
    { month: plan.month, revision: "v2", scenario: { kind: "assign", assignments: [
      { categoryId: "c-food", assignedCents: 6000_00 },
    ] } }, undo,
  ]));
});

test("what-if compares repeated purchases and goal effects without posting a transaction", async () => {
  const calls = serve({
    "POST /api/v1/budget/preview": ({ body }: Call) => {
      const { scenario } = body as PreviewInput;
      if (scenario.kind !== "purchase") throw new Error("Unexpected scenario");
      return {
        ...suggested, scenario, purchaseTotalCents: scenario.amountCents * (scenario.months ?? 1),
        changes: [{ ...suggested.changes[0], goalDelayDays: scenario.months === 3 ? 6 : -1, monthlyPaceCents: 3000_00 }],
      };
    },
  });
  renderPage("/budget", <BudgetPage />);
  fireEvent.click(await screen.findByRole("button", { name: "What if?" }));
  fireEvent.change(screen.getByRole("textbox", { name: /Amount/ }), { target: { value: "240" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Category" }), { target: { value: "c-food" } });
  await screen.findByText("About 1 day earlier at ₹3,000 a month.");
  fireEvent.click(screen.getByRole("button", { name: "Pin this price to compare" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Set aside for" }), { target: { value: "3" } });
  await screen.findByText("About 6 days later at ₹3,000 a month.");
  expect(screen.getByText("Pinned · ₹240")).toBeTruthy();
  expect(screen.getByText("₹720")).toBeTruthy();
  expect(screen.getByText("₹480 more up front")).toBeTruthy();
  fireEvent.change(screen.getByRole("slider", { name: "Try another price" }), { target: { value: "5000" } });
  await screen.findByText("₹90 less up front");
  expect(screen.getByText("₹150")).toBeTruthy();
  expect(calls.filter(c => c.method === "POST").every(c => c.path.endsWith("/preview"))).toBe(true);
});

test("a what-if can only fund the category after an explicit review", async () => {
  const scenario = { kind: "purchase", categoryId: "c-food", amountCents: 500_00, fromCategoryId: null } as const;
  const review = { ...suggested, scenario, purchaseTotalCents: scenario.amountCents, readyAfterCents: 11_500_00,
    changes: [{ ...suggested.changes[0], assignedCents: 6000_00, reason: "move" }] };
  const calls = serve({
    "POST /api/v1/budget/preview": review,
    "POST /api/v1/budget/apply": { ...plan, undo: { month: plan.month, scenario, revision: "undo" } },
  });
  renderPage("/budget", <BudgetPage />, "/budget?preview=purchase");
  const dialog = await screen.findByRole("dialog", { name: "What if I spend…" });
  fireEvent.change(within(dialog).getByRole("combobox", { name: "Category" }), { target: { value: "c-food" } });
  fireEvent.change(within(dialog).getByRole("combobox", { name: "Cover any gap from" }), { target: { value: "ready" } });
  fireEvent.change(within(dialog).getByRole("textbox", { name: /Amount/ }), { target: { value: "500" } });
  await within(dialog).findByText(/No expense will be recorded/);
  expect(within(dialog).getByText("₹1,000")).toBeTruthy();
  expect(calls.filter(c => c.method === "POST").map(c => c.body)).toEqual([{ month: plan.month, scenario }]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Apply funding only" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "What if I spend…" })).toBeNull());
  expect(calls.filter(c => c.method === "POST").map(c => c.path)).toEqual(["/api/v1/budget/preview", "/api/v1/budget/apply"]);
});

test("an agent link only previews, rejects a stale apply and lets the owner discard it", async () => {
  const request = { month: plan.month, scenario: suggested.scenario };
  const calls = serve({
    "POST /api/v1/budget/preview": suggested,
    "POST /api/v1/budget/apply": new Response(JSON.stringify({ code: "stale_plan", error: "Review updated amounts." }), { status: 409 }),
  });
  const hash = encodeURIComponent(JSON.stringify({ ...request, revision: "forged", readyAfterCents: 7777 }));
  renderPage("/budget", <BudgetPage />, "/budget?month=" + plan.month + "#review=" + hash);
  const review = await screen.findByRole("dialog", { name: "Review proposed changes" });
  await within(review).findByText("₹12,000");
  expect(calls.filter(c => c.method === "POST").map(c => c.body)).toEqual([request]);
  fireEvent.click(within(review).getByRole("button", { name: "Apply plan" }));
  await within(review).findByText("Review updated amounts.");
  expect(calls.find(c => c.path.endsWith("/apply"))?.body).toEqual({ ...request, revision: "v1" });
  expect(within(review).queryByRole("button", { name: "Apply plan" })).toBeNull();
  fireEvent.click(within(review).getByRole("button", { name: "Discard" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Review proposed changes" })).toBeNull());
  expect(calls.filter(c => c.path.endsWith("/apply"))).toHaveLength(1);
});

test("broken review links never send a preview or apply request", async () => {
  const calls = serve();
  renderPage("/budget", <BudgetPage />, "/budget#review=not%a%valid%link");
  expect(await screen.findByText(/proposal is invalid/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Apply plan" })).toBeNull();
  expect(calls.some(c => c.method === "POST")).toBe(false);
});

test("a comparison uses current server figures and only applies the chosen option", async () => {
  const cheaper = { kind: "purchase", categoryId: "c-food", amountCents: 500_00 } as const;
  const request = { month: plan.month, options: [
    { name: "Large order", scenario: { ...cheaper, amountCents: 90_000_00 } }, { name: "Dinner", scenario: cheaper },
    { name: "Picnic", scenario: { ...cheaper, categoryId: "c-rent" } },
  ] };
  const dinner = { ...suggested, scenario: cheaper, purchaseTotalCents: 500_00, revision: "dinner",
    readyAfterCents: 11_500_00, changes: [{ ...suggested.changes[0], assignedCents: 6000_00, reason: "move" },
      { ...suggested.changes[0], categoryId: "c-vacation", categoryName: "Vacation", goalDelayDays: 15, monthlyPaceCents: 1000_00 }] };
  const calls = serve({
    "POST /api/v1/budget/compare": { month: plan.month, options: [
      { name: "Large order", preview: { ...suggested, scenario: request.options[0].scenario, canApply: false, shortCents: 400_00 } },
      { name: "Dinner", preview: dinner },
      { name: "Picnic", preview: { ...suggested, scenario: request.options[2].scenario, canApply: false } },
    ] },
    "POST /api/v1/budget/apply": { ...plan, undo: { month: plan.month, scenario: cheaper, revision: "undo" } },
  });
  const hash = encodeURIComponent(JSON.stringify({ ...request, revision: "forged" }));
  renderPage("/budget", <BudgetPage />, "/budget?month=" + plan.month + "#compare=" + hash);
  const dialog = await screen.findByRole("dialog", { name: "Compare plans" });
  const first = await within(dialog).findByRole("radio", { name: "Large order" });
  expect(within(dialog).getByText("₹400 short")).toBeTruthy();
  expect(within(dialog).getByText("Vacation ~15 days later")).toBeTruthy();
  expect(within(dialog).getByText("Already covered")).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Apply plan" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(first);
  expect(within(dialog).getByText("₹12,000")).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Apply funding only" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(within(dialog).getByRole("radio", { name: "Dinner" }));
  expect(within(dialog).getByText("₹11,500")).toBeTruthy();
  expect(calls.filter(c => c.method === "POST").map(c => c.body)).toEqual([request]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Apply funding only" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Compare plans" })).toBeNull());
  const posts = calls.filter(c => c.method === "POST");
  expect(posts.map(c => c.path)).toEqual(["/api/v1/budget/compare", "/api/v1/budget/apply"]);
  expect(posts[1].body).toEqual({ month: plan.month, scenario: cheaper, revision: "dinner" });
});

test("one assignment editor per category supports Enter, Shift+Enter and Escape without losing rejected drafts", async () => {
  let attempts = 0;
  const calls = serve({
    "POST /api/v1/budget/assign": () => ++attempts === 1
      ? Response.json({ error: "Assignment refused" }, { status: 422 }) : plan,
  });
  renderPage("/budget", <BudgetPage />);
  fireEvent.click(await screen.findByRole("button", { name: /Edit assigned amount for Rent/ }));
  const rent = screen.getByLabelText("Assigned to Rent");
  fireEvent.change(rent, { target: { value: "23500" } });
  fireEvent.keyDown(rent, { key: "Enter" });
  await screen.findByText("Assignment refused");
  expect(screen.getByDisplayValue("23500")).toBe(document.activeElement);
  fireEvent.keyDown(rent, { key: "Enter" });
  const food = await screen.findByLabelText("Assigned to Dining out");
  expect(document.activeElement).toBe(food);
  fireEvent.keyDown(food, { key: "Enter", shiftKey: true });
  const again = await screen.findByLabelText("Assigned to Rent");
  expect(document.activeElement).toBe(again);
  fireEvent.change(again, { target: { value: "42" } });
  fireEvent.keyDown(again, { key: "Escape" });
  expect(document.activeElement).toBe(screen.getByText("Rent", { selector: "[data-slot=plan-category-name]" }).closest("button"));
  expect(screen.queryByLabelText("Assigned to Rent")).toBeNull();
  expect(calls.filter(c => c.method === "POST").map(c => c.body)).toEqual(Array(2).fill({
    categoryId: "c-rent", month: plan.month, assignedCents: 2350000,
  }));
});

test("target funding quotes the preview and confirms the actual assignment delta", async () => {
  const current = structuredClone(bootstrap);
  current.budget.readyToAssign = 25000;
  const category = current.budget.groups[0].categories[1];
  category.target = { kind: "monthly", behavior: "set_aside", amountCents: 600000, dueDay: null };
  category.targetProgress = { neededCents: 600000, toGoCents: 100000, expired: false, dueDate: null };
  const calls = serve({
    "GET /api/v1/bootstrap": current,
    "GET /api/v1/budget/auto-assign": { strategies: [{ strategy: "underfunded", deltaCents: 25000 }] },
    "POST /api/v1/budget/auto-assign": { ...plan, changes: [
      { categoryId: "c-food", previousAssignedCents: 500000, assignedCents: 520000 },
    ], undo: { month: plan.month, revision: "after-auto", scenario: { kind: "assign", assignments: [{ categoryId: "c-food", assignedCents: 500000 }] } } },
  });
  renderPage("/budget", <BudgetPage />);
  fireEvent.click(await screen.findByText("Dining out", { selector: "[data-slot=plan-category-name]" }));
  fireEvent.click(await screen.findByRole("button", { name: "Assign ₹250.00 toward target" }));
  await screen.findByText("Assigned ₹200 to Dining out");
  expect(calls.some(c => c.path.endsWith("auto-assign?month=2026-12&categoryId=c-food"))).toBe(true);
  expect(calls.find(c => c.method === "POST")?.body).toEqual({ month: plan.month, strategy: "underfunded", categoryIds: ["c-food"] });
});

test("zero-net Auto-Assign changes use one revision-bound undo and a failed undo remains retryable", async () => {
  const changes = [
    { categoryId: "c-food", previousAssignedCents: 500000, assignedCents: 510000 },
    { categoryId: "c-rent", previousAssignedCents: 2500000, assignedCents: 2490000 },
  ];
  const undo = { month: plan.month, revision: "after-auto", scenario: { kind: "assign", assignments:
    changes.map(change => ({ categoryId: change.categoryId, assignedCents: change.previousAssignedCents })) } };
  let attempts = 0;
  const calls = serve({
    "GET /api/v1/budget/auto-assign": { strategies: [{ strategy: "assigned_last_month", deltaCents: 0, changedCount: 2 }] },
    "POST /api/v1/budget/auto-assign": { ...plan, changes, undo },
    "POST /api/v1/budget/apply": () => ++attempts === 1 ? Response.json({}, { status: 503 }) : { ...plan, changes },
  });
  renderPage("/budget", <BudgetPage />);
  const menu = await screen.findByRole("button", { name: "Auto-Assign" });
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  const strategy = await screen.findByRole("menuitem", { name: /Assigned last month/ });
  await waitFor(() => expect(strategy.getAttribute("aria-disabled")).not.toBe("true"));
  fireEvent.click(strategy);
  await screen.findByText("Assigned last month applied");
  fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
  await screen.findByText(/Could not undo/);
  fireEvent.keyDown(document.body, { key: "z", metaKey: true });
  await screen.findByText(/Undid: Assigned last month/);
  expect(calls.filter(c => c.path.endsWith("/apply")).map(c => c.body)).toEqual([undo, undo]);
  expect(calls.some(c => c.path.endsWith("/assign"))).toBe(false);
});

test("Plan aligns a mixed column without adding decimals to the other columns", async () => {
  const budget = structuredClone(plan);
  budget.groups[0].categories[0].assignedCents += 5;
  budget.groups[0].totals.assignedCents += 5;
  serve({ "GET /api/v1/bootstrap": { ...bootstrap, budget } });
  renderPage("/budget", <BudgetPage />);
  const dining = await screen.findByRole("row", { name: /Dining out/ });
  expect(within(dining).getByText("₹5,000.00")).toBeTruthy();
  expect(within(dining).getByText("-₹500")).toBeTruthy();
  expect(screen.getByText("₹25,000.05")).toBeTruthy();
});

test("the group editor saves one type and clears the other flag", async () => {
  const calls = serve({ "PATCH /api/v1/category-groups/g-bills": {} });
  renderPage("/budget", <BudgetPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit group Bills" }));
  const field = await screen.findByLabelText<HTMLSelectElement>("Group type");
  expect(field.value).toBe("spending");
  fireEvent.change(field, { target: { value: "investing" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.find(c => c.method === "PATCH")?.body)
    .toEqual({ name: "Bills", isIncome: false, isInvesting: true }));
});

const assignFood = async (value: string) => {
  fireEvent.click((await screen.findAllByRole("button", { name: /Edit assigned amount for Dining out/ }))[0]!);
  const input = screen.getByRole("textbox", { name: "Assigned to Dining out" });
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: "Enter" });
};
const undoKey = () => fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
const assigned = (calls: Call[]) => calls.filter(c => c.method === "POST").map(c => (c.body as { assignedCents: number }).assignedCents);

test("undo puts back the old assignment once", async () => {
  const calls = serve({ "POST /api/v1/budget/assign": plan });
  renderPage("/budget", <BudgetPage />);
  await assignFood("6000");
  await screen.findByText("Assigned ₹6,000 to Dining out");
  undoKey();
  await screen.findByText("Undid: Assigned ₹6,000 to Dining out");
  undoKey();
  // A later save, so a second undo would have been sent before it.
  await assignFood("7000");
  await screen.findByText("Assigned ₹7,000 to Dining out");
  expect(assigned(calls)).toEqual([6_000_00, 5_000_00, 7_000_00]);
});

test("the next person to sign in cannot undo the last one's edit", async () => {
  let status = authStatus;
  const calls = serve({ "GET /api/v1/auth/status": () => status, "POST /api/v1/budget/assign": plan });
  renderPage("/budget", <><SessionSync /><BudgetPage /></>);
  await assignFood("6000");
  await screen.findByText("Assigned ₹6,000 to Dining out");
  status = { ...authStatus, owner: { username: "sam", name: "Sam" } };
  window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  await waitFor(() => expect(screen.queryByText("Assigned ₹6,000 to Dining out")).toBeNull());
  undoKey();
  await assignFood("7000");
  await screen.findByText("Assigned ₹7,000 to Dining out");
  expect(assigned(calls)).toEqual([6_000_00, 7_000_00]);
});

test("assigning in another month leaves this month's figures alone", async () => {
  const refresh = deferred<typeof bootstrap>();
  let reads = 0;
  const next = { ...plan, month: "2027-01", readyToAssign: 1_100_00 };
  serve({
    "GET /api/v1/bootstrap": () => ++reads === 1 ? bootstrap : refresh.promise,
    "GET /api/v1/budget/plan": next, "POST /api/v1/budget/assign": next,
  });
  renderPage("/budget", <BudgetPage />);
  const ready = () => document.querySelector("[data-slot=ready-to-assign]")?.textContent;
  await screen.findByText("Dining out", { selector: "[data-slot=plan-category-name]" });
  fireEvent.click(screen.getByRole("button", { name: "Next month" }));
  await waitFor(() => expect(ready()).toContain("₹1,100"));
  await assignFood("6000");
  await screen.findByText("Assigned ₹6,000 to Dining out");
  fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
  await waitFor(() => expect(ready()).toContain("₹12,500"));
});
