/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { BudgetPlan } from "@/api/budget";
import {
  FIRSTRUN_DISMISSED_STORAGE,
  FIRSTRUN_DONE_STORAGE,
  FirstRunBar,
} from "@/components/shell/FirstRunBar";
import { STARTER_PLAN } from "@/lib/starterPlan";
import { expectNoSeriousAxeViolations } from "./accessibility";

const state = vi.hoisted(() => ({
  connected: true,
  accountsLoading: false,
  accountsFetching: false,
  accountsError: false,
  accounts: [] as { id: string; sortOrder: number }[],
  categories: [] as { id: string; name: string; groupId: string | null; sortOrder: number }[],
  groups: [] as { id: string; name: string; sortOrder: number }[],
  plan: null as BudgetPlan | null,
  planError: false,
  createdGroups: [] as { name: string; isIncome: boolean; sortOrder: number }[],
  createdCategories: [] as { name: string; groupId: string; sortOrder: number }[],
  failGroupCreate: null as string | null,
  categoryGate: null as Promise<void> | null,
  refetchGate: null as Promise<void> | null,
  refetched: [] as string[],
}));

function refetch(name: string) {
  return async () => {
    state.refetched.push(name);
    if (state.refetchGate) await state.refetchGate;
  };
}

vi.mock("@/hooks/useSession", () => ({
  useSignedIn: () => state.connected,
}));
vi.mock("@/api/householdToday", () => ({
  useHouseholdToday: () => ({ today: "2026-08-15", month: "2026-08", data: { period: { month: "2026-08", startDate: "2026-08-01", endDate: "2026-08-31", cycleEnd: "2026-08-31" } }, isError: false }),
}));


vi.mock("@/api/accounts", () => ({
  useAccounts: () => ({
    data: state.accountsError ? undefined : state.accounts,
    isLoading: state.accountsLoading,
    isFetching: state.accountsFetching,
    isError: state.accountsError,
    refetch: refetch("accounts"),
  }),
}));

// The create mocks land new rows in query state like real cache invalidation,
// so tests can see the bar after a partial run.
vi.mock("@/api/categories", () => ({
  useCategories: () => ({
    data: state.categories,
    isLoading: false,
    isFetching: false,
    isError: false,
    refetch: refetch("categories"),
  }),
  useCategoryGroups: () => ({
    data: state.groups,
    isLoading: false,
    isFetching: false,
    isError: false,
    refetch: refetch("groups"),
  }),
  useCreateCategoryGroup: () => ({
    mutateAsync: async (vars: { name: string; isIncome: boolean; sortOrder: number }) => {
      if (state.failGroupCreate === vars.name) throw new Error("Category group rejected");
      state.createdGroups.push(vars);
      const group = { id: `group-${state.createdGroups.length}`, name: vars.name, sortOrder: vars.sortOrder };
      state.groups = [...state.groups, group];
      return { group };
    },
  }),
  useCreateCategory: () => ({
    mutateAsync: async (vars: { name: string; groupId: string; sortOrder: number }) => {
      if (state.categoryGate) await state.categoryGate;
      state.createdCategories.push(vars);
      const category = { id: `cat-${state.createdCategories.length}`, ...vars };
      state.categories = [...state.categories, category];
      return { category };
    },
  }),
}));

vi.mock("@/api/budget", () => ({
  useBudgetPlan: () => ({
    data: state.planError ? undefined : state.plan,
    isLoading: false,
    isFetching: false,
    isError: state.planError,
    refetch: refetch("plan"),
  }),
}));

const AUGUST: BudgetPlan["period"] = { startDate: "2026-08-01", endDate: "2026-08-31", elapsedDays: 15, totalDays: 31 };

function emptyPlan(): BudgetPlan {
  return { month: "2026-08", period: AUGUST, readyToAssign: 0, readyToAssignParts: { cashCents: 0, availableCents: 0, creditOverspentCents: 0 }, targetsNeededCents: 0, underfundedCents: 0, groups: [], totals: { assignedCents: 0, activityCents: 0, spendingCents: 0, monthLeftCents: 0, availableCents: 0 } };
}

function rentCategory() {
  return { id: "rent", name: "Rent", groupId: "group-1", sortOrder: 0 };
}

/** A card-only workspace after the plan was read once: the payment envelope is
 *  stored in categories and looks user-made; only the plan projection flags it. */
