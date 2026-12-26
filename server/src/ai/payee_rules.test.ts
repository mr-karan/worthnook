import { expect, test } from "vitest";

import { staticCategoryForPayee } from "./payee_rules.ts";

test.each([
  ["Amazon Prime", "Entertainment"],
  ["AMAZON PRIME VIDEO", "Entertainment"],
  ["Amazon", "Shopping"],
  ["Amazon Pay", "Shopping"],
])("%s is %s", (payee, category) => {
  expect(staticCategoryForPayee(payee)).toBe(category);
});
