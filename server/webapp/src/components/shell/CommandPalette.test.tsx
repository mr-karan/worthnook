/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeAll, expect, test, vi } from "vitest";

import { CommandPalette } from "./CommandPalette";

// jsdom lays nothing out, so the command list cannot scroll the selected row.
beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
  // cmdk observes the list's size; jsdom has no layout to observe.
  class StillObserver { observe() {} unobserve() {} disconnect() {} }
  window.ResizeObserver = StillObserver;
});
afterEach(cleanup);

function Location() {
  const { pathname, search } = useLocation();
  return <output data-testid="location">{pathname}{search}</output>;
}

function mount(onLog = vi.fn(), onShortcuts = vi.fn()) {
  render(
    <MemoryRouter initialEntries={["/settings"]}>
      <CommandPalette open onOpenChange={() => {}} onLog={onLog} onShortcuts={onShortcuts} />
      <Routes><Route path="*" element={<Location />} /></Routes>
    </MemoryRouter>,
  );
  return { onLog, onShortcuts };
}

test("Enter runs a transaction search for text that matches no page", () => {
  mount();
  const input = screen.getByPlaceholderText("Search transactions or jump to a page");
  fireEvent.change(input, { target: { value: "coffee" } });
  expect(screen.getByRole("option", { name: /Search transactions for “coffee”/ })).toBeTruthy();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.getByTestId("location").textContent).toBe("/transactions?q=coffee");
});

test("text that also names a page keeps both the page and the search as options", () => {
  mount();
  const input = screen.getByPlaceholderText("Search transactions or jump to a page");
  fireEvent.change(input, { target: { value: "Plan" } });
  expect(screen.getByRole("option", { name: "Plan" })).toBeTruthy();
  expect(screen.getByRole("option", { name: /Search transactions for “Plan”/ })).toBeTruthy();
});

test("a closed palette exposes no heading or search control", () => {
  const view = render(<MemoryRouter>
    <CommandPalette open={false} onOpenChange={() => {}} onLog={() => {}} onShortcuts={() => {}} />
  </MemoryRouter>);
  expect(screen.queryByRole("heading")).toBeNull();
  expect(screen.queryByRole("combobox")).toBeNull();
  view.rerender(<MemoryRouter>
    <CommandPalette open onOpenChange={() => {}} onLog={() => {}} onShortcuts={() => {}} />
  </MemoryRouter>);
  const dialog = screen.getByRole("dialog");
  const heading = screen.getByRole("heading");
  expect(dialog.contains(heading)).toBe(true);
  expect(dialog.getAttribute("aria-labelledby")).toBe(heading.id);
});

test.each([
  ["Summary", "Overview", "/overview"],
  ["Payees", "Rules", "/rules"],
])("the visible %s tab name finds its parent destination", (query, name, route) => {
  mount();
  fireEvent.change(screen.getByPlaceholderText("Search transactions or jump to a page"), { target: { value: query } });
  fireEvent.click(screen.getByRole("option", { name }));
  expect(screen.getByTestId("location").textContent).toBe(route);
});

test("the palette reaches Settings and the shortcuts map", () => {
  const { onShortcuts } = mount();
  expect(screen.getByRole("option", { name: "Settings" })).toBeTruthy();
  fireEvent.click(screen.getByRole("option", { name: "Keyboard shortcuts" }));
  expect(onShortcuts).toHaveBeenCalledOnce();
});