function cardOnlyPlan(readyToAssign: number): BudgetPlan {
  return {
    month: "2026-08",
    period: AUGUST,
    readyToAssign,
    readyToAssignParts: { cashCents: readyToAssign, availableCents: 0, creditOverspentCents: 0 },
    targetsNeededCents: 0,
    underfundedCents: 0,
    totals: { assignedCents: 0, activityCents: 0, spendingCents: 0, monthLeftCents: 0, availableCents: 0 },
    groups: [{
      groupId: "cards",
      groupName: "Credit card payments",
      totals: { assignedCents: 0, activityCents: 0, spendingCents: 0, monthLeftCents: 0, availableCents: 0 },
      categories: [{
        categoryId: "icici",
        categoryName: "ICICI Card",
        assignedCents: 0,
        activityCents: 0,
        availableCents: 0,
        spendingCents: 0,
        monthLeftCents: 0,
        upcomingCents: 0,
        isCreditCardPayment: true, cashOverspentCents: 0, creditOverspentCents: 0, target: null, targetProgress: null, status: "empty",
      }],
    }],
  };
}

function fundedPlan(readyToAssign: number, assignedCents: number): BudgetPlan {
  return {
    month: "2026-08",
    period: AUGUST,
    readyToAssign,
    readyToAssignParts: { cashCents: readyToAssign, availableCents: 0, creditOverspentCents: 0 },
    targetsNeededCents: 0,
    underfundedCents: 0,
    totals: { assignedCents, activityCents: 0, spendingCents: 0, monthLeftCents: assignedCents, availableCents: assignedCents },
    groups: [{
      groupId: "group-1",
      groupName: "Home & Bills",
      totals: { assignedCents, activityCents: 0, spendingCents: 0, monthLeftCents: assignedCents, availableCents: assignedCents },
      categories: [{
        categoryId: "rent",
        categoryName: "Rent",
        assignedCents,
        activityCents: 0,
        availableCents: assignedCents,
        spendingCents: 0,
        monthLeftCents: assignedCents,
        upcomingCents: 0,
        isCreditCardPayment: false, cashOverspentCents: 0, creditOverspentCents: 0, target: null, targetProgress: null, status: "empty",
      }],
    }],
  };
}

// This runner has no localStorage (Node's global shadows jsdom's), the case the
// component's try/catch covers. Install an in-memory one only where dismissal is observed.
function memoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => [...store.keys()][index] ?? null,
    removeItem: (key: string) => void store.delete(key),
    setItem: (key: string, value: string) => void store.set(key, String(value)),
  };
}

function installStorage(storage: Storage | undefined): void {
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    writable: true,
    value: storage,
  });
}

function renderBar(path = "/accounts") {
  const onOpenAddAccount = vi.fn();
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <FirstRunBar onOpenAddAccount={onOpenAddAccount} />
    </MemoryRouter>,
  );
  return { ...view, onOpenAddAccount };
}

beforeEach(() => {
  state.connected = true;
  state.accountsLoading = false;
  state.accountsFetching = false;
  state.accountsError = false;
  state.accounts = [];
  state.categories = [];
  state.groups = [];
  state.plan = emptyPlan();
  state.planError = false;
  state.createdGroups = [];
  state.createdCategories = [];
  state.failGroupCreate = null;
  state.categoryGate = null;
  state.refetchGate = null;
  state.refetched = [];
  installStorage(memoryStorage());
});

afterEach(cleanup);

