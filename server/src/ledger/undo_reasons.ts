import { desc, eq, gt, sql } from "drizzle-orm";
import { changes, transactions } from "../db/schema.ts";
import type { DbOrTx } from "../repos/command.ts";
import { DomainError } from "../errors.ts";
import { type describeRow, type RowChange, rowId } from "./journal.ts";

const labels: Record<string, [string, string]> = {
  transactions: ["entry", "entries"], recurrences: ["bill", "bills"], accounts: ["account", "accounts"],
  categories: ["category", "categories"], category_groups: ["group", "groups"], budgets: ["plan amount", "plan amounts"],
  category_targets: ["target", "targets"], saved_reports: ["report", "reports"], payee_categories: ["remembered payee", "remembered payees"],
};

/** `deleted` when the row is gone, so there is nothing to open. An entry has its date, payee and amount, to tell it from others. */
type Blocker = { table: string; id: string; month?: string | null; deleted?: true;
  date?: string | null; payeeName?: string | null; amountCents?: number | null };

function reasons(blockers: Blocker[]) {
  const counts: Record<string, number> = {};
  for (const { table } of blockers) counts[table] = (counts[table] ?? 0) + 1;
  const list = Object.entries(counts).map(([table, n]) => {
    const [one, many] = labels[table] ?? ["row", "rows"];
    return n + " " + (n === 1 ? one : many);
  });
  return { what: new Intl.ListFormat("en").format(list), details: { counts, blockers } };
}

/** The change being undone, and who asks. */
export interface Later { id: number; actor?: string | null }

/** Who last changed these rows after `by.id`: "You", one name, or null when it was several people or is not known. */
function whoChanged(tx: DbOrTx, rows: RowChange[], by: Later): string | null {
  const left = new Set(rows.map(rowId));
  const actors = new Set<string | null>();
  for (const { id } of tx.select({ id: changes.id }).from(changes).where(gt(changes.id, by.id)).orderBy(desc(changes.id)).all()) {
    if (!left.size) break;
    const change = tx.select({ actor: changes.actor, rows: changes.rows }).from(changes).where(eq(changes.id, id)).get()!;
    if (change.rows.filter(row => left.delete(rowId(row))).length) actors.add(change.actor);
  }
  const [actor] = actors;
  if (left.size || actors.size !== 1 || !actor) return null;
  return actor === by.actor ? "You" : actor;
}

export function superseded(tx: DbOrTx, rows: (RowChange & { deleted: boolean })[], first: ReturnType<typeof describeRow>, by: Later) {
  const { what, details } = reasons(rows.map(({ table, after, before, deleted }): Blocker => {
    const saved = (after ?? before)!;
    // The amount it has now is the one the reader can find.
    const row = table === "transactions" && !deleted ? tx.select().from(transactions).where(eq(transactions.id, String(saved.id))).get()! : saved;
    const month = saved.month ?? saved.startMonth;
    return { table, id: String(saved.id ?? saved.categoryId ?? saved.normalizedPayee), ...(month && { month: String(month) }), ...(deleted && { deleted }),
      ...(table === "transactions" && { date: row.date as string, payeeName: row.payeeName as string | null, amountCents: row.amountCents as number }) };
  }));
  const gone = rows.filter(row => row.deleted).length;
  const did = !gone ? "changed" : gone === rows.length ? "deleted" : "changed or deleted";
  const who = whoChanged(tx, rows, by);
  const happened = who ? `${who} ${did} ${what}` : `${what} ${rows.length === 1 ? "was" : "were"} ${did}`;
  return new DomainError(`${happened} since then. Undo those changes first.`,
    409, "change_superseded", { ...details, row: first });
}

/** Only run after a failed undo, while its proposed rows are still visible. */
export function dependencies(tx: DbOrTx) {
  const entries = tx.all<Blocker>(sql`
    SELECT 'transactions' AS "table", id, date, payee_name AS payeeName, amount_cents AS amountCents FROM transactions
      WHERE account_id NOT IN (SELECT id FROM accounts) OR transfer_account_id IS NOT NULL AND transfer_account_id NOT IN (SELECT id FROM accounts)
        OR category_id IS NOT NULL AND category_id NOT IN (SELECT id FROM categories) OR recurrence_id IS NOT NULL AND recurrence_id NOT IN (SELECT id FROM recurrences)`);
  const blockers = entries.concat(tx.all<Blocker>(sql`
    SELECT 'recurrences' AS "table", id, NULL AS month FROM recurrences
      WHERE account_id NOT IN (SELECT id FROM accounts) OR category_id IS NOT NULL AND category_id NOT IN (SELECT id FROM categories)
    UNION ALL SELECT 'categories', id, NULL FROM categories WHERE group_id NOT IN (SELECT id FROM category_groups)
    UNION ALL SELECT 'budgets', category_id, month FROM budgets WHERE category_id NOT IN (SELECT id FROM categories)
    UNION ALL SELECT 'category_targets', category_id, start_month FROM category_targets WHERE category_id NOT IN (SELECT id FROM categories)
    UNION ALL SELECT 'payee_categories', normalized_payee, NULL FROM payee_categories WHERE category_id NOT IN (SELECT id FROM categories)`));
  const { what, details } = reasons(blockers);
  const message = what ? `Undo would leave ${what} with missing data. Undo the later changes first.`
    : "Later changes conflict with this one. Undo them first.";
  return new DomainError(message, 422, "projection_invalid", details);
}
