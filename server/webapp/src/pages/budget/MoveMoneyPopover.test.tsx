/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import type { BudgetCategoryPlan, BudgetPlan } from "@/api/budget";
import { SessionProvider } from "@/hooks/useSession";
import { setActiveCurrencyMetadata } from "@/lib/money";
import { UndoProvider } from "@/undo/UndoProvider";
import { MoveMoneyForm } from "./MoveMoneyPopover";

const http = vi.hoisted(() => ({
  post: vi.fn<(path: string, body: unknown) => Promise<unknown>>(),
  session: vi.fn<() => Promise<{ id: string; name: string; username: string } | null>>(),
}));
vi.mock("@/lib/api", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...original,
    api: { ...original.api, post: http.post },
    authApi: { ...original.authApi, session: http.session },
  };
});

const category = (categoryId: string, assignedCents: number): BudgetCategoryPlan => ({
  categoryId,
  categoryName: categoryId,
  assignedCents,
  activityCents: 0,
  availableCents: assignedCents,
  spendingCents: 0,
  monthLeftCents: assignedCents,
  upcomingCents: 0,
  isCreditCardPayment: false, cashOverspentCents: 0, creditOverspentCents: 0, target: null, targetProgress: null, status: "empty",
});

const rent = category("Rent", 9_000_00);
const food = category("Food", 1_000_00);
const beforeGroup: BudgetPlan["groups"][number] = {
  groupId: "g",
  groupName: "Needs",
  categories: [rent, food],
  totals: { assignedCents: 10_000_00, activityCents: 0, spendingCents: 0, monthLeftCents: 10_000_00, availableCents: 10_000_00 },
};
const before: BudgetPlan = {
  month: "2026-08",
  period: { startDate: "2026-08-01", endDate: "2026-08-31", elapsedDays: 1, totalDays: 31 },
  readyToAssign: 0, readyToAssignParts: { cashCents: 0, availableCents: 0, creditOverspentCents: 0 }, targetsNeededCents: 0, underfundedCents: 0,
  groups: [beforeGroup],
  totals: { assignedCents: 10_000_00, activityCents: 0, spendingCents: 0, monthLeftCents: 10_000_00, availableCents: 10_000_00 },
};
const after: BudgetPlan = {
  ...before,
  groups: [{ ...beforeGroup, categories: [category("Rent", 8_500_00), category("Food", 1_500_00)] }],
};

setActiveCurrencyMetadata("INR", 2);
afterEach(() => {
  cleanup();
  http.post.mockReset();
  http.session.mockReset();
});

test("a pending move keeps server figures until the complete plan arrives", async () => {
  let respond: ((plan: BudgetPlan) => void) | undefined;
  http.session.mockResolvedValue({ id: "person", name: "Dev", username: "dev" });
  http.post.mockImplementation(() => new Promise((resolve) => { respond = resolve; }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["budget", "2026-08"], before);
  render(
    <QueryClientProvider client={client}>
      <SessionProvider>
        <UndoProvider>
          <MoveMoneyForm category={rent} categories={beforeGroup.categories} month="2026-08" onDone={vi.fn()} />
        </UndoProvider>
      </SessionProvider>
    </QueryClientProvider>,
  );
  await screen.findByLabelText(/^Amount/);
  fireEvent.change(screen.getByLabelText(/^Amount/), { target: { value: "500" } });
  fireEvent.click(screen.getByRole("button", { name: "Reallocate" }));
  await screen.findByRole("button", { name: "Reallocating…" });

  expect(client.getQueryData(["budget", "2026-08"])).toEqual(before);
  expect(http.post).toHaveBeenCalledWith("/api/v1/budget/move",
    { month: "2026-08", fromCategoryId: "Rent", toCategoryId: "Food", amountCents: 500_00 });

  if (!respond) throw new Error("The move request did not start");
  await act(async () => respond?.(after));
  expect(client.getQueryData(["budget", "2026-08"])).toEqual(after);
});

// The rest of the app calls this source Ready to Assign; "Unallocated cash" read as a second pot.
test("an overspent category with no donor draws from Ready to Assign by that name", async () => {
  http.session.mockResolvedValue({ id: "person", name: "Dev", username: "dev" });
  const overspent = category("Rent", -500_00);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SessionProvider>
        <UndoProvider>
          <MoveMoneyForm category={overspent} categories={[overspent]} month="2026-08" onDone={vi.fn()} />
        </UndoProvider>
      </SessionProvider>
    </QueryClientProvider>,
  );
  expect((await screen.findByLabelText("From")).textContent).toContain("Ready to Assign");
});
