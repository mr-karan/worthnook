/** @vitest-environment jsdom */
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { stubMatchMedia } from "@/test/harness";
import { CategoryPicker } from "./CategoryPicker";

vi.mock("@/api/ledger", () => ({ useBootstrap: () => ({ data: undefined }) }));

const groups = [{ group: "Everyday", categories: [{ id: "eating-out", name: "Eating out" }] }];

beforeEach(() => {
  stubMatchMedia();
  // A closing animation that never ends, so the menu stays on screen after a pick.
  Element.prototype.getAnimations = () => [{ finished: new Promise(() => {}), pending: false, playState: "running" } as unknown as Animation];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "getAnimations");
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

function Field() {
  const [value, setValue] = useState<string | null>(null);
  return <CategoryPicker value={value} groups={groups} onChange={setValue} />;
}

test("a searched category stays listed while the menu closes", async () => {
  render(<Field />);
  fireEvent.click(screen.getByRole("button", { name: "Category: Uncategorised" }));
  fireEvent.change(await screen.findByRole("combobox", { name: "Find category" }), { target: { value: "eat" } });
  fireEvent.click(await screen.findByRole("option", { name: "Eating out" }));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(document.querySelector("[data-slot=popover-content][data-closed]")).not.toBeNull();
  expect(screen.queryByText("No category found.")).toBeNull();
});

test("the button is named after the chosen category too", async () => {
  render(<><label htmlFor="category">Category</label><CategoryPicker id="category" value="eating-out" groups={groups} onChange={() => undefined} /></>);
  expect(screen.getByRole("button", { name: "Category: Eating out" })).toBeTruthy();
});
