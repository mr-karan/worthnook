import { sql } from "drizzle-orm";
import type { DbOrTx } from "../repos/command.ts";
import { DomainError } from "../errors.ts";
import type { describeRow, RowChange } from "./journal.ts";

const labels: Record<string, [string, string]> = {
  transactions: ["entry", "entries"], recurrences: ["bill", "bills"], accounts: ["account", "accounts"],
  categories: ["category", "categories"], category_groups: ["group", "groups"], budgets: ["plan amount", "plan amounts"],
  category_targets: ["target", "targets"], saved_reports: ["report", "reports"], payee_categories: ["remembered payee", "remembered payees"],
};

type Blocker = { table: string; id: string; month?: string | null };

function reasons(blockers: Blocker[]) {
  const counts: Record<string, number> = {};
  for (const { table } of blockers) counts[table] = (counts[table] ?? 0) + 1;
  const list = Object.entries(counts).map(([table, n]) => {
    const [one, many] = labels[table] ?? ["row", "rows"];
    return n + " " + (n === 1 ? one : many);
  });
  return { what: new Intl.ListFormat("en").format(list), details: { counts, blockers } };
}

export function superseded(rows: RowChange[], first: ReturnType<typeof describeRow>) {
  const { what, details } = reasons(rows.map(({ table, after, before }) => {
    const row = (after ?? before)!;
    const month = row.month ?? row.startMonth;
    return { table, id: String(row.id ?? row.categoryId ?? row.normalizedPayee), ...(month && { month: String(month) }) };
  }));
  return new DomainError(`Someone changed or deleted ${what} since then. Undo those changes first.`,
    409, "change_superseded", { ...details, row: first });
}

/** Only run after a failed undo, while its proposed rows are still visible. */
export function dependencies(tx: DbOrTx) {
  const blockers = tx.all<Blocker>(sql`
    SELECT 'transactions' AS "table", id, NULL AS month FROM transactions
      WHERE account_id NOT IN (SELECT id FROM accounts) OR transfer_account_id IS NOT NULL AND transfer_account_id NOT IN (SELECT id FROM accounts)
        OR category_id IS NOT NULL AND category_id NOT IN (SELECT id FROM categories) OR recurrence_id IS NOT NULL AND recurrence_id NOT IN (SELECT id FROM recurrences)
    UNION ALL SELECT 'recurrences', id, NULL FROM recurrences
      WHERE account_id NOT IN (SELECT id FROM accounts) OR category_id IS NOT NULL AND category_id NOT IN (SELECT id FROM categories)
    UNION ALL SELECT 'categories', id, NULL FROM categories WHERE group_id NOT IN (SELECT id FROM category_groups)
    UNION ALL SELECT 'budgets', category_id, month FROM budgets WHERE category_id NOT IN (SELECT id FROM categories)
    UNION ALL SELECT 'category_targets', category_id, start_month FROM category_targets WHERE category_id NOT IN (SELECT id FROM categories)
    UNION ALL SELECT 'payee_categories', normalized_payee, NULL FROM payee_categories WHERE category_id NOT IN (SELECT id FROM categories)`);
  const { what, details } = reasons(blockers);
  const message = what ? `Undo would leave ${what} with missing data. Undo the later changes first.`
    : "Later changes conflict with this one. Undo them first.";
  return new DomainError(message, 422, "projection_invalid", details);
}
