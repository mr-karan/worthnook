/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, test, vi } from "vitest";

import type { Rule } from "@/lib/rulesTypes";
import { expectNoSeriousAxeViolations } from "@/test/accessibility";
import { RulesPage } from "../RulesPage";

const fixture: Rule = {
  id: "r1", name: "Coffee", enabled: true, stage: "main", priority: 100,
  triggerType: "user", createdAt: 0, updatedAt: 0, valid: true, validationErrors: [],
  triggerPayload: { match: "all", conditions: [{ field: "payee", op: "contains", value: "Coffee" }] },
  actionPayload: { actions: [{ type: "set_notes", value: { mode: "append", text: "Morning" } }] },
};
let listedRules: Rule[] = [fixture];

vi.mock("@/hooks/useSession", () => ({ useSignedIn: () => true }));
vi.hoisted(() => {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "DELETE") return new Response(JSON.stringify({ error: "Could not delete the rule." }), { status: 503, headers: { "content-type": "application/json" } });
    const path = String(input);
    const body = path === "/api/v1/users" ? { users: [], aiEnabled: false, currencyCode: "INR", minorDigits: 2 }
      : path === "/api/v1/accounts" ? { accounts: [] }
      : path === "/api/v1/categories" ? { categories: [] }
      : path === "/api/v1/rules" ? { rules: listedRules }
      : null;
    return new Response(JSON.stringify(body), { status: body ? 200 : 500, headers: { "content-type": "application/json" } });
  });
});
afterEach(() => {
  cleanup();
  listedRules = [fixture];
});

async function openDialog(edit = false) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><RulesPage /></MemoryRouter>
  </QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button", { name: edit ? "Edit Coffee" : "New rule" }));
  return screen.findByRole("dialog");
}

test("new rule row controls have names, match mode appears only for multiple conditions", async () => {
  const dialog = await openDialog();
  for (const name of ["Condition 1 field", "Condition 1 operator", "Action 1 type", "Action 1 value"]) {
    expect(within(dialog).getByRole("combobox", { name })).toBeTruthy();
  }
  expect(within(dialog).getByRole("textbox", { name: "Condition 1 value" })).toBeTruthy();
  expect(within(dialog).queryByRole("combobox", { name: "Match mode" })).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Add condition" }));
  expect(within(dialog).getByRole("combobox", { name: "Match mode" })).toBeTruthy();
  expect(within(dialog).getByRole("textbox", { name: "Condition 2 value" })).toBeTruthy();
  const remove = within(dialog).getAllByRole("button", { name: "Remove condition" })[0];
  if (!remove) throw new Error("Missing remove button");
  fireEvent.click(remove);
  expect(within(dialog).queryByRole("combobox", { name: "Match mode" })).toBeNull();
  await expectNoSeriousAxeViolations(document.body);
});

test("Advanced reports its state and exposes its controls only when expanded", async () => {
  const dialog = await openDialog();
  const advanced = within(dialog).getByRole("button", { name: "Advanced" });
  expect(advanced.getAttribute("aria-expanded")).toBe("false");
  expect(within(dialog).queryByRole("combobox", { name: "Run stage" })).toBeNull();
  fireEvent.click(advanced);
  expect(advanced.getAttribute("aria-expanded")).toBe("true");
  expect(within(dialog).getByRole("combobox", { name: "Run stage" })).toBeTruthy();
  fireEvent.click(advanced);
  await waitFor(() => expect(advanced.getAttribute("aria-expanded")).toBe("false"));
  expect(within(dialog).queryByRole("combobox", { name: "Run stage" })).toBeNull();
});

test("edit rules retain named notes controls and return focus on Cancel", async () => {
  const dialog = await openDialog(true);
  expect(within(dialog).getByRole("combobox", { name: "Action 1 notes mode" }).textContent).toContain("append");
  const notes = within(dialog).getByRole("textbox", { name: "Action 1 value" });
  expect(notes instanceof HTMLInputElement && notes.value).toBe("Morning");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement?.textContent).toContain("Coffee");
});

test("a refused deletion keeps its confirmation open with an inline error", async () => {
  const dialog = await openDialog(true);
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Delete Coffee" }));
  const confirmation = await screen.findByRole("alertdialog");
  fireEvent.click(within(confirmation).getByRole("button", { name: "Delete rule" }));
  expect(await within(confirmation).findByRole("alert")).toBeTruthy();
  expect(screen.getByRole("alertdialog")).toBe(confirmation);
  fireEvent.click(within(confirmation).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});


test("export names its manual scope, counts included rules and marks learned rules", async () => {
  listedRules = [fixture, { ...fixture, id: "learned", name: "Learned coffee", triggerType: "learned" }];
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><RulesPage /></MemoryRouter>
  </QueryClientProvider>);
  expect(await screen.findByRole("button", { name: "Edit Coffee" })).toBeTruthy();
  expect(within(screen.getByRole("button", { name: "Edit Learned coffee" })).getByText("Learned")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Import or export" }));
  expect(await screen.findByRole("menuitem", { name: "Export manual rules (1)" })).toBeTruthy();
  expect(screen.getByText("Learned rules are not included.")).toBeTruthy();
});

test("empty rules point to the single header create action", async () => {
  listedRules = [];
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><RulesPage /></MemoryRouter>
  </QueryClientProvider>);
  expect(await screen.findByText("No rules yet.")).toBeTruthy();
  expect(screen.getByText("A rule files matching transactions for you. Use New rule to add one.")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "New rule" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "New rule" }));
  expect(await screen.findByRole("dialog")).toBeTruthy();
});
