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

const isMonth = (column: string) =>
  `(${column} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' AND substr(${column}, 1, 4) <> '0000' AND substr(${column}, 6, 2) BETWEEN '01' AND '12')`;

// Each query returns the first broken row's reason, or nothing.
const GLOBAL_CHECKS = [
  `SELECT 'categories/' || r.id || '.groupId references missing entity ' || r.group_id AS reason
    FROM categories r LEFT JOIN category_groups p ON p.id = r.group_id
    WHERE p.id IS NULL LIMIT 1`,
  `SELECT 'budgets/' || r.category_id || '/' || r.month || '.categoryId references missing entity ' || r.category_id AS reason
    FROM budgets r LEFT JOIN categories p ON p.id = r.category_id
    WHERE p.id IS NULL LIMIT 1`,
  `SELECT CASE
      WHEN NOT ${isMonth("r.month")}
        THEN 'budgets/' || r.category_id || '/' || r.month || '.month is not a real YYYY-MM month'
      WHEN NOT ${isMoney("r.assigned_cents")}
        THEN 'budgets/' || r.category_id || '/' || r.month || '.assignedCents must be a whole number of minor units'
    END AS reason FROM budgets r WHERE reason IS NOT NULL LIMIT 1`,
  `SELECT 'category_targets/' || r.category_id || ' references a missing category' AS reason
    FROM category_targets r LEFT JOIN categories p ON p.id = r.category_id
    WHERE p.id IS NULL LIMIT 1`,
  `SELECT CASE
      WHEN r.start_month <> '' AND NOT ${isMonth("r.start_month")}
        THEN 'category_targets/' || r.category_id || '.startMonth is not a real YYYY-MM month'
      WHEN r.end_month IS NOT NULL AND (NOT ${isMonth("r.end_month")} OR r.end_month < r.start_month)
        THEN 'category_targets/' || r.category_id || '.endMonth is not a real YYYY-MM month on or after its start'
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
    END AS reason FROM category_targets r WHERE reason IS NOT NULL LIMIT 1`,
  `SELECT 'category_targets/' || r.category_id || ' has two targets for the same month' AS reason
    FROM category_targets r JOIN category_targets l ON l.category_id = r.category_id AND l.start_month > r.start_month
    WHERE r.end_month IS NULL OR r.end_month >= l.start_month LIMIT 1`,
  `SELECT CASE
      WHEN NOT ${isMoney("r.opening_balance_cents")} THEN 'accounts/' || r.id || '.openingBalanceCents must be a whole number of minor units'
      WHEN r.kind <> 'credit_card' AND (r.statement_day IS NOT NULL OR r.payment_due_day IS NOT NULL)
        THEN 'accounts/' || r.id || ' sets a statement or payment due day but is not a credit_card'
    END AS reason FROM accounts r WHERE reason IS NOT NULL LIMIT 1`,
];

const TRANSACTION_CHECKS = [
  `SELECT CASE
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
    WHERE reason IS NOT NULL LIMIT 1`,
  // Transfer amounts are authored facts: reject mismatched legs rather than pick a winner and rewrite money.
  `SELECT 'transfer ' || transfer_group_id || ' must contain exactly two legs' AS reason
    FROM transactions WHERE transfer_group_id IS NOT NULL
    GROUP BY transfer_group_id HAVING count(*) <> 2 LIMIT 1`,
  `SELECT 'transfer ' || l.transfer_group_id || ' legs do not mirror each other' AS reason
    FROM transactions l JOIN transactions r ON r.transfer_group_id = l.transfer_group_id AND l.id < r.id
    WHERE l.account_id = r.account_id OR l.transfer_account_id IS NOT r.account_id
      OR r.transfer_account_id IS NOT l.account_id OR l.amount_cents <> -r.amount_cents
      OR l.date <> r.date OR l.notes IS NOT r.notes
    LIMIT 1`,
];

const REMAINING_CHECKS = [
  `SELECT CASE
      WHEN a.id IS NULL THEN 'recurrences/' || r.id || '.accountId references missing entity ' || r.account_id
      WHEN r.category_id IS NOT NULL AND c.id IS NULL THEN 'recurrences/' || r.id || '.categoryId references missing entity ' || r.category_id
      WHEN NOT ${isYmd("r.next_due_date")} THEN 'recurrences/' || r.id || '.nextDueDate is not a real YYYY-MM-DD date'
      WHEN NOT ${isMoney("r.amount_cents")} OR r.amount_cents = 0
        THEN 'recurrences/' || r.id || '.amountCents must be a non-zero whole number of minor units'
      WHEN r.end_date IS NOT NULL AND NOT ${isYmd("r.end_date")} THEN 'recurrences/' || r.id || '.endDate is not a real YYYY-MM-DD date'
      WHEN r.cadence IN ('once', 'weekly', 'biweekly') AND r.anchor_day IS NOT NULL THEN 'recurrences/' || r.id || ' is ' || r.cadence || ' and cannot set anchorDay'
      WHEN r.anchor_day IS NOT NULL AND r.anchor_day NOT BETWEEN 1 AND 31 THEN 'recurrences/' || r.id || '.anchorDay is outside 1..31'
      WHEN typeof(r.remind_days_before) <> 'integer' OR r.remind_days_before NOT BETWEEN 0 AND 30
        THEN 'recurrences/' || r.id || '.remindDaysBefore must be between 0 and 30'
    END AS reason FROM recurrences r
    LEFT JOIN accounts a ON a.id = r.account_id
    LEFT JOIN categories c ON c.id = r.category_id
    WHERE reason IS NOT NULL LIMIT 1`,
  // Last: a memory written from a bad row is a symptom, and the row's own reason names the cause.
  `SELECT 'payee_categories/' || r.normalized_payee || ' references missing category ' || r.category_id AS reason
    FROM payee_categories r LEFT JOIN categories p ON p.id = r.category_id
    WHERE p.id IS NULL LIMIT 1`,
];

export interface TransactionScope {
  transactionIds: readonly string[];
  transferGroupIds?: readonly string[];
}

// The same checks run against either the whole table or a closed set of transfer legs.
export function validateProjectedState(tx: DbOrTx, scope?: TransactionScope): void {
  const scoped = scope && (scope.transactionIds.length || scope.transferGroupIds?.length) ? sql`
    WITH changed AS (SELECT * FROM main.transactions WHERE id IN (SELECT value FROM json_each(${JSON.stringify(scope.transactionIds)}))),
    transactions AS (
      SELECT * FROM changed UNION
      SELECT * FROM main.transactions WHERE transfer_group_id IN (
        SELECT transfer_group_id FROM changed UNION SELECT value FROM json_each(${JSON.stringify(scope.transferGroupIds ?? [])})
      )
    ) ` : sql.empty();
  for (const query of GLOBAL_CHECKS) check(sql.raw(query));
  for (const query of TRANSACTION_CHECKS) check(sql`${scoped}${sql.raw(query)}`);
  for (const query of REMAINING_CHECKS) check(sql.raw(query));

  function check(query: ReturnType<typeof sql.raw>) {
    const row = tx.all<{ reason: string }>(query)[0];
    if (row) throw new ProjectionValidationError(row.reason);
  }
}
