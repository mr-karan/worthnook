import { expect, test } from "vitest";

import { learnedCategory, matchUnique, resolveGroundedCategory } from "./name_matching.ts";

const CATEGORIES = [
  { id: "cat-groc", name: "Groceries" },
  { id: "cat-shop", name: "Shopping" },
];

test("matchUnique resolves an unambiguous exact or substring hint", () => {
  expect(matchUnique("groceries", CATEGORIES)).toBe("cat-groc");
  expect(matchUnique("groc", CATEGORIES)).toBe("cat-groc");
  expect(matchUnique("electronics", CATEGORIES)).toBeNull();
});

test("matchUnique refuses to guess when a hint matches two rows", () => {
  const rows = [
    { id: "c1", name: "Fast Food" },
    { id: "c2", name: "Food Court" },
  ];
  expect(matchUnique("food", rows)).toBeNull();
});

test("learnedCategory resolves an exact payee match with a valid categoryId", () => {
  const payees = [{ name: "Blinkit", categoryId: "cat-groc" }];
  expect(learnedCategory("Blinkit", payees, CATEGORIES)).toEqual({
    categoryId: "cat-groc",
    categoryHint: "Groceries",
  });
});

test("learnedCategory is case-insensitive but requires an exact name, not a substring", () => {
  const payees = [{ name: "blinkit", categoryId: "cat-groc" }];
  expect(learnedCategory("BLINKIT", payees, CATEGORIES)).toEqual({
    categoryId: "cat-groc",
    categoryHint: "Groceries",
  });
  expect(learnedCategory("Blinkit Instamart", payees, CATEGORIES)).toBeNull();
});

test("learnedCategory rejects a mapping to a category missing from the current list", () => {
  const payees = [{ name: "Blinkit", categoryId: "cat-deleted" }];
  expect(learnedCategory("Blinkit", payees, CATEGORIES)).toBeNull();
});

test("learnedCategory treats duplicate exact-name payees with CONFLICTING mappings as ambiguous", () => {
  // Same name on two payee records with different categories: guess neither.
  const payees = [
    { name: "Blinkit", categoryId: "cat-groc" },
    { name: "Blinkit", categoryId: "cat-shop" },
  ];
  expect(learnedCategory("Blinkit", payees, CATEGORIES)).toBeNull();
});

test("learnedCategory tolerates duplicate exact-name payees that agree on the same mapping", () => {
  const payees = [
    { name: "Blinkit", categoryId: "cat-groc" },
    { name: "Blinkit", categoryId: "cat-groc" },
  ];
  expect(learnedCategory("Blinkit", payees, CATEGORIES)).toEqual({
    categoryId: "cat-groc",
    categoryHint: "Groceries",
  });
});

test("resolveGroundedCategory: the learned mapping's categoryHint always agrees with its categoryId, even when the model's own hint disagreed", () => {
  const payees = [{ name: "Blinkit", categoryId: "cat-groc" }];
  const result = resolveGroundedCategory("Shopping", "Blinkit", payees, CATEGORIES);
  expect(result.categoryId).toBe("cat-groc");
  expect(result.categoryHint).toBe("Groceries");
});

test("resolveGroundedCategory: a resolved hint-only match also reports the grounded name, not the raw hint text", () => {
  const result = resolveGroundedCategory("groceries", null, undefined, CATEGORIES);
  expect(result.categoryId).toBe("cat-groc");
  expect(result.categoryHint).toBe("Groceries");
});

test("resolveGroundedCategory: an unresolved hint is preserved as free text, never a wrong id", () => {
  const result = resolveGroundedCategory("Electronics", null, undefined, CATEGORIES);
  expect(result.categoryId).toBeNull();
  expect(result.categoryHint).toBe("Electronics");
});
