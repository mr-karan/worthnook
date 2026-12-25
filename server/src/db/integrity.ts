import { sql } from "drizzle-orm";

import { DomainError } from "../errors.ts";
import type { DbOrTx } from "../repos/command.ts";

/** A 422, not a 500: the caller can fix it. The message names the rule that failed and the ids involved, never stored text. */
export class ProjectionValidationError extends DomainError {
  override readonly name = "ProjectionValidationError";

  constructor(message: string) {
    super(message, 422, "projection_invalid");
  }
}

const SAFE = "BETWEEN -9007199254740991 AND 9007199254740991";
const isMoney = (column: string) => `(typeof(${column}) = 'integer' AND ${column} ${SAFE})`;
const isYmd = (column: string) =>
  `(${column} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(${column}, '+0 days') IS ${column})`;

/** What a check reads: rows of one table, or whole transfers. Touched rows (db/touched.ts) are recorded under the same names. */
export type Subject =
  | "accounts" | "budgets" | "categories" | "category_targets" | "payee_categories" | "recurrences" | "transactions" | "transfers";

type Check = { subject: Subject; query: (scope: string) => string };

// Each query returns the first broken row's reason, or nothing. `scope` narrows it to touched rows, so both forms share one rule.
const CHECKS: readonly Check[] = [
  { subject: "categories", query: (scope) => `SELECT 'categories/' || r.id || '.groupId references missing entity ' || r.group_id AS reason
    FROM categories r LEFT JOIN category_groups p ON p.id = r.group_id
    WHERE p.id IS NULL ${scope} LIMIT 1` },
  { subject: "budgets", query: (scope) => `SELECT 'budgets/' || r.category_id || '/' || r.month || '.categoryId references missing entity ' || r.category_id AS reason
    FROM budgets r LEFT JOIN categories p ON p.id = r.category_id
    WHERE p.id IS NULL ${scope} LIMIT 1` },
  { subject: "budgets", query: (scope) => `SELECT CASE
      WHEN r.month NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'
        OR substr(r.month, 1, 4) = '0000' OR substr(r.month, 6, 2) NOT BETWEEN '01' AND '12'
        THEN 'budgets/' || r.category_id || '/' || r.month || '.month is not a real YYYY-MM month'
      WHEN NOT ${isMoney("r.assigned_cents")}
        THEN 'budgets/' || r.category_id || '/' || r.month || '.assignedCents must be a whole number of minor units'
    END AS reason FROM budgets r WHERE reason IS NOT NULL ${scope} LIMIT 1` },
  { subject: "category_targets", query: (scope) => `SELECT 'category_targets/' || r.category_id || ' references a missing category' AS reason
    FROM category_targets r LEFT JOIN categories p ON p.id = r.category_id
    WHERE p.id IS NULL ${scope} LIMIT 1` },
  { subject: "category_targets", query: (scope) => `SELECT CASE
      WHEN typeof(r.amount_cents) <> 'integer' OR r.amount_cents < 1 OR r.amount_cents > 9007199254740991
        THEN 'category_targets/' || r.category_id || '.amountCents must be a positive whole number of minor units'
      WHEN r.kind = 'monthly' AND (r.behavior IS NULL OR r.behavior NOT IN ('set_aside', 'refill')
          OR (r.due_day IS NOT NULL AND r.due_day NOT BETWEEN 1 AND 31) OR r.due_date IS NOT NULL OR r.repeat_months IS NOT NULL)
        THEN 'category_targets/' || r.category_id || ' is not a valid monthly target'
      WHEN r.kind = 'weekly' AND (r.behavior IS NULL OR r.behavior NOT IN ('set_aside', 'refill')
          OR r.due_day IS NULL OR r.due_day NOT BETWEEN 0 AND 6 OR r.due_date IS NOT NULL OR r.repeat_months IS NOT NULL)
        THEN 'category_targets/' || r.category_id || ' is not a valid weekly target'
      WHEN r.kind = 'by_date' AND ((r.behavior IS NOT NULL AND r.behavior <> 'spend') OR r.due_day IS NOT NULL
          OR r.due_date IS NULL OR NOT ${isYmd("r.due_date")}
          OR (r.repeat_months IS NOT NULL AND r.repeat_months NOT BETWEEN 1 AND 120))
        THEN 'category_targets/' || r.category_id || ' is not a valid by_date target'
      WHEN r.kind NOT IN ('monthly', 'weekly', 'by_date')
        THEN 'category_targets/' || r.category_id || '.kind is invalid'
    END AS reason FROM category_targets r WHERE reason IS NOT NULL ${scope} LIMIT 1` },
  { subject: "accounts", query: (scope) => `SELECT CASE
      WHEN NOT ${isMoney("r.opening_balance_cents")} THEN 'accounts/' || r.id || '.openingBalanceCents must be a whole number of minor units'
      WHEN r.kind <> 'credit_card' AND (r.statement_day IS NOT NULL OR r.payment_due_day IS NOT NULL)
        THEN 'accounts/' || r.id || ' sets a statement or payment due day but is not a credit_card'
    END AS reason FROM accounts r WHERE reason IS NOT NULL ${scope} LIMIT 1` },
  { subject: "transactions", query: (scope) => `SELECT CASE
      WHEN a.id IS NULL THEN 'transactions/' || r.id || '.accountId references missing entity ' || r.account_id
      WHEN r.category_id IS NOT NULL AND c.id IS NULL THEN 'transactions/' || r.id || '.categoryId references missing entity ' || r.category_id
      WHEN r.transfer_account_id IS NOT NULL AND ta.id IS NULL THEN 'transactions/' || r.id || '.transferAccountId references missing entity ' || r.transfer_account_id
      WHEN r.recurrence_id IS NOT NULL AND rc.id IS NULL THEN 'transactions/' || r.id || '.recurrenceId references missing entity ' || r.recurrence_id
      WHEN NOT ${isYmd("r.date")} THEN 'transactions/' || r.id || '.date is not a real YYYY-MM-DD date'
      WHEN NOT ${isMoney("r.amount_cents")} THEN 'transactions/' || r.id || '.amountCents must be a whole number of minor units'
      WHEN (r.transfer_group_id IS NULL) <> (r.transfer_account_id IS NULL)
        THEN 'transactions/' || r.id || ' must set transferAccountId and transferGroupId together'
      WHEN r.transfer_group_id IS NOT NULL AND r.category_id IS NOT NULL
        THEN 'transactions/' || r.id || ' is a transfer leg and cannot carry a category'
      WHEN r.origin = 'transfer' AND r.transfer_group_id IS NULL
        THEN 'transactions/' || r.id || ' has origin transfer but is not a transfer leg'
    END AS reason FROM transactions r
    LEFT JOIN accounts a ON a.id = r.account_id
    LEFT JOIN categories c ON c.id = r.category_id
    LEFT JOIN accounts ta ON ta.id = r.transfer_account_id
    LEFT JOIN recurrences rc ON rc.id = r.recurrence_id
    WHERE reason IS NOT NULL ${scope} LIMIT 1` },
  // Transfer amounts are authored facts: reject mismatched legs rather than pick a winner and rewrite money.
  { subject: "transfers", query: (scope) => `SELECT 'transfer ' || transfer_group_id || ' must contain exactly two legs' AS reason
    FROM transactions r WHERE transfer_group_id IS NOT NULL ${scope}
    GROUP BY transfer_group_id HAVING count(*) <> 2 LIMIT 1` },
  { subject: "transfers", query: (scope) => `SELECT 'transfer ' || l.transfer_group_id || ' legs do not mirror each other' AS reason
    FROM transactions l JOIN transactions r ON r.transfer_group_id = l.transfer_group_id AND l.id < r.id
    WHERE (l.account_id = r.account_id OR l.transfer_account_id IS NOT r.account_id
      OR r.transfer_account_id IS NOT l.account_id OR l.amount_cents <> -r.amount_cents
      OR l.date <> r.date OR l.notes IS NOT r.notes) ${scope}
    LIMIT 1` },
  { subject: "recurrences", query: (scope) => `SELECT CASE
      WHEN a.id IS NULL THEN 'recurrences/' || r.id || '.accountId references missing entity ' || r.account_id
      WHEN r.category_id IS NOT NULL AND c.id IS NULL THEN 'recurrences/' || r.id || '.categoryId references missing entity ' || r.category_id
      WHEN NOT ${isYmd("r.next_due_date")} THEN 'recurrences/' || r.id || '.nextDueDate is not a real YYYY-MM-DD date'
      WHEN NOT ${isMoney("r.amount_cents")} OR r.amount_cents = 0
        THEN 'recurrences/' || r.id || '.amountCents must be a non-zero whole number of minor units'
      WHEN r.cadence = 'weekly' AND r.anchor_day IS NOT NULL THEN 'recurrences/' || r.id || ' is weekly and cannot set anchorDay'
      WHEN r.anchor_day IS NOT NULL AND r.anchor_day NOT BETWEEN 1 AND 31 THEN 'recurrences/' || r.id || '.anchorDay is outside 1..31'
      WHEN typeof(r.remind_days_before) <> 'integer' OR r.remind_days_before NOT BETWEEN 0 AND 30
        THEN 'recurrences/' || r.id || '.remindDaysBefore must be between 0 and 30'
    END AS reason FROM recurrences r
    LEFT JOIN accounts a ON a.id = r.account_id
    LEFT JOIN categories c ON c.id = r.category_id
    WHERE reason IS NOT NULL ${scope} LIMIT 1` },
  // Last: a memory written from a bad row is a symptom, and the row's own reason names the cause.
  { subject: "payee_categories", query: (scope) => `SELECT 'payee_categories/' || r.normalized_payee || ' references missing category ' || r.category_id AS reason
    FROM payee_categories r LEFT JOIN categories p ON p.id = r.category_id
    WHERE p.id IS NULL ${scope} LIMIT 1` },
];

/** The rule itself: checks every row. Costs time in proportion to the ledger. */
export function validateProjectedState(tx: DbOrTx): void {
  for (const { query } of CHECKS) {
    const row = tx.all<{ reason: string }>(sql.raw(query("")))[0];
    if (row) throw new ProjectionValidationError(row.reason);
  }
}

/** The same checks limited to the rows `scopes` selects. Each scope is an SQL condition on the alias `r`. */
export function scopedChecks(scopes: Record<Subject, string>): { subject: Subject; sql: string }[] {
  return CHECKS.map(({ subject, query }) => ({ subject, sql: query(`AND ${scopes[subject]}`) }));
}
