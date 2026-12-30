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
    categoryId: "c-food", month: "2026-12", assignedCents: 6_000_00, expectedAssignedCents: 5_000_00,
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
  expect(within(dialog).getByRole("option", { name: "Income" })).toBeTruthy();
  expect((within(dialog).getByLabelText("Group") as HTMLSelectElement).value).toBe("g-bills");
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
  expect(screen.getByRole("form", { name: "Edit target" })).toBeTruthy();
  fireEvent.click(await category("Dining out"));
  const details = await screen.findByRole("complementary", { name: "Dining out details" });
  expect(within(details).getByText("Carried over").nextSibling?.textContent).toBe("₹0");
  expect(screen.queryByRole("form", { name: "Edit target" })).toBeNull();
});

test("a target names a bad amount or a missing date under that field and saves nothing", async () => {
  const calls = serve();
  renderPage("/budget", <BudgetPage />);
  fireEvent.click(await screen.findByText("Rent", { selector: "[data-slot=plan-category-name]" }));
  fireEvent.click(await screen.findByRole("button", { name: "Create target" }));
  const form = screen.getByRole("form", { name: "Edit target" });
  const amount = within(form).getByLabelText<HTMLInputElement>(/^Amount/);
  for (const text of ["abc", "12.3456"]) {
    fireEvent.change(amount, { target: { value: text } });
    fireEvent.submit(form);
    expect(within(form).getByRole("alert").id).toBe(amount.getAttribute("aria-describedby"));
  }
  fireEvent.change(amount, { target: { value: "500" } });
  fireEvent.click(within(form).getByRole("tab", { name: "By date" }));
  fireEvent.submit(form);
  expect(within(form).getByRole("alert").textContent).toBe("Choose the date you need the money by.");
  expect(calls.filter(c => c.method === "PUT")).toEqual([]);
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
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Plan this money" })).toBeNull());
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
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  fireEvent.keyDown(rent, { key: "Enter" });
  const food = await screen.findByLabelText("Assigned to Dining out");
  expect(document.activeElement).toBe(food);
  // A plain focus puts a box that is out of view in the middle of a phone screen, which looks like a jump.
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
  focus.mockRestore();
  fireEvent.keyDown(food, { key: "Enter", shiftKey: true });
  const again = await screen.findByLabelText("Assigned to Rent");
  expect(document.activeElement).toBe(again);
  fireEvent.change(again, { target: { value: "42" } });
  fireEvent.keyDown(again, { key: "Escape" });
  expect(document.activeElement).toBe(screen.getByText("Rent", { selector: "[data-slot=plan-category-name]" }).closest("button"));
  expect(screen.queryByLabelText("Assigned to Rent")).toBeNull();
  expect(calls.filter(c => c.method === "POST").map(c => c.body)).toEqual(Array(2).fill({
    categoryId: "c-rent", month: plan.month, assignedCents: 2350000, expectedAssignedCents: 2500000,
  }));
});

