import { sql } from "drizzle-orm";
import { TRACKING_KINDS_SQL } from "../accounts/kinds.ts";
import { DomainError } from "../errors.ts";
import type { DbOrTx } from "../repos/command.ts";

/** A 422, not a 500: the caller can fix it. The message names the rule that failed and the ids involved, never stored text. */
export class ProjectionValidationError extends DomainError {
  override readonly name = "ProjectionValidationError";

  constructor(message: string) {
    super(message, 422, "projection_invalid");
  }
}

export function validateProjectedState(tx: DbOrTx): void {
  const check = (query: string): void => {
    const row = tx.all<{ reason: string }>(sql.raw(query))[0];
    if (row) throw new ProjectionValidationError(row.reason);
  };
  check(`SELECT 'categories/' || r.id || '.groupId references missing entity ' || r.group_id AS reason
    FROM categories r LEFT JOIN category_groups p ON p.id = r.group_id
    WHERE r.group_id IS NOT NULL AND (r.group_id = '' OR p.id IS NULL) LIMIT 1`);
  check(`SELECT 'transaction_tags/' || r.transaction_id || '/' || r.tag_id || '.transactionId references missing entity ' || r.transaction_id AS reason
    FROM transaction_tags r LEFT JOIN transactions p ON p.id = r.transaction_id
    WHERE r.transaction_id IS NOT NULL AND (r.transaction_id = '' OR p.id IS NULL) LIMIT 1`);
  check(`SELECT 'transaction_tags/' || r.transaction_id || '/' || r.tag_id || '.tagId references missing entity ' || r.tag_id AS reason
    FROM transaction_tags r LEFT JOIN tags p ON p.id = r.tag_id
    WHERE r.tag_id IS NOT NULL AND (r.tag_id = '' OR p.id IS NULL) LIMIT 1`);
  check(`SELECT 'budgets/' || r.category_id || '/' || r.month || '.categoryId references missing entity ' || r.category_id AS reason
    FROM budgets r LEFT JOIN categories p ON p.id = r.category_id
    WHERE r.category_id IS NOT NULL AND (r.category_id = '' OR p.id IS NULL) LIMIT 1`);
  check(`SELECT 'category_targets/' || r.category_id || ' references a missing category' AS reason
    FROM category_targets r LEFT JOIN categories p ON p.id = r.category_id
    WHERE p.id IS NULL LIMIT 1`);
  check(`SELECT CASE
      WHEN typeof(r.amount_cents) <> 'integer' OR r.amount_cents < 1 OR r.amount_cents > 9007199254740991
        THEN 'category_targets/' || r.category_id || '.amountCents must be a positive whole number of minor units'
      WHEN r.kind = 'monthly' AND (r.behavior NOT IN ('set_aside', 'refill') OR r.behavior IS NULL
          OR (r.due_day IS NOT NULL AND r.due_day NOT BETWEEN 1 AND 31) OR r.due_date IS NOT NULL OR r.repeat_months IS NOT NULL)
        THEN 'category_targets/' || r.category_id || ' is not a valid monthly target'
      WHEN r.kind = 'weekly' AND (r.behavior NOT IN ('set_aside', 'refill') OR r.behavior IS NULL
          OR r.due_day IS NULL OR r.due_day NOT BETWEEN 0 AND 6 OR r.due_date IS NOT NULL OR r.repeat_months IS NOT NULL)
        THEN 'category_targets/' || r.category_id || ' is not a valid weekly target'
      WHEN r.kind = 'by_date' AND (r.behavior IS NOT NULL OR r.due_day IS NOT NULL
          OR r.due_date IS NULL OR date(r.due_date, '+0 days') IS NOT r.due_date
          OR (r.repeat_months IS NOT NULL AND r.repeat_months NOT BETWEEN 1 AND 120))
        THEN 'category_targets/' || r.category_id || ' is not a valid by_date target'
      WHEN r.kind NOT IN ('monthly', 'weekly', 'by_date')
        THEN 'category_targets/' || r.category_id || '.kind is invalid'
    END AS reason FROM category_targets r WHERE reason IS NOT NULL LIMIT 1`);
  check(`SELECT 'recurrences/' || r.id || '.accountId references missing entity ' || r.account_id AS reason
    FROM recurrences r LEFT JOIN accounts p ON p.id = r.account_id
    WHERE r.account_id IS NOT NULL AND (r.account_id = '' OR p.id IS NULL) LIMIT 1`);
  check(`SELECT 'recurrences/' || r.id || '.categoryId references missing entity ' || r.category_id AS reason
    FROM recurrences r LEFT JOIN categories p ON p.id = r.category_id
    WHERE r.category_id IS NOT NULL AND (r.category_id = '' OR p.id IS NULL) LIMIT 1`);
  check(`SELECT CASE
      WHEN r.account_id = '' OR a.id IS NULL THEN 'transactions/' || r.id || '.accountId references missing entity ' || r.account_id
      WHEN r.category_id IS NOT NULL AND (r.category_id = '' OR c.id IS NULL) THEN 'transactions/' || r.id || '.categoryId references missing entity ' || r.category_id
      WHEN r.transfer_account_id IS NOT NULL AND (r.transfer_account_id = '' OR ta.id IS NULL) THEN 'transactions/' || r.id || '.transferAccountId references missing entity ' || r.transfer_account_id
      WHEN r.reconciled <> 0 AND r.cleared = 0 THEN 'transactions/' || r.id || ' is reconciled but not cleared'
      WHEN r.reward_points_used < 0 THEN 'transactions/' || r.id || '.rewardPointsUsed cannot be negative'
      WHEN (r.original_amount_cents IS NULL) <> (r.original_currency IS NULL) THEN 'transactions/' || r.id || ' must set originalAmountCents and originalCurrency together'
      WHEN r.original_amount_cents IS NOT NULL AND (typeof(r.original_amount_cents) <> 'integer' OR r.original_amount_cents < 1 OR r.original_amount_cents > 9007199254740991) THEN 'transactions/' || r.id || '.originalAmountCents must be a positive whole number of minor units'
      WHEN r.original_currency IS NOT NULL AND oc.code IS NULL THEN 'transactions/' || r.id || '.originalCurrency references an unknown currency ' || r.original_currency
      WHEN r.original_currency IS NOT NULL AND r.original_currency IS COALESCE(a.currency_code, (SELECT currency_code FROM settings LIMIT 1)) THEN 'transactions/' || r.id || '.originalCurrency must differ from the account currency'
      WHEN r.plan_amount_override_cents IS NOT NULL AND a.currency_code IS NULL THEN 'transactions/' || r.id || ' sets a plan amount on a plan-currency account'
      WHEN r.plan_amount_override_cents IS NOT NULL AND (typeof(r.plan_amount_override_cents) <> 'integer' OR (CASE WHEN r.plan_amount_override_cents > 0 THEN 1 WHEN r.plan_amount_override_cents < 0 THEN -1 ELSE 0 END) <> (CASE WHEN r.amount_cents > 0 THEN 1 WHEN r.amount_cents < 0 THEN -1 ELSE 0 END)) THEN 'transactions/' || r.id || '.planAmountCents must be a whole number with the sign of amountCents'
      WHEN r.date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' OR date(r.date, '+0 days') IS NOT r.date THEN 'transactions/' || r.id || '.date is not a real YYYY-MM-DD date'
      WHEN r.amount_cents IS NOT NULL AND (typeof(r.amount_cents) <> 'integer' OR r.amount_cents NOT BETWEEN -9007199254740991 AND 9007199254740991) THEN 'transactions/' || r.id || '.amountCents must be a whole number of minor units'
      WHEN r.transfer_group_id IS NULL AND r.transfer_account_id IS NOT NULL THEN 'transactions/' || r.id || ' has transferAccountId without transferGroupId'
      WHEN r.transfer_group_id IS NOT NULL AND r.category_id IS NOT NULL THEN 'transactions/' || r.id || ' mixes transfer with another structural role'
      WHEN a.kind IN (${TRACKING_KINDS_SQL}) AND r.transfer_group_id IS NULL AND r.origin <> 'reconcile' THEN 'transactions/' || r.id || ' is an ordinary row on tracking account ' || r.account_id || '; update its balance or record a transfer'
    END AS reason FROM transactions r
    LEFT JOIN accounts a ON a.id = r.account_id
    LEFT JOIN categories c ON c.id = r.category_id
    LEFT JOIN accounts ta ON ta.id = r.transfer_account_id
    LEFT JOIN currencies oc ON oc.code = r.original_currency
    WHERE reason IS NOT NULL LIMIT 1`);
  // Transfer amounts are authored facts: reject mismatched legs rather than pick a winner and rewrite money.
  check(`SELECT 'transfer ' || transfer_group_id || ' must contain exactly two legs' AS reason
    FROM transactions WHERE transfer_group_id IS NOT NULL
    GROUP BY transfer_group_id HAVING count(*) <> 2 LIMIT 1`);
  check(`SELECT CASE
      WHEN l.account_id = r.account_id OR l.transfer_account_id IS NOT r.account_id
        OR r.transfer_account_id IS NOT l.account_id OR l.amount_cents <> -r.amount_cents
        OR l.date <> r.date OR l.notes IS NOT r.notes
      THEN 'transfer ' || l.transfer_group_id || ' legs do not mirror each other'
    END AS reason FROM transactions l JOIN transactions r
      ON r.transfer_group_id = l.transfer_group_id AND l.id < r.id
    WHERE l.transfer_group_id IS NOT NULL AND reason IS NOT NULL LIMIT 1`);
  check(`SELECT CASE
      WHEN r.month NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'
        OR substr(r.month, 1, 4) = '0000' OR substr(r.month, 6, 2) NOT BETWEEN '01' AND '12'
        THEN 'budgets/' || r.category_id || '/' || r.month || '.month is not a real YYYY-MM month'
      WHEN typeof(r.assigned_cents) <> 'integer' OR r.assigned_cents NOT BETWEEN -9007199254740991 AND 9007199254740991 THEN 'budgets/' || r.category_id || '/' || r.month || '.assignedCents must be a whole number of minor units'
    END AS reason FROM budgets r
    WHERE reason IS NOT NULL LIMIT 1`);
  check(`SELECT CASE
      WHEN r.cadence NOT IN ('daily', 'weekly', 'monthly', 'yearly') THEN 'recurrences/' || r.id || '.cadence is invalid'
      WHEN r.next_date NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' OR date(r.next_date, '+0 days') IS NOT r.next_date THEN 'recurrences/' || r.id || '.nextDate is not a real YYYY-MM-DD date'
      WHEN r.anchor_day < 1 OR r.anchor_day > 31 THEN 'recurrences/' || r.id || '.anchorDay is outside 1..31'
      WHEN r.interval < 1 OR r.interval > 12 THEN 'recurrences/' || r.id || '.interval must be between 1 and 12'
      WHEN r.amount_cents IS NOT NULL AND (typeof(r.amount_cents) <> 'integer' OR r.amount_cents NOT BETWEEN -9007199254740991 AND 9007199254740991) THEN 'recurrences/' || r.id || '.amountCents must be a whole number of minor units'
    END AS reason FROM recurrences r
    WHERE reason IS NOT NULL LIMIT 1`);
  check(`SELECT CASE
      WHEN (r.reconciled_at IS NULL) <> (r.reconciled_balance_cents IS NULL) THEN 'accounts/' || r.id || ' must set reconciliation time and balance together'
      WHEN r.opening_balance_cents IS NOT NULL AND (typeof(r.opening_balance_cents) <> 'integer' OR r.opening_balance_cents NOT BETWEEN -9007199254740991 AND 9007199254740991) THEN 'accounts/' || r.id || '.openingBalanceCents must be a whole number of minor units'
      WHEN r.reconciled_balance_cents IS NOT NULL AND (typeof(r.reconciled_balance_cents) <> 'integer' OR r.reconciled_balance_cents NOT BETWEEN -9007199254740991 AND 9007199254740991) THEN 'accounts/' || r.id || '.reconciledBalanceCents must be a whole number of minor units'
      WHEN r.currency_code IS NOT NULL AND NOT EXISTS (SELECT 1 FROM currencies c WHERE c.code = r.currency_code) THEN 'accounts/' || r.id || '.currencyCode references an unknown currency ' || r.currency_code
      WHEN r.currency_code IS NULL AND r.opening_balance_plan_override_cents IS NOT NULL THEN 'accounts/' || r.id || ' sets an opening plan value on a plan-currency account'
      WHEN r.kind <> 'credit_card' AND (r.statement_day IS NOT NULL OR r.payment_due_day IS NOT NULL) THEN 'accounts/' || r.id || ' sets a statement or payment due day but is not a credit_card'
      WHEN r.kind IN (${TRACKING_KINDS_SQL}) AND r.on_budget <> 0 THEN 'accounts/' || r.id || ' is a tracking account and must be off-budget'
    END AS reason FROM accounts r
    WHERE reason IS NOT NULL LIMIT 1`);
}
