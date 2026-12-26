import { sql, type SQL } from "drizzle-orm";

import { transactions } from "../db/schema.ts";

export const ACTIVITY_METRICS = ["spending", "gross", "refunds", "income", "investing", "transfers", "repayments"] as const;
export type ActivityMetric = typeof ACTIVITY_METRICS[number];

/** The category decides before the sign: a positive expense is a refund, a negative income reduces income; uncategorised inflows count as income. */
// Uncorrelated IN lists so SQLite builds each lookup once per statement, not a subquery per row.
export const activityBucket = sql<string>`case
  when ${transactions.transferGroupId} is not null then
    case when ${transactions.amountCents} >= 0 then 'transfer_in'
      when ${transactions.transferAccountId} in (select a.id from accounts a where a.kind = 'credit_card') then 'repayments'
      else 'transfers' end
  when ${transactions.amountCents} = 0 then 'zero'
  when ${transactions.categoryId} in (select c.id from categories c inner join category_groups g on g.id = c.group_id
    where g.is_income = 1) then 'income'
  when ${transactions.categoryId} in (select c.id from categories c inner join category_groups g on g.id = c.group_id
    where g.is_investing = 1) then 'investing'
  when ${transactions.amountCents} < 0 then 'gross'
  when ${transactions.categoryId} is null then 'income'
  else 'refunds' end`;

export const outgoingPayment = sql`${transactions.amountCents} < 0 and ${activityBucket} in ('gross', 'investing')`;

export function activityMetricPredicate(metric: ActivityMetric): SQL {
  return metric === "spending"
    ? sql`${activityBucket} in ('gross', 'refunds')`
    : sql`${activityBucket} = ${metric}`;
}
