/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { CreditCard, House, ShoppingBasket, Tag, Utensils, Zap } from "lucide-react";
import { afterEach, expect, test } from "vitest";

import { CategoryMark, categoryIcon } from "./CategoryMark";

afterEach(cleanup);

test("a category's name picks its icon, and an unknown name gets the plain tag", () => {
  expect(categoryIcon("Groceries")).toBe(ShoppingBasket);
  expect(categoryIcon("Dining Out")).toBe(Utensils);
  expect(categoryIcon("Rent")).toBe(House);
  expect(categoryIcon("Utilities")).toBe(Zap);
  expect(categoryIcon("Axis Credit Card")).toBe(CreditCard);
  expect(categoryIcon("Wedding fund")).toBe(Tag);
});

test("the mark is a decorative glyph in muted ink, never a category colour", () => {
  const view = render(<CategoryMark name="Rent" />);
  const mark = view.container.querySelector("[data-slot=category-mark]");
  expect(mark?.getAttribute("aria-hidden")).toBe("true");
  expect(mark?.getAttribute("class")).toContain("text-muted-foreground");
  expect(mark?.getAttribute("style")).toBeNull();
});
