import { type QueryClient, type QueryKey, hashKey } from "@tanstack/react-query";

import { qk } from "./keys";

const LEDGER_FAMILIES = [
  qk.accounts,
  ["transactions"],
  ["transaction-search"],
  ["summary"],
  ["budget"],
  qk.payees,
  qk.categorySuggestion,
];

/** `except` skips one exact query the caller already set from the response; queries under it still refresh. */
export function invalidateLedger(client: QueryClient, options: { except?: QueryKey } = {}): void {
  const skipped = options.except === undefined ? null : hashKey(options.except);
  for (const queryKey of LEDGER_FAMILIES) {
    void client.invalidateQueries(skipped === null
      ? { queryKey }
      : { queryKey, predicate: (query) => query.queryHash !== skipped });
  }
}

export function invalidateRules(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: qk.rules });
  void client.invalidateQueries({ queryKey: qk.categorySuggestion });
}
