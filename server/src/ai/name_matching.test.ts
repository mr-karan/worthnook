import { expect, test } from "vitest";

import { matchUnique } from "./name_matching.ts";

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
