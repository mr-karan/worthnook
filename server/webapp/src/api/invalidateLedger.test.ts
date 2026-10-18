import { QueryClient } from "@tanstack/react-query";
import { expect, test } from "vitest";

import { invalidateLedger, invalidateRules } from "./invalidateLedger";
import { qk } from "./keys";

function seeded() {
  const client = new QueryClient();
  const keys = {
    plan: ["budget", "2026-10"],
    preview: ["budget", "2026-10", "auto-assign", null],
    otherPlan: ["budget", "2026-11"],
    payees: qk.payees,
    suggestion: [...qk.categorySuggestion, "Blue Tokai", ""],
    rules: qk.rules,
    tags: qk.tags,
  };
  for (const key of Object.values(keys)) client.setQueryData(key, { seeded: true });
  const invalidated = () =>
    Object.entries(keys).filter(([, key]) => client.getQueryState(key)?.isInvalidated).map(([name]) => name).sort();
  return { client, invalidated };
}

test("a ledger write refreshes the read models derived from its rows", () => {
  const { client, invalidated } = seeded();
  invalidateLedger(client);
  expect(invalidated()).toEqual(["otherPlan", "payees", "plan", "preview", "suggestion"]);
});

test("a plan write keeps the plan it just set and refreshes everything else", () => {
  const { client, invalidated } = seeded();
  invalidateLedger(client, { except: ["budget", "2026-10"] });
  expect(invalidated()).toEqual(["otherPlan", "payees", "preview", "suggestion"]);
});

test("a rule change drops the cached suggestions it may now decide", () => {
  const { client, invalidated } = seeded();
  invalidateRules(client);
  expect(invalidated()).toEqual(["rules", "suggestion"]);
});
