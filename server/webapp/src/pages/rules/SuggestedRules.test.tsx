/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { RulesPage } from "../RulesPage";
import { SuggestedRules } from "./SuggestedRules";

const state = vi.hoisted(() => ({
  enabled: true,
  posts: [] as { path: string; body: unknown }[],
}));
vi.mock("@/hooks/useSession", () => ({
  useSignedIn: () => true,
}));
vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return { ...actual, api: {
    get: (path: string) => {
      if (path === "/api/v1/users") return Promise.resolve({ users: [], aiEnabled: state.enabled, currencyCode: "INR", minorDigits: 2 });
      if (path === "/api/v1/rules") return Promise.resolve({ rules: [] });
      if (path === "/api/v1/categories") return Promise.resolve({ categories: [{ id: "food", name: "Groceries", groupId: "g", sortOrder: 0 }] });
      throw new Error(`Unexpected GET ${path}`);
    },
    post: (path: string, body: unknown) => {
      state.posts.push({ path, body });
      if (path === "/api/v1/ai/rule-proposals") return Promise.resolve({ proposals: [{
        title: "Categorise the coffee shop", reason: "Repeated human choices",
        evidence: { matches: 5, share: 0.8, examples: ["COFFEE SHOP", "COFFEE SHOP 123"] },
        rule: { name: "Coffee shop", stage: "main", priority: 100, triggerType: "user",
          triggerPayload: { match: "all", conditions: [{ field: "payee", op: "contains", value: "COFFEE SHOP" }] },
          actionPayload: { actions: [{ type: "set_category", value: "food" }] },
        },
      }] });
      if (path === "/api/v1/rules") return Promise.resolve({ rule: { id: "new-rule" } });
      throw new Error(`Unexpected POST ${path}`);
    },
  } };
});

beforeEach(() => {
  state.enabled = true;
  state.posts = [];
  sessionStorage.removeItem("worthnook_dismissed_rule_proposals");
});
afterEach(cleanup);
const renderWithClient = (element: React.ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{element}</QueryClientProvider>,
);

test("a proposed rule shows evidence and its actual category; only Accept creates the rule", async () => {
  renderWithClient(<SuggestedRules />);
  fireEvent.click(screen.getByRole("button", { name: "Find suggested rules" }));
  await screen.findByText("Categorise the coffee shop");
  expect(screen.getByText("5 matching transactions; 80% use this category.")).toBeTruthy();
  expect(await screen.findByText("Set category to Groceries")).toBeTruthy();
  expect(state.posts.filter((call) => call.path === "/api/v1/rules")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Accept" }));
  await waitFor(() => expect(state.posts.filter((call) => call.path === "/api/v1/rules")).toEqual([{
    path: "/api/v1/rules", body: {
      name: "Coffee shop", stage: "main", priority: 100, triggerType: "user",
      triggerPayload: { match: "all", conditions: [{ field: "payee", op: "contains", value: "COFFEE SHOP" }] },
      actionPayload: { actions: [{ type: "set_category", value: "food" }] },
    },
  }]));
});

test("Dismiss has no write and AI-off rules page hides proposals", async () => {
  const view = renderWithClient(<SuggestedRules />);
  fireEvent.click(screen.getByRole("button", { name: "Find suggested rules" }));
  await screen.findByText("Categorise the coffee shop");
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByText("Categorise the coffee shop")).toBeNull();
  expect(state.posts.filter((call) => call.path === "/api/v1/rules")).toHaveLength(0);
  view.unmount();
  const reopened = renderWithClient(<SuggestedRules />);
  fireEvent.click(screen.getByRole("button", { name: "Find suggested rules" }));
  await screen.findByText("No more suggested rules in this session.");
  expect(screen.queryByText("Categorise the coffee shop")).toBeNull();
  reopened.unmount();
  state.enabled = false;
  renderWithClient(<MemoryRouter><RulesPage /></MemoryRouter>);
  await screen.findByText("No rules yet.");
  expect(screen.queryByText("Suggested rules")).toBeNull();
});
