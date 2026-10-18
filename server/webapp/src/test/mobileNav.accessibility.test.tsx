/** @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { MobileTopBar } from "@/components/shell/MobileNav";
import { ThemeProvider } from "@/components/shell/ThemeProvider";
import { expectNoSeriousAxeViolations } from "./accessibility";

vi.mock("@/hooks/useSession", () => ({
  useSignedIn: () => true,
}));
vi.mock("@/components/shell/AccountMenu", () => ({ AccountMenu: () => null }));

vi.mock("@/api/accounts", () => ({
  useAccounts: () => ({
    data: [{
      id: "hdfc",
      name: "HDFC savings",
      kind: "savings",
      openingBalanceCents: 0,
      reconciledBalanceCents: null,
      reconciledAt: null,
      balanceCents: 12_480_00,
      onBudget: true,
      archived: false,
      sortOrder: 1,
    }],
    isLoading: false,
    isFetching: false,
    isError: false,
  }),
}));

// The footer's user chip and theme toggle are not under test; their data sources are stubbed.
vi.mock("@/api/users", () => ({
  useUsers: () => ({ data: [], isLoading: false, isError: false }),
}));

// jsdom lacks the top layer; the Sheet primitive drives showModal/close from `open`.
beforeAll(() => {
  if (typeof HTMLDialogElement.prototype.showModal !== "function") {
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    };
  }
});

// This runner has no localStorage (Node's global shadows jsdom's) and the drawer footer persists preferences through it.
beforeEach(() => {
  const store = new Map<string, string>();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    writable: true,
    value: {
      get length() {
        return store.size;
      },
      clear: () => store.clear(),
      getItem: (key: string) => store.get(key) ?? null,
      key: (index: number) => [...store.keys()][index] ?? null,
      removeItem: (key: string) => void store.delete(key),
      setItem: (key: string, value: string) => void store.set(key, String(value)),
    } satisfies Storage,
  });
});

afterEach(cleanup);

function openDrawer(onOpenAddAccount = vi.fn()) {
  const client = new QueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <ThemeProvider><MemoryRouter>
        <MobileTopBar onOpenAddAccount={onOpenAddAccount} onOpenPalette={vi.fn()} onOpenQuickAdd={vi.fn()} onOpenAssistant={vi.fn()} />
      </MemoryRouter></ThemeProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Open workspace menu" }));
  return { ...view, onOpenAddAccount };
}

describe("mobile accounts drawer", () => {
  // AddAccountDialog was desktop-only once an account existed or the bar was dismissed, leaving phones no way to add one.
  test("offers Add account in the accounts section and opens the dialog", () => {
    const { onOpenAddAccount } = openDrawer();

    expect(screen.getByText("HDFC savings")).toBeTruthy();
    const add = screen.getByRole("button", { name: "Add account" });
    expect(add.closest("section")?.getAttribute("aria-labelledby")).toBe("mobile-nav-accounts");

    fireEvent.click(add);
    expect(onOpenAddAccount).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Add account" })).toBeNull();
  });

  test("has no serious or critical axe violations with the drawer open", async () => {
    const { container } = openDrawer();
    await expectNoSeriousAxeViolations(container);
  });
});