test("an amount someone else changed meanwhile keeps what was typed until a choice is made", async () => {
  let now = 7_000_00;
  const calls = serve({
    "POST /api/v1/budget/assign": ({ body }: Call) => (body as { expectedAssignedCents: number }).expectedAssignedCents === now ? plan
      : Response.json({ error: "This amount changed.", code: "assignment_changed", assignedCents: now, changedBy: "Asha" }, { status: 409 }),
  });
  const sent = () => calls.filter((call) => call.method === "POST").map((call) => call.body);
  renderPage("/budget", <BudgetPage />);
  const type = async () => {
    fireEvent.click((await screen.findAllByRole("button", { name: /^Edit assigned amount for Dining out/ }))[0]!);
    const input = screen.getByRole("textbox", { name: "Assigned to Dining out" });
    fireEvent.change(input, { target: { value: "6000" } });
    fireEvent.keyDown(input, { key: "Enter" });
  };
  await type();
  let question = await screen.findByRole("alertdialog", { name: "Asha changed Dining out to ₹7,000 while you were editing." });
  expect(screen.getByDisplayValue("6000")).toBeTruthy();
  fireEvent.click(within(question).getByRole("button", { name: "Use that change" }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Assigned to Dining out" })).toBeNull());
  expect(sent()).toHaveLength(1);

  await type();
  question = await screen.findByRole("alertdialog");
  // It changed once more while the question was open.
  now = 8_000_00;
  fireEvent.click(within(question).getByRole("button", { name: "Save mine" }));
  question = await screen.findByRole("alertdialog", { name: "Asha changed Dining out to ₹8,000 while you were editing." });
  fireEvent.click(within(question).getByRole("button", { name: "Save mine" }));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Assigned to Dining out" })).toBeNull());
  expect(sent().slice(-2)).toEqual([7_000_00, 8_000_00].map((expectedAssignedCents) =>
    ({ categoryId: "c-food", month: plan.month, assignedCents: 6_000_00, expectedAssignedCents })));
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

test("an empty group and an income group are shown, and both take a category", async () => {
  const calls = serve({
    "GET /api/v1/bootstrap": { ...bootstrap, categoryGroups: [...bootstrap.categoryGroups,
      { id: "g-new", name: "Holidays", isIncome: false, isInvesting: false, sortOrder: 8 }, { id: "g-shop", name: "Shop sales", isIncome: true, isInvesting: false, sortOrder: 9 }] },
    "POST /api/v1/categories": { category: { id: "c-new" } },
  });
  renderPage("/budget", <BudgetPage />);
  expect(within(await screen.findByRole("region", { name: "Holidays" })).getByText("No categories yet.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Add a category to Shop sales" }));
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Cash sales" } });
  fireEvent.submit(dialog.querySelector("form")!);
  await waitFor(() => expect(calls.find((call) => call.path === "/api/v1/categories")?.body).toEqual({ name: "Cash sales", groupId: "g-shop" }));
});

test("a second group with the same name is refused before it is sent", async () => {
  const calls = serve();
  renderPage("/budget", <BudgetPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Add" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Add group" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: " bills " } });
  fireEvent.submit(dialog.querySelector("form")!);
  expect(await within(dialog).findByText("You already have a group named bills.")).toBeTruthy();
  expect(calls.some((call) => call.path === "/api/v1/category-groups")).toBe(false);
});

const withPlan = (budget: typeof plan) => ({ "GET /api/v1/bootstrap": { ...bootstrap, budget } });

test("a new group's own Add category button takes the focus", async () => {
  let groups = bootstrap.categoryGroups;
  serve({
    "GET /api/v1/bootstrap": () => ({ ...bootstrap, categoryGroups: groups }),
    "POST /api/v1/category-groups": () => {
      const group = { id: "g-home", name: "Home", isIncome: false, isInvesting: false, sortOrder: 1 };
      groups = [...groups, group];
      return { group };
    },
  });
  renderPage("/budget", <BudgetPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Add" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Add group" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Home" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  const add = await screen.findByRole("button", { name: "Add a category to Home" });
  await waitFor(() => expect(document.activeElement).toBe(add));
});

test("deleting a category in use says what is lost first, and an empty one goes at once", async () => {
  let effect: object = {
    before: { readyToAssign: 12_500_00 }, after: { readyToAssign: 37_500_00 },
    rowCounts: { transactions: 3, recurrences: 1, budgets: 2, category_targets: 1, categories: 1 },
    rows: [{ table: "budgets", key: { categoryId: "c-rent", month: "2026-12" }, before: { assignedCents: 25_000_00 }, after: null }],
  };
  const calls = serve({ "POST /api/v1/changes/preview": () => effect, "DELETE /api/v1/categories/c-rent": { deleted: true, changeId: 7 } });
  renderPage("/budget", <BudgetPage />, "/budget?category=c-rent");
  const askToDelete = async () => {
    fireEvent.click(await screen.findByRole("button", { name: /Rename, hide or delete/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  };
  const deleted = () => calls.filter((call) => call.method === "DELETE").length;
  await askToDelete();
  const question = await screen.findByRole("alertdialog", { name: "Delete Rent?" });
  expect(question.textContent).toContain("3 transactions and 1 bill will have no category. Its assigned amounts and target will be removed. Ready to Assign goes from ₹12,500 to ₹37,500. You can undo this right away, or later in History.");
  expect(deleted()).toBe(0);
  fireEvent.click(within(question).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

  effect = { before: { readyToAssign: 1 }, after: { readyToAssign: 1 }, rowCounts: { categories: 1, budgets: 1 }, rows: [{ table: "budgets", key: {}, before: { assignedCents: 0 }, after: null }] };
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(deleted()).toBe(1));
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test("accounts below zero are not called over-assigned, and nothing in the plan looks funded", async () => {
  const short = { ...plan, readyToAssign: -2_000_00, readyToAssignParts: { cashCents: -2_000_00, availableCents: 0, creditOverspentCents: 0, laterAssignedCents: 0 } };
  serve({ ...withPlan(short), "GET /api/v1/transactions/search": { transactions: [], nextCursor: null, totals: { outflowCents: -700_00, uncategorizedCount: 2 } } });
  renderPage("/budget", <BudgetPage />);
  expect(await screen.findByText("Accounts are below zero")).toBeTruthy();
  expect(screen.queryByText("Assigned more than you have")).toBeNull();
  expect(screen.getAllByText(/Funded, but the plan is short/).length).toBeGreaterThan(0);
  const details = screen.getByText("How it adds up").closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  expect((await screen.findByRole("link", { name: "Choose categories" })).getAttribute("href")).toBe("/transactions?uncat=1&flow=out&range=all");
  expect(details.textContent).toContain("already lower by ₹700 spent without a category");
});

test("a sum never takes away a negative amount", async () => {
  serve(withPlan({ ...plan, readyToAssign: -1_500_00, readyToAssignParts: { cashCents: -2_000_00, availableCents: -500_00, creditOverspentCents: 0, laterAssignedCents: 0 } }));
  renderPage("/budget", <BudgetPage />);
  const sum = await screen.findByLabelText("How Ready to Assign adds up");
  expect(sum.textContent).toContain("+ Overspent in categories ₹500");
  expect(sum.textContent).not.toContain("− Available");
});

test("a target due in another year says which, beside its whole amount, and a card shows what it owes", async () => {
  const [rent, food] = plan.groups[0]!.categories;
  serve(withPlan({ ...plan, groups: [{ ...plan.groups[0]!, categories: [
    { ...rent!, status: "underfunded", target: { kind: "by_date", amountCents: 2_00_000_00, dueDate: "2030-02-28", repeatMonths: null },
      targetProgress: { neededCents: 5_000_00, toGoCents: 5_000_00, dueDate: "2030-02-28", expired: false } as never },
    { ...food!, categoryId: "pay-amex", categoryName: "Amex", isCreditCardPayment: true, status: "empty", availableCents: 0, cashOverspentCents: 0 },
  ] }] }));
  renderPage("/budget", <BudgetPage />);
  expect(await screen.findByText(/^₹5,000 more needed this month · ₹2,00,000 by 28 Feb 2030$/)).toBeTruthy();
  expect(screen.getByText("Owed ₹3,000")).toBeTruthy();
});

test("Auto-Assign says what it adds and removes, and asks before it removes money", async () => {
  const calls = serve({
    "GET /api/v1/budget/auto-assign": { strategies: [{ strategy: "reset_assigned", deltaCents: -30_000_00, addedCents: 0, removedCents: 30_000_00, changedCount: 2 }, { strategy: "spent_last_month", deltaCents: 0, addedCents: 0, removedCents: 0, changedCount: 0 }] },
    "POST /api/v1/budget/auto-assign": { ...plan, changes: [] },
  });
  renderPage("/budget", <BudgetPage />);
  fireEvent.keyDown(await screen.findByRole("button", { name: "Auto-Assign" }), { key: "ArrowDown" });
  expect(await screen.findByRole("menuitem", { name: /Spent last month.*No change/ })).toBeTruthy();
  fireEvent.click(await screen.findByRole("menuitem", { name: /Reset assigned to zero.*Removes ₹30,000/ }));
  const question = await screen.findByRole("alertdialog", { name: "Reset assigned to zero?" });
  expect(question.textContent).toContain("takes ₹30,000 out of categories and puts it in Ready to Assign");
  expect(calls.some((call) => call.method === "POST")).toBe(false);
  fireEvent.click(within(question).getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(calls.some((call) => call.method === "POST")).toBe(true));
});

test("a month that does not exist is replaced by this one, and the page says so", async () => {
  serve();
  renderPage("/budget", <BudgetPage />, "/budget?month=2026-13");
  expect(await screen.findByText(/month in this link is not valid/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "December 2026" })).toBeTruthy();
});

test("the payday dialog opens at its title, with names for what scrolls", async () => {
  serve({ "POST /api/v1/budget/preview": deferred().promise });
  renderPage("/budget", <BudgetPage />, "/budget?preview=payday");
  const dialog = await screen.findByRole("dialog", { name: "Plan this money" });
  await waitFor(() => expect(document.activeElement?.textContent).toBe("Plan this money"));
  expect(within(dialog).getByRole("region", { name: "Plan details" }).tabIndex).toBe(0);
  expect(screen.getByRole("region", { name: "Plan by category", hidden: true }).tabIndex).toBe(0);
});

const [rent, food] = plan.groups[0]!.categories;
const quiet = { ...food!, status: "empty" as const, availableCents: 0, activityCents: 0, assignedCents: 0, spendingCents: 0, cashOverspentCents: 0 };

test("a category moves by keyboard, one saved and undoable change a press, and its button keeps the focus", async () => {
  let budget = plan;
  const turn = () => { budget = { ...budget, groups: [{ ...budget.groups[0]!, categories: [...budget.groups[0]!.categories].reverse() }] }; };
  const calls = serve({
    "GET /api/v1/bootstrap": () => ({ ...bootstrap, budget }),
    "POST /api/v1/categories/c-rent/move": () => { turn(); return { moved: true, id: "c-rent", changeId: 9 }; },
    "POST /api/v1/changes/undo": () => { turn(); return {}; },
  });
  renderPage("/budget", <BudgetPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Add" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Change order" }));
  const dialog = await screen.findByRole("dialog", { name: "Change order" });
  const names = () => within(dialog).getAllByRole("button", { name: /^Move .* up$/ }).map((button) => button.getAttribute("aria-label"));
  expect(names()).toEqual(["Move Bills up", "Move Rent up", "Move Dining out up"]);
  const down = within(dialog).getByRole("button", { name: "Move Rent down" });
  down.focus();
  fireEvent.click(down);
  fireEvent.click(down);
  await within(dialog).findByText("Rent is now 2 of 2 in Bills.");
  expect(names()).toEqual(["Move Bills up", "Move Dining out up", "Move Rent up"]);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Move Rent down");
  // It is last now. The button stays, so the focus has somewhere to be, and does nothing.
  fireEvent.click(document.activeElement!);
  const moves = () => calls.filter((call) => call.method === "POST" && call.path.endsWith("/move"));
  expect(moves().map((call) => call.body)).toEqual([{ beforeId: null }]);
  fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
  await waitFor(() => expect(calls.find((call) => call.path === "/api/v1/changes/undo")?.body).toEqual({ id: 9 }));
  await waitFor(() => expect(names()).toEqual(["Move Bills up", "Move Rent up", "Move Dining out up"]));
});

test("a group moves before the one above it, and a refused move says why", async () => {
  const groups = ["g-bills", "g-fun", "g-home"].map((groupId, i) => ({ ...plan.groups[0]!, groupId, groupName: ["Bills", "Fun", "Home"][i]!, categories: [{ ...rent!, categoryId: `c-${i}`, categoryName: `Item ${i}` }] }));
  const calls = serve({
    ...withPlan({ ...plan, groups }),
    "POST /api/v1/category-groups/g-home/move": () => new Response(JSON.stringify({ error: "The order changed since you opened it. Try again.", code: "order_changed" }), { status: 409, headers: { "content-type": "application/json" } }),
    "POST /api/v1/category-groups/g-bills/move": { moved: true, id: "g-bills", changeId: 4 },
  });
  renderPage("/budget", <BudgetPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Add" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Change order" }));
  fireEvent.click(await screen.findByRole("button", { name: "Move Home up" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The order changed since you opened it. Try again.");
  fireEvent.click(screen.getByRole("button", { name: "Move Bills down" }));
  await screen.findByText("Bills is now 2 of 3.");
  expect(calls.filter((call) => call.path.endsWith("/move")).map((call) => call.body)).toEqual([{ beforeId: "g-fun" }, { beforeId: "g-home" }]);
});

test("hiding shows the server's refusal, and otherwise moves the category to a drawer that shows it again", async () => {
  let hidden = false, refuse = true;
  const calls = serve({
    "GET /api/v1/bootstrap": () => ({
      ...bootstrap,
      budget: { ...plan, groups: [{ ...plan.groups[0]!, categories: [rent!, hidden ? { ...quiet, spendingCents: 200_00, hidden: true, tucked: true } : quiet] }] },
      categories: hidden ? bootstrap.categories.slice(0, 1) : bootstrap.categories,
      hiddenCategories: hidden ? [{ ...bootstrap.categories[1]!, hidden: true }] : [],
    }),
    "PATCH /api/v1/categories/c-food": ({ body }: Call) => {
      if (refuse) return new Response(JSON.stringify({ error: "Move ₹500 out of “Dining out” before hiding it.", code: "category_in_use" }), { status: 409, headers: { "content-type": "application/json" } });
      hidden = (body as { hidden: boolean }).hidden;
      return { category: {}, changeId: 5 };
    },
  });
  renderPage("/budget", <BudgetPage />, "/budget?category=c-food");
  const listed = () => Array.from(document.querySelectorAll("[data-slot=plan-category-name]"), (el) => el.textContent);
  fireEvent.click(await screen.findByRole("button", { name: "Rename, hide or delete Dining out" }));
  expect(screen.queryByText(/^Hidden categories/)).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Hide" }));
  await screen.findByText("Move ₹500 out of “Dining out” before hiding it.");
  refuse = false;
  fireEvent.click(screen.getByRole("button", { name: "Hide" }));
  const drawer = (await screen.findByText("Hidden categories (1)")).closest("details")!;
  expect(listed()).toEqual(["Rent"]);
  expect(drawer.open).toBe(false);
  expect(drawer.textContent).toContain("Dining out · ₹200 spent this month");
  drawer.open = true;
  fireEvent.click(within(drawer).getByRole("button", { name: "Show Dining out again" }));
  await waitFor(() => expect(listed()).toEqual(["Rent", "Dining out"]));
  expect(calls.filter((call) => call.method === "PATCH").map((call) => call.body)).toEqual([{ hidden: true }, { hidden: true }, { hidden: false }]);
});

test("a hidden category that is overspent stands in the plan again, and a group with only hidden ones stays reachable", async () => {
  serve({ "GET /api/v1/bootstrap": { ...bootstrap,
    budget: { ...plan, groups: [
      { ...plan.groups[0]!, categories: [rent!, { ...food!, hidden: true }] },
      { ...plan.groups[0]!, groupId: "g-old", groupName: "Old things", categories: [{ ...quiet, categoryId: "c-old", categoryName: "Old gym", hidden: true, tucked: true }] },
    ] },
    categoryGroups: [...bootstrap.categoryGroups, { id: "g-old", name: "Old things", isIncome: false, isInvesting: false, sortOrder: 1 }],
    categories: bootstrap.categories.slice(0, 1),
    hiddenCategories: [bootstrap.categories[1]!, { ...bootstrap.categories[1]!, id: "c-old", groupId: "g-old", name: "Old gym" }],
  } });
  renderPage("/budget", <BudgetPage />);
  const row = (await screen.findByText("Dining out", { selector: "[data-slot=plan-category-name]" })).closest("tr")!;
  expect(within(row).getByText("Hidden")).toBeTruthy();
  expect(screen.getByText("Hidden categories (1)").closest("details")!.textContent).toContain("Old gym");
  expect(within(screen.getByRole("region", { name: "Old things" })).getByText("All its categories are hidden.")).toBeTruthy();
  fireEvent.click(row);
  expect(await screen.findByRole("button", { name: "Show again" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Create target" })).toBeNull();
});

const card = { ...quiet, categoryId: "pay-amex", categoryName: "Amex", isCreditCardPayment: true };

test("a card with a balance can be paid off by a date or by an amount every month", async () => {
  const calls = serve({
    ...withPlan({ ...plan, groups: [...plan.groups, { ...plan.groups[0]!, groupId: "g-cards", groupName: "Credit card payments", categories: [card] }] }),
    "PUT /api/v1/budget/targets/pay-amex": plan,
  });
  renderPage("/budget", <BudgetPage />, "/budget?category=pay-amex");
  const open = () => screen.findByRole("button", { name: "Pay off Amex balance (₹3,000)" });
  fireEvent.click(await open());
  let form = screen.getByRole("form", { name: "Edit target" });
  expect(within(form).queryByRole("tab", { name: "Weekly" })).toBeNull();
  fireEvent.change(within(form).getByLabelText(/^Pay every month/), { target: { value: "750" } });
  fireEvent.submit(form);
  await waitFor(() => expect(calls.filter((call) => call.method === "PUT")).toHaveLength(1));
  cleanup();
  renderPage("/budget", <BudgetPage />, "/budget?category=pay-amex");
  fireEvent.click(await open());
  form = screen.getByRole("form", { name: "Edit target" });
  fireEvent.click(within(form).getByRole("tab", { name: "By date" }));
  expect(within(form).queryByLabelText(/^Pay every month/)).toBeNull();
  fireEvent.submit(form);
  expect(within(form).getByRole("alert").textContent).toBe("Choose the date to pay it off by.");
  fireEvent.change(within(form).getByLabelText("Pay off by"), { target: { value: "2027-03-01" } });
  fireEvent.submit(form);
  await waitFor(() => expect(calls.filter((call) => call.method === "PUT").map((call) => call.body)).toEqual([
    { month: "2026-12", target: { kind: "monthly", behavior: "set_aside", amountCents: 750_00, dueDay: null } },
    { month: "2026-12", target: { kind: "by_date", amountCents: 3_000_00, dueDate: "2027-03-01", repeatMonths: null } },
  ]));
});

test("a card's target reads as paying off, and a card that owes nothing offers none", async () => {
  const budget = (target: object | null) => withPlan({ ...plan, groups: [{ ...plan.groups[0]!, groupId: "g-cards", categories: [{ ...card, ...target }] }] })["GET /api/v1/bootstrap"];
  serve({ "GET /api/v1/bootstrap": budget({ status: "underfunded", target: { kind: "by_date", amountCents: 1_00, dueDate: "2030-02-28", repeatMonths: null },
    targetProgress: { neededCents: 1_000_00, toGoCents: 1_000_00, dueDate: "2030-02-28", expired: false } }) });
  renderPage("/budget", <BudgetPage />, "/budget?category=pay-amex");
  expect((await screen.findAllByText(/^₹1,000 more needed this month to pay it off by 28 Feb 2030$/)).length).toBeGreaterThan(0);
  expect(document.querySelector("[data-slot=target-sentence]")?.textContent).toMatch(/^Pay off by 28 Feb 2030$/);
  cleanup();
  serve({ "GET /api/v1/bootstrap": { ...budget(null), accounts: bootstrap.accounts.map((account) => ({ ...account, balanceCents: 0 })) } });
  renderPage("/budget", <BudgetPage />, "/budget?category=pay-amex");
  await screen.findByRole("complementary", { name: "Amex details" });
  expect(screen.queryByRole("region", { name: "Target" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Pay off/ })).toBeNull();
});
