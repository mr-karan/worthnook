/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { Goal, SweepPreview } from "@/api/goals";
import { SessionProvider } from "@/hooks/useSession";
import type { User } from "@/lib/types";
import { expectNoSeriousAxeViolations } from "@/test/accessibility";
import { UndoProvider } from "@/undo/UndoProvider";
import { GoalsPage } from "./GoalsPage";

const boundary = vi.hoisted(() => ({
  get: vi.fn<(path: string) => Promise<unknown>>(),
  post: vi.fn<(path: string, body: unknown) => Promise<unknown>>(),
  session: vi.fn<() => Promise<User | null>>(),
}));
vi.mock("@/lib/api", async (original) => {
  const api = await original<typeof import("@/lib/api")>();
  return { ...api, api: { ...api.api, get: boundary.get, post: boundary.post }, authApi: { ...api.authApi, session: boundary.session } };
});

const goals: Goal[] = [
  { categoryId: "ef", categoryName: "Emergency Fund", groupName: "Savings & Goals", goalCents: 8_00_000_00, savedCents: 1_26_085_00,
    remainingCents: 6_73_915_00, dueDate: "2028-12-01", assignedCents: 27_000_00, neededCents: 25_000_00, toGoCents: 0, status: "on_track" },
  { categoryId: "travel", categoryName: "Travel Fund", groupName: "Savings & Goals", goalCents: 4_00_000_00, savedCents: 0,
    remainingCents: 4_00_000_00, dueDate: "2027-03-01", assignedCents: 0, neededCents: 66_666_67, toGoCents: 66_666_67, status: "behind" },
];

const preview: SweepPreview = {
  month: "2026-10", toCategoryId: "travel", totalCents: 700_00,
  moves: [
    { categoryId: "food", categoryName: "Food", amountCents: 200_00 },
    { categoryId: "fun", categoryName: "Fun", amountCents: 500_00 },
  ],
};

beforeEach(() => {
  boundary.session.mockResolvedValue({ id: "dev", name: "Dev", username: "dev" });
  boundary.get.mockImplementation((path) => {
    const url = new URL(path, "https://worthnook.invalid");
    if (url.pathname === "/api/v1/budget/goals") return Promise.resolve({ month: "2026-10", goals });
    if (url.pathname === "/api/v1/budget/sweep") return Promise.resolve({ ...preview, toCategoryId: url.searchParams.get("toCategoryId") });
    throw new Error(`Unexpected GET ${path}`);
  });
  boundary.post.mockResolvedValue({ moves: [preview.moves[1]], changes: [
    { categoryId: "fun", previousAssignedCents: 500_00, assignedCents: 0 },
    { categoryId: "travel", previousAssignedCents: 0, assignedCents: 500_00 },
  ] });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><SessionProvider><UndoProvider>
    <MemoryRouter initialEntries={["/goals?month=2026-10"]}><GoalsPage /></MemoryRouter>
  </UndoProvider></SessionProvider></QueryClientProvider>);
}

test("a goal that needs money reads as a warning with the server's figures, not as overspending", async () => {
  const view = mount();
  const list = await screen.findByRole("list", { name: /^Goals for/ });
  const travel = within(list).getByRole("listitem", { name: "Travel Fund" });
  const status = travel.querySelector("[data-slot=goal-status]");
  expect(status?.textContent).toBe("₹66,666.67 more needed");
  expect(status?.className).toContain("text-warning");
  expect(travel.innerHTML).not.toContain("money-out");
  expect(within(travel).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("0");
  expect(travel.textContent).toContain("of ₹4,00,000.00");
  expect(travel.textContent).toContain("Due 1 Mar 2027");

  const ef = within(list).getByRole("listitem", { name: "Emergency Fund" });
  expect(within(ef).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("16");
  expect(ef.querySelector("[data-slot=goal-status]")?.textContent).toBe("On track");
  await expectNoSeriousAxeViolations(view.container);
});

test("the sweep previews every move into the first goal that needs money and sends only the kept ones", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: /Sweep leftovers/ }));
  const dialog = await screen.findByRole("dialog");
  expect((within(dialog).getByRole("combobox") as HTMLSelectElement).value).toBe("travel");
  const moves = await within(dialog).findByRole("list", { name: "Moves" });
  expect(within(moves).getAllByRole("listitem").map((row) => row.textContent)).toEqual(["Food₹200.00", "Fun₹500.00"]);
  expect(within(dialog).getByRole("button", { name: "Move ₹700.00" })).toBeTruthy();

  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Move Food" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Move ₹500.00" }));
  await vi.waitFor(() => expect(boundary.post).toHaveBeenCalledWith("/api/v1/budget/sweep", {
    month: "2026-10", toCategoryId: "travel", categoryIds: ["fun"],
  }));
});
