import { and, sql, type SQL } from "drizzle-orm";

import { TRACKING_KINDS_SQL } from "../accounts/kinds.ts";
import { transactions } from "../db/schema.ts";
import { isNotReconciliation } from "./predicates.ts";

export const ACTIVITY_METRICS = ["spending", "gross", "refunds", "income", "transfers", "repayments"] as const;
export type ActivityMetric = typeof ACTIVITY_METRICS[number];

// A tracking-account row is balance evidence, never activity; only the cash leg of a transfer counts.
export const activityContributions = and(isNotReconciliation(), sql`${transactions.accountId} NOT IN
  (select a.id from accounts a where a.kind in (${sql.raw(TRACKING_KINDS_SQL)}))`)!;


/**
 * The category decides before the sign: a positive expense amount is a refund, a negative
 * income amount reduces income. Misreading a clawed-back salary as spending breaks both
 * components while net cash still looks right. Uncategorised inflows are provisionally income.
 */
export const activityBucket = sql<string>`case
  when ${transactions.transferGroupId} is not null then
    case when ${transactions.planAmountCents} >= 0 then 'transfer_in'
      when (select lower(a.kind) from accounts a where a.id = ${transactions.transferAccountId})
        in ('credit_card', 'loan', 'liability') then 'repayments'
      else 'transfers' end
  when ${transactions.planAmountCents} = 0 then 'zero'
  when exists (select 1 from categories c inner join category_groups g on g.id = c.group_id
    where c.id = ${transactions.categoryId} and g.is_income = 1) then 'income'
  when ${transactions.planAmountCents} < 0 then 'gross'
  when ${transactions.categoryId} is null then 'income'
  else 'refunds' end`;

export function activityMetricPredicate(metric: ActivityMetric): SQL {
  return and(activityContributions, metric === "spending"
    ? sql`${activityBucket} in ('gross', 'refunds')`
    : sql`${activityBucket} = ${metric}`)!;
}
