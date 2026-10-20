/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { FilterControls, type FilterControlsProps } from "./FilterControls";

afterEach(cleanup);

function isChecked(element: HTMLElement): boolean {
  return element.getAttribute("aria-checked") === "true";
}

/** The overlays restore focus asynchronously, so flush a dismissal before asserting focus. */
async function dismiss(run: () => void) {
  await act(async () => { run(); });
}

const payees = Array.from({ length: 12 }, (_, i) => ({ id: `Payee ${i}`, label: `Payee ${i}` }));

function props(overrides: Partial<FilterControlsProps> = {}): FilterControlsProps {
  return {
    rangeKey: "month", customStart: "", customEnd: "",
    accountIds: [], categoryIds: [], payeeNames: [], tagIds: [], statuses: [], types: [],
    moneyFlow: "all", uncategorizedOnly: false, search: "",
    accounts: [{ id: "checking", label: "Everyday checking" }, { id: "card", label: "Card" }],
    categoryGroups: [
      { group: "Needs", categories: [{ id: "groceries", name: "Groceries" }] },
      { group: "Wants", categories: [{ id: "travel", name: "Travel" }] },
    ],
    payees,
    tags: [{ id: "expensed", label: "To be expensed" }],
    showAccount: true, uncategorizedCount: 0, layout: "bar",
    onRange: vi.fn(), onCustom: vi.fn(), onAccounts: vi.fn(), onCategories: vi.fn(), onPayees: vi.fn(),
    onTags: vi.fn(), onStatuses: vi.fn(), onTypes: vi.fn(), onMoneyFlow: vi.fn(),
    onToggleUncategorized: vi.fn(), onSearch: vi.fn(), onClearCriteria: vi.fn(),
    ...overrides,
  };
}

function openPicker(view: ReturnType<typeof render>) {
  const trigger = view.getByRole("button", { name: /^Filter\b/ });
  fireEvent.click(trigger);
  return trigger;
}