describe("first-run bar step derivation", () => {
  test("step 1 asks for an account and opens the add-account dialog", async () => {
    const { container, onOpenAddAccount } = renderBar();

    expect(screen.getByText("Step 1 of 3")).toBeDefined();
    expect(screen.getByRole("heading", { name: "Add your accounts" })).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Add account" }));
    expect(onOpenAddAccount).toHaveBeenCalledTimes(1);

    await expectNoSeriousAxeViolations(container);
  });

  test("step 2 offers the starter plan once an account exists", async () => {
    state.accounts = [{ id: "hdfc", sortOrder: 0 }];
    const { container } = renderBar();

    expect(screen.getByText("Step 2 of 3")).toBeDefined();
    expect(screen.getByRole("heading", { name: "Assign money to categories" })).toBeDefined();
    expect(screen.getByText("First add categories. Start from a standard set. Rename or delete them later.")).toBeDefined();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use a starter plan" }));
    });

    expect(state.createdGroups.map((g) => g.name)).toEqual([
      "Home & Bills", "Daily Living", "Lifestyle", "Savings & Goals",
    ]);
    expect(state.createdCategories).toHaveLength(STARTER_PLAN.flatMap((g) => g.categories).length);

    await expectNoSeriousAxeViolations(container);
  });

  // A partial run leaves categories behind; categories.length > 0 alone would
  // advance to step 3 and strand the user with half a plan.
  test("a starter plan that failed part-way keeps step 2, its error and the retry", async () => {
    state.accounts = [{ id: "hdfc", sortOrder: 0 }];
    state.failGroupCreate = "Lifestyle";
    renderBar();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use a starter plan" }));
    });

    expect(state.createdGroups.map((g) => g.name)).toEqual(["Home & Bills", "Daily Living"]);
    expect(state.categories).toHaveLength(7);

    expect(screen.getByRole("alert").textContent).toContain("Category group rejected");
    expect(screen.getByText("Step 2 of 3")).toBeDefined();
    expect(screen.getByRole("button", { name: "Use a starter plan" })).toBeDefined();

    // Retrying completes the plan without duplicates and success clears the error.
    state.failGroupCreate = null;
    state.plan = fundedPlan(25_000_00, 0);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use a starter plan" }));
    });
    expect(state.createdGroups.map((g) => g.name)).toEqual([
      "Home & Bills", "Daily Living", "Lifestyle", "Savings & Goals",
    ]);
    expect(state.createdCategories).toHaveLength(STARTER_PLAN.flatMap((g) => g.categories).length);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Step 2 of 3")).toBeDefined();
    expect(screen.getByText("Enter an amount in the Assigned column.")).toBeDefined();
  });

  // Each create refetches the plan; the first new category used to flip the bar
  // to step 3 while the rest were still being sent.
  test("the starter plan keeps its busy state until every category exists", async () => {
    state.accounts = [{ id: "hdfc", sortOrder: 0 }];
    let release = () => {};
    state.categoryGate = new Promise<void>((resolve) => { release = resolve; });
    const { rerender } = renderBar();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use a starter plan" }));
    });
    // Mid-run the plan already holds a category and a query is refetching.
    state.plan = fundedPlan(25_000_00, 0);
    state.accountsFetching = true;
    rerender(<MemoryRouter initialEntries={["/accounts"]}><FirstRunBar onOpenAddAccount={vi.fn()} /></MemoryRouter>);

    expect(screen.getByText("Step 2 of 3")).toBeDefined();
    const busy = screen.getByRole("button", { name: "Creating categories…" });
    expect(busy.hasAttribute("disabled")).toBe(true);

    state.accountsFetching = false;
    await act(async () => {
      release();
      await state.categoryGate;
    });
    expect(state.createdCategories).toHaveLength(STARTER_PLAN.flatMap((g) => g.categories).length);
    expect(screen.getByText("Step 2 of 3")).toBeDefined();
    expect(screen.getByText("Enter an amount in the Assigned column.")).toBeDefined();
  });

  // On slow 3G the busy state ended before the reads held the new rows, so the
  // Plan list showed "No categories yet" with no button for up to 30 s.
  test("the starter plan stays busy until the reads hold the new categories", async () => {
    state.accounts = [{ id: "hdfc", sortOrder: 0 }];
    let release = () => {};
    state.refetchGate = new Promise<void>((resolve) => { release = resolve; });
    renderBar("/budget");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use a starter plan" }));
    });
    expect(state.createdCategories).toHaveLength(STARTER_PLAN.flatMap((g) => g.categories).length);
    expect([...state.refetched].sort()).toEqual(["accounts", "categories", "groups", "plan"]);
    expect(screen.getByRole("button", { name: "Creating categories…" }).hasAttribute("disabled")).toBe(true);

    state.plan = fundedPlan(25_000_00, 0);
    await act(async () => {
      release();
      await state.refetchGate;
    });
    expect(screen.queryByRole("button", { name: "Creating categories…" })).toBeNull();
    expect(screen.getByText("Enter an amount in the Assigned column.")).toBeDefined();
  });

  // Overview First steps call this step 2; the bar said "Step 3 of 3".
  test("step 2 asks for assignments while money is still unassigned", async () => {
    state.accounts = [{ id: "hdfc", sortOrder: 0 }];
    state.categories = [rentCategory()];
    state.plan = fundedPlan(25_000_00, 0);
    const { container } = renderBar();

    expect(screen.getByText("Step 2 of 3")).toBeDefined();
    expect(screen.queryByText("Step 3 of 3")).toBeNull();
    expect(screen.getByRole("heading", { name: "Assign money to categories" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Open Plan" }).getAttribute("href")).toBe("/budget");

    await expectNoSeriousAxeViolations(container);
  });

  test("the assign step shows no Open Plan link on Plan itself", () => {
    state.accounts = [{ id: "hdfc", sortOrder: 0 }];
    state.categories = [rentCategory()];
    state.plan = fundedPlan(25_000_00, 0);
    renderBar("/budget");

    expect(screen.getByText("Enter an amount in the Assigned column.")).toBeDefined();
    expect(screen.queryByRole("link", { name: "Open Plan" })).toBeNull();
  });

  test("established household with funded envelopes and unallocated cash is already set up", () => {
    state.accounts = [{ id: "hdfc", sortOrder: 0 }];
    state.categories = [rentCategory()];
    state.plan = fundedPlan(86_279_00, 25_000_00);
    const { container } = renderBar();
    expect(container.textContent).toBe("");
    expect(window.localStorage.getItem(FIRSTRUN_DONE_STORAGE)).toBe("1");
  });

  test("renders nothing once every step is satisfied", () => {
    state.accounts = [{ id: "hdfc", sortOrder: 0 }];
    state.categories = [rentCategory()];
    state.plan = fundedPlan(0, 25_000_00);
    const { container } = renderBar();
    expect(container.textContent).toBe("");
  });

  // A zero-balance or off-budget first account has nothing to assign, so onboarding must still complete.
  test("zero ready-to-assign completes step 3 even with nothing assigned", () => {
    state.accounts = [{ id: "hdfc", sortOrder: 0 }];
    state.categories = [rentCategory()];
    state.plan = fundedPlan(0, 0);
    const { container } = renderBar();
    expect(container.textContent).toBe("");
  });

  // Adding only a card then reading the plan stores a category named after it;
  // counting it skips step 2, and the card's negative Ready to assign would latch onboarding off.
  test("a materialised card-payment envelope does not count as setting up categories", () => {
    state.accounts = [{ id: "icici", sortOrder: 0 }];
    state.categories = [{ id: "icici", name: "ICICI Card", groupId: "cards", sortOrder: 0 }];
    state.groups = [{ id: "cards", name: "Credit card payments", sortOrder: 1_000_000 }];
    state.plan = cardOnlyPlan(-5_000_00);

    renderBar();
    expect(screen.getByText("Step 2 of 3")).toBeDefined();
    expect(screen.getByRole("button", { name: "Use a starter plan" })).toBeDefined();
  });
});

// Derived completion resets monthly, so without a latch an established user sees the bar again.
describe("first-run completion latch", () => {
  function completedWorkspace(): void {
    state.accounts = [{ id: "hdfc", sortOrder: 0 }];
    state.categories = [rentCategory()];
    state.plan = fundedPlan(0, 25_000_00);
  }

  test("records completion the first time all three steps derive complete", () => {
    completedWorkspace();
    renderBar();
    expect(window.localStorage.getItem(FIRSTRUN_DONE_STORAGE)).toBe("1");
  });

  test("does not return when a new month resets every assignment", () => {
    completedWorkspace();
    const { rerender, container } = renderBar();

    state.plan = fundedPlan(0, 0);
    rerender(<MemoryRouter initialEntries={["/accounts"]}><FirstRunBar onOpenAddAccount={vi.fn()} /></MemoryRouter>);
    expect(container.textContent).toBe("");
  });

  test("does not return when Ready to assign goes positive again after payday", () => {
    completedWorkspace();
    const { rerender, container } = renderBar();

    state.plan = fundedPlan(80_000_00, 25_000_00);
    rerender(<MemoryRouter initialEntries={["/accounts"]}><FirstRunBar onOpenAddAccount={vi.fn()} /></MemoryRouter>);
    expect(container.textContent).toBe("");
  });

  test("stays gone on a later mount, even back at step 1", () => {
    window.localStorage.setItem(FIRSTRUN_DONE_STORAGE, "1");
    const { container } = renderBar();
    expect(container.textContent).toBe("");
  });
});

describe("first-run bar suppression", () => {
  test("renders nothing when disconnected", () => {
    state.connected = false;
    const { container } = renderBar();
    expect(container.textContent).toBe("");
  });

  test("renders nothing while a required query is loading", () => {
    state.accountsLoading = true;
    const { container } = renderBar();
    expect(container.textContent).toBe("");
  });

  // A refetch serves the previous, possibly empty, arrays with isLoading false;
  // acting on them would duplicate the starter plan and flash step 1.
  test("renders nothing while a required query is refetching over a stale cache", () => {
    state.accountsFetching = true;
    const { container } = renderBar();
    expect(container.textContent).toBe("");
  });

  test("renders nothing when a required query failed, rather than claiming there is no data", () => {
    state.accountsError = true;
    const { container } = renderBar();
    expect(container.textContent).toBe("");
  });

  test("Not now hides the bar and records the dismissal", () => {
    const { container } = renderBar();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(container.textContent).toBe("");
    expect(window.localStorage.getItem(FIRSTRUN_DISMISSED_STORAGE)).toBe("1");
  });

  test("stays dismissed on the next mount", () => {
    window.localStorage.setItem(FIRSTRUN_DISMISSED_STORAGE, "1");
    const { container } = renderBar();
    expect(container.textContent).toBe("");
  });

  test("survives unavailable localStorage", () => {
    installStorage(undefined);
    renderBar();
    expect(screen.getByText("Step 1 of 3")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByText("Step 1 of 3")).toBeNull();
  });
});


test.each(["/accounts", "/budget"])("setup is reachable on %s", (path) => {
  renderBar(path);
  expect(screen.getByRole("button", { name: "Add account" })).toBeTruthy();
});
