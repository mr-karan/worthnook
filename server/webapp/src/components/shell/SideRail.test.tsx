/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Link, MemoryRouter } from "react-router";
import { afterEach, expect, test, vi } from "vitest";
import { SideRail } from "./SideRail";
import { ThemeProvider } from "./ThemeProvider";

vi.mock("@/api/accounts", () => ({ useAccounts: () => ({ data: [], isLoading: false }) }));
vi.mock("@/hooks/useSession", () => ({
  useSignedIn: () => true,
}));
vi.mock("@/hooks/useMediaQuery", () => ({ useMediaQuery: () => false }));
vi.mock("@/components/shell/AccountMenu", () => ({ AccountMenu: () => null }));
const originalScroll = Element.prototype.scrollIntoView;
afterEach(() => { cleanup(); vi.restoreAllMocks(); Element.prototype.scrollIntoView = originalScroll; });

test("changing workflow does not expand or scroll the sidebar", () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  render(<ThemeProvider><MemoryRouter initialEntries={["/overview"]}>
    <SideRail onOpenAddAccount={() => {}} />
    <Link to="/rules">Visit rules</Link><Link to="/accounts">Visit accounts</Link>
  </MemoryRouter></ThemeProvider>);
  const nav = screen.getByRole("navigation", { name: "Workspace" });
  const before = nav.textContent;
  const primary = within(nav).getByRole("group", { name: "Money workflow" });
  expect(within(primary).getAllByRole("link")).toHaveLength(3);
  fireEvent.click(screen.getByRole("link", { name: "Visit rules" }));
  expect(nav.textContent).toBe(before);
  expect(within(nav).getByRole("link", { name: "Rules" }).getAttribute("aria-current")).toBe("page");
  expect(within(primary).queryByRole("link", { current: "page" })).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "Visit accounts" }));
  expect(nav.textContent).toBe(before);
  expect([...nav.querySelectorAll("[data-slot=collapsible-trigger]")].map((trigger) => trigger.getAttribute("aria-expanded")))
    .toEqual(["false"]);
  expect(scroll).not.toHaveBeenCalled();
});

// Creation belongs to the one labelled top-bar action; a second filled call here would be the "competing shell" the redesign removed.
test("the rail carries navigation only, with account drill-down disclosed", () => {
  render(<ThemeProvider><MemoryRouter initialEntries={["/overview"]}><SideRail onOpenAddAccount={() => {}} /></MemoryRouter></ThemeProvider>);
  expect(screen.queryByRole("button", { name: /log expense/i })).toBeNull();
  const balances = screen.getByRole("button", { name: "Balances" });
  expect(balances.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("button", { name: "Add account" })).toBeNull();
  fireEvent.click(balances);
  expect(screen.getByRole("button", { name: "Add account" })).toBeTruthy();
});