describe("Activity filter toolbar", () => {
  test("leads with search and keeps period as a compact labelled control", () => {
    const view = render(<FilterControls {...props()} />);
    view.getByRole("searchbox", { name: "Search transactions" });
    view.getByRole("button", { name: "Period: This month" });
    view.getByRole("button", { name: /^Filter\b/ });
    expect(view.queryByRole("button", { name: /^Group by/ })).toBeNull();
    expect(view.queryByText("Group by")).toBeNull();
  });

  test("the picker lists each criterion with its current value, then its choices in the same panel", () => {
    const view = render(<FilterControls {...props({ categoryIds: ["groceries"] })} />);
    const trigger = openPicker(view);
    expect(trigger.textContent).toContain("1");
    const picker = view.getByRole("group", { name: "Filters" });
    for (const name of ["Account: Any", "Category: Groceries", "Payee: Any", "Tag: Any", "Status: Any", "Type: Any", "Money flow: Any"]) {
      within(picker).getByRole("button", { name });
    }
    expect(document.activeElement).toBe(within(picker).getByRole("button", { name: "Account: Any" }));
    expect(picker.querySelector("details, select")).toBeNull();

    fireEvent.click(within(picker).getByRole("button", { name: "Category: Groceries" }));
    const categories = view.getByRole("group", { name: "Category choices" });
    expect(isChecked(view.getByRole("checkbox", { name: /Groceries/ }))).toBe(true);
    expect(categories.textContent).toContain("Wants");
    expect(view.queryByRole("button", { name: "Account: Any" })).toBeNull();
  });

  test("checking, unchecking and clearing a multi-value criterion keeps the other values", () => {
    const onCategories = vi.fn();
    const view = render(<FilterControls {...props({ categoryIds: ["groceries"], onCategories })} />);
    openPicker(view);
    fireEvent.click(view.getByRole("button", { name: /^Category:/ }));
    const travel = view.getByRole("checkbox", { name: /Travel/ });
    travel.focus();
    fireEvent.click(travel);
    expect(onCategories).toHaveBeenLastCalledWith(["groceries", "travel"]);
    view.rerender(<FilterControls {...props({ categoryIds: ["groceries", "travel"], onCategories })} />);
    expect(document.activeElement).toBe(view.getByRole("checkbox", { name: /Travel/ }));
    fireEvent.click(view.getByRole("checkbox", { name: /Groceries/ }));
    expect(onCategories).toHaveBeenLastCalledWith(["travel"]);
    fireEvent.click(view.getByRole("button", { name: "Clear" }));
    expect(onCategories).toHaveBeenLastCalledWith([]);
  });

  test("long lists get an in-panel search that narrows the checkboxes", () => {
    const onPayees = vi.fn();
    const view = render(<FilterControls {...props({ onPayees })} />);
    openPicker(view);
    fireEvent.click(view.getByRole("button", { name: /^Payee:/ }));
    const search = view.getByRole("searchbox", { name: "Search payee" });
    expect(document.activeElement).toBe(search);
    expect(view.getAllByRole("checkbox")).toHaveLength(12);
    fireEvent.change(search, { target: { value: "payee 1" } });
    expect(view.getAllByRole("checkbox")).toHaveLength(3);
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(view.queryAllByRole("checkbox")).toHaveLength(0);
    expect(view.getByText(/No payee match/)).toBeTruthy();
    fireEvent.change(search, { target: { value: "Payee 7" } });
    fireEvent.click(view.getByRole("checkbox", { name: "Payee 7" }));
    expect(onPayees).toHaveBeenCalledWith(["Payee 7"]);
  });

  test("a payee search reaches the server, so names past the most-used page can be found", () => {
    const onPayeeSearch = vi.fn();
    const view = render(<FilterControls {...props({ payees: payees.slice(0, 2), onPayeeSearch })} />);
    openPicker(view);
    fireEvent.click(view.getByRole("button", { name: /^Payee:/ }));
    expect(onPayeeSearch).toHaveBeenLastCalledWith("");
    const search = view.getByRole("searchbox", { name: "Search payee" });
    fireEvent.change(search, { target: { value: "rare shop" } });
    expect(onPayeeSearch).toHaveBeenLastCalledWith("rare shop");
  });

  test("short lists show their choices directly, and Back returns focus to the dimension", () => {
    const view = render(<FilterControls {...props()} />);
    openPicker(view);
    fireEvent.click(view.getByRole("button", { name: /^Status:/ }));
    expect(view.queryByRole("searchbox", { name: /Search status/ })).toBeNull();
    const first = view.getByRole("checkbox", { name: "Uncleared" });
    expect(document.activeElement).toBe(first);
    fireEvent.click(view.getByRole("button", { name: "Back to all filters" }));
    const row = view.getByRole("button", { name: "Status: Any" });
    expect(document.activeElement).toBe(row);
  });

  test("a dimension with nothing to choose still keeps focus on its Back control", () => {
    const view = render(<FilterControls {...props({ tags: [] })} />);
    openPicker(view);
    fireEvent.click(view.getByRole("button", { name: "Tag: Any" }));
    expect(view.getByText("No tag in this result.")).toBeTruthy();
    expect(document.activeElement).toBe(view.getByRole("button", { name: "Back to all filters" }));
  });

  test("money flow is a single choice whose 'All money' clears the criterion", () => {
    const onMoneyFlow = vi.fn();
    const view = render(<FilterControls {...props({ moneyFlow: "spend", onMoneyFlow })} />);
    openPicker(view);
    fireEvent.click(view.getByRole("button", { name: "Money flow: Spending" }));
    expect(isChecked(view.getByRole("radio", { name: "Spending" }))).toBe(true);
    fireEvent.click(view.getByRole("radio", { name: "Money in" }));
    expect(onMoneyFlow).toHaveBeenLastCalledWith("in");
    fireEvent.click(view.getByRole("button", { name: "Clear" }));
    expect(onMoneyFlow).toHaveBeenLastCalledWith("all");
  });

  test("counts one per engaged criterion and clears them all in a single call", () => {
    const onClearCriteria = vi.fn();
    const view = render(<FilterControls {...props({ categoryIds: ["groceries", "travel"], statuses: ["cleared"], moneyFlow: "out", onClearCriteria })} />);
    const trigger = openPicker(view);
    expect(trigger.textContent).toContain("3");
    fireEvent.click(view.getByRole("button", { name: "Clear selections" }));
    expect(onClearCriteria).toHaveBeenCalledTimes(1);
  });

  test("hides the account dimension when the register is already scoped to one account", () => {
    const view = render(<FilterControls {...props({ showAccount: false, accountIds: ["checking"] })} />);
    const trigger = openPicker(view);
    expect(view.queryByRole("button", { name: /^Account:/ })).toBeNull();
    expect(trigger.textContent).not.toContain("1");
  });

  test("Escape closes the picker and returns focus to its trigger", async () => {
    const view = render(<FilterControls {...props()} />);
    const trigger = openPicker(view);
    view.getByRole("group", { name: "Filters" });
    await dismiss(() => fireEvent.keyDown(document, { key: "Escape" }));
    expect(view.queryByRole("group", { name: "Filters" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  test("period is a compact radio list; custom exposes both dates without leaving the panel", async () => {
    const onRange = vi.fn();
    const view = render(<FilterControls {...props({ onRange })} />);
    fireEvent.click(view.getByRole("button", { name: "Period: This month" }));
    expect(isChecked(view.getByRole("radio", { name: "This month" }))).toBe(true);
    await dismiss(() => fireEvent.click(view.getByRole("radio", { name: "Last month" })));
    expect(onRange).toHaveBeenCalledWith("last-month");
    expect(view.queryByRole("radiogroup", { name: "Period" })).toBeNull();

    const onCustom = vi.fn();
    view.rerender(<FilterControls {...props({ rangeKey: "custom", customStart: "2026-08-01", customEnd: "2026-08-15", onRange, onCustom })} />);
    fireEvent.click(view.getByRole("button", { name: "Period: 2026-08-01 → 2026-08-15" }));
    const start = view.getByLabelText("Start date");
    const end = view.getByLabelText("End date");
    expect(view.queryByRole("button", { name: /calendar/i })).toBeNull();
    expect(start.getAttribute("type")).toBe("date");
    expect(end.getAttribute("min")).toBe("2026-08-01");
    expect(start.getAttribute("max")).toBe("2026-08-15");
    fireEvent.change(end, { target: { value: "2026-07-31" } });
    expect(onCustom).not.toHaveBeenCalled();
    expect(view.getByText("On or after 2026-08-01.")).toBeTruthy();
    fireEvent.change(end, { target: { value: "2026-08-31" } });
    expect(onCustom).toHaveBeenLastCalledWith("end", "2026-08-31");
    fireEvent.change(start, { target: { value: "" } });
    expect(onCustom).toHaveBeenLastCalledWith("start", "");
  });

  test("the uncategorised shortcut is silent at zero but stays removable once engaged", () => {
    const view = render(<FilterControls {...props()} />);
    expect(view.queryByRole("button", { name: /uncategorised/i })).toBeNull();

    view.rerender(<FilterControls {...props({ uncategorizedCount: 3 })} />);
    const shortcut = view.getByRole("button", { name: "3 uncategorised" });
    expect(shortcut.querySelector("[data-slot=uncategorised-dot]")).not.toBeNull();
    expect(shortcut.getAttribute("aria-pressed")).toBe("false");

    view.rerender(<FilterControls {...props({ uncategorizedCount: 0, uncategorizedOnly: true })} />);
    const engaged = view.getByRole("button", { name: "Uncategorised" });
    expect(engaged.getAttribute("aria-pressed")).toBe("true");
    expect(engaged.querySelector("[data-slot=uncategorised-dot]")).toBeNull();
  });

  test("the phone layout keeps search in view and opens one sheet with flat chip rows and the same picker", async () => {
    const view = render(<FilterControls {...props({ layout: "mobile", rangeKey: "year", tagIds: ["expensed"] })} />);
    view.getByRole("searchbox", { name: "Search transactions" });
    const trigger = view.getByRole("button", { name: /^Filters/ });
    expect(trigger.textContent).toContain("2");
    fireEvent.click(trigger);
    const sheet = view.getByRole("dialog", { name: "Filters" });
    expect(isChecked(within(sheet).getByRole("radio", { name: "This year" }))).toBe(true);
    expect(within(sheet).queryByRole("radiogroup", { name: "Group by" })).toBeNull();
    fireEvent.click(within(sheet).getByRole("button", { name: "Tag: To be expensed" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Back to all filters" }));
    expect(document.activeElement).toBe(within(sheet).getByRole("button", { name: "Tag: To be expensed" }));
    expect(sheet.querySelector("details, select")).toBeNull();
    const done = within(sheet).getByRole("button", { name: "Show results" });
    expect(done.closest("[data-slot=sheet-footer]")).not.toBeNull();
    await dismiss(() => fireEvent.click(done));
    expect(view.queryByRole("dialog", { name: "Filters" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
