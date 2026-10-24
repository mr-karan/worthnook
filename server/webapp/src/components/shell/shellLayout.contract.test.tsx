/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, test, vi } from "vitest";

import { PageHeader } from "../PageHeader";
import { SideRail } from "./SideRail";
import { TopBar } from "./TopBar";
import { ThemeProvider } from "./ThemeProvider";

vi.mock("@/api/standing", () => ({ useStanding: () => ({ data: undefined }) }));

vi.mock("@/hooks/useSession", () => ({
  useSignedIn: () => true,
}));
vi.mock("@/api/accounts", () => ({
  useAccounts: () => ({ data: [], isLoading: false }),
}));
vi.mock("@/components/shell/AccountMenu", () => ({ AccountMenu: () => <span>Person 1</span> }));

afterEach(cleanup);

test("a workflow with several views shows its title with the tabs and actions on the same row", () => {
  const { container, rerender } = render(
    <MemoryRouter initialEntries={["/insights"]}>
      <PageHeader title="Overview" workflow="overview" actions={<button>Accounts</button>} />
    </MemoryRouter>,
  );
  const header = container.querySelector("header")!;
  const heading = header.querySelector("h1")!;
  expect(heading.textContent).toBe("Overview");
  expect(heading.className).not.toContain("sr-only");
  const nav = within(header).getByRole("navigation", { name: "overview views" });
  const row = [...header.children];
  expect(row).toHaveLength(3);
  expect(row[0]).toBe(heading);
  expect(row[1]?.contains(nav)).toBe(true);
  expect(row[2]?.textContent).toBe("Accounts");
  expect(within(nav).getByRole("link", { name: "Insights" }).getAttribute("aria-current")).toBe("page");
  expect(within(nav).getByRole("link", { name: "Summary" }).getAttribute("aria-current")).toBeNull();
  rerender(<MemoryRouter initialEntries={["/insights"]}><PageHeader title="Overview" workflow="overview" /></MemoryRouter>);
  expect(screen.queryByRole("button", { name: "Accounts" })).toBeNull();
});

test("Rules has its own title and no tab row", () => {
  const { container } = render(
    <MemoryRouter initialEntries={["/rules"]}>
      <PageHeader title="Rules" />
    </MemoryRouter>,
  );
  expect(container.querySelector("header h1")?.textContent).toBe("Rules");
  expect(screen.queryByRole("navigation")).toBeNull();
});

test("a workflow with one view shows its title and no tab row", () => {
  const { container } = render(
    <MemoryRouter initialEntries={["/transactions"]}>
      <PageHeader title="Activity" workflow="activity" />
    </MemoryRouter>,
  );
  const heading = container.querySelector("header h1")!;
  expect(heading.textContent).toBe("Activity");
  expect(heading.className).not.toContain("sr-only");
  expect(screen.queryByRole("navigation", { name: "activity views" })).toBeNull();
});

test("desktop chrome has one labelled creation action and a user-controlled accounts disclosure", () => {
  const onOpenQuickAdd = vi.fn();
  const { container } = render(
    <ThemeProvider><MemoryRouter initialEntries={["/overview"]}>
      <SideRail onOpenAddAccount={vi.fn()} />
      <TopBar onOpenPalette={vi.fn()} onOpenQuickAdd={onOpenQuickAdd} assistantOpen={false} onToggleAssistant={vi.fn()} />
    </MemoryRouter></ThemeProvider>,
  );
  const bar = container.querySelector("header")!;
  fireEvent.click(within(bar).getByRole("button", { name: "Log expense" }));
  expect(onOpenQuickAdd).toHaveBeenCalledOnce();
  expect(within(bar).getByRole("button", { name: /Search Worthnook/ }).textContent).toContain("⌘K");
  expect(within(container.querySelector("aside")!).queryByRole("button", { name: "Log expense" })).toBeNull();
  const balances = screen.getByRole("button", { name: "Balances" });
  expect(balances.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(balances);
  expect(balances.getAttribute("aria-expanded")).toBe("true");
});
