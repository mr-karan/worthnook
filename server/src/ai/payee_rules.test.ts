import { expect, test } from "vitest";

import { staticCategoryForPayee } from "./payee_rules.ts";

test.each([
  ["Amazon Prime", "Subscriptions"],
  ["AMAZON PRIME VIDEO", "Subscriptions"],
  ["Amazon", "Shopping"],
  ["Amazon Pay", "Shopping"],
])("%s is %s", (payee, category) => {
  expect(staticCategoryForPayee(payee)).toBe(category);
});
