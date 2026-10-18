import { type QueryClient, type QueryKey, hashKey } from "@tanstack/react-query";

import { qk } from "./keys";

/** Every query family a ledger or plan command may change, for all months.
 *  Payees and category suggestions are derived from the rows, so they refresh
 *  with the ledger. */
const LEDGER_FAMILIES = [
  qk.accounts,
  ["transactions"],
  ["transaction-search"],
  ["summary"],
  ["budget"],
  qk.payees,
  qk.categorySuggestion,
];

/** `except` names one exact query the caller just set from the command's own
 *  response, so it is not fetched again. Queries under it still refresh. */
export function invalidateLedger(client: QueryClient, options: { except?: QueryKey } = {}): void {
  const skipped = options.except === undefined ? null : hashKey(options.except);
  for (const queryKey of LEDGER_FAMILIES) {
    void client.invalidateQueries(skipped === null
      ? { queryKey }
      : { queryKey, predicate: (query) => query.queryHash !== skipped });
  }
}

/** A rule changed: the editor list and every suggestion it may now decide. */
export function invalidateRules(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: qk.rules });
  void client.invalidateQueries({ queryKey: qk.categorySuggestion });
}
