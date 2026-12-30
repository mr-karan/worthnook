import { getTableColumns, getTableName, type SQL, sql } from "drizzle-orm";
import { getTableConfig, type SQLiteTable } from "drizzle-orm/sqlite-core";

import { type Later, superseded } from "./undo_reasons.ts";
import * as schema from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import type { DbOrTx } from "../repos/command.ts";

type Values = Record<string, string | number | null>;
/** One row's net change. `before` is null for a new row, `after` for a deleted one. */
export interface RowChange { table: string; before: Values | null; after: Values | null;
  /** The rowid of a deleted row whose table sorts ties by it, so undo puts it back in the same place. */
  place?: number }

const TABLES = new Map([
  schema.settings, schema.accounts, schema.categoryGroups, schema.categories, schema.categoryTargets, schema.budgets,
  schema.transactions, schema.recurrences, schema.payeeCategories, schema.bootstrapReceipts, schema.savedReports,
].map((table: SQLiteTable) => {
  const columns = Object.entries(getTableColumns(table)).map(([field, column]) => ({
    field, name: column.name, primary: column.primary, fallback: column.notNull && typeof column.default !== "object" ? column.default as string | number | undefined : undefined,
  }));
  const composite = getTableConfig(table).primaryKeys[0]?.columns.map(column => column.name);
  return [getTableName(table), { columns, key: columns.filter(c => composite ? composite.includes(c.name) : c.primary) }] as const;
}));

/** Lists where many rows share one sort order. */
const PLACED = new Set(["categories", "category_groups"]);

const installed = new WeakSet<DbOrTx>();

/** Temporary triggers see every ledger write on this connection, so no writer can forget to record one. */
function install(db: DbOrTx) {
  if (installed.has(db)) return;
  db.run(sql`CREATE TEMP TABLE IF NOT EXISTS journal_rows (seq INTEGER PRIMARY KEY, tbl TEXT, before TEXT, after TEXT, place INTEGER)`);
  for (const [table, { columns }] of TABLES) {
    const image = (row: string) => `json_object(${columns.map(c => `'${c.field}', ${row}."${c.name}"`).join(", ")})`;
    for (const [event, before, after] of [["INSERT", "NULL", image("NEW")], ["UPDATE", image("OLD"), image("NEW")], ["DELETE", image("OLD"), "NULL"]]) {
      db.run(sql.raw(`CREATE TEMP TRIGGER IF NOT EXISTS journal_${table}_${event} AFTER ${event} ON main.${table}
        BEGIN INSERT INTO journal_rows (tbl, before, after, place)
          VALUES ('${table}', ${before}, ${after}, ${event === "DELETE" && PLACED.has(table) ? "OLD.rowid" : "NULL"}); END`));
    }
  }
  installed.add(db);
}

export function startJournal(db: DbOrTx) {
  install(db);
  db.run(sql`DELETE FROM journal_rows`);
}

/** The same row has the same text in every change. */
export const rowId = ({ table, before, after }: RowChange) =>
  table + JSON.stringify((TABLES.get(table)?.key ?? []).map(c => (before ?? after)![c.field]));

/** The net change to each row since `startJournal`. */
export function readJournal(db: DbOrTx): RowChange[] {
  const net = new Map<string, RowChange>();
  for (const { tbl, before, after, place } of db.all<{ tbl: string; before: string | null; after: string | null; place: number | null }>(
    sql`SELECT tbl, before, after, place FROM journal_rows ORDER BY seq`)) {
    const row: RowChange = { table: tbl, before: before && JSON.parse(before), after: after && JSON.parse(after), ...(place !== null && { place }) };
    const id = rowId(row);
    const first = net.get(id);
    if (first) net.set(id, { ...row, before: first.before });
    else net.set(id, row);
  }
  return [...net.values()].filter(({ before, after }) => JSON.stringify(before) !== JSON.stringify(after));
}

const changedFields = ({ before, after }: RowChange) =>
  Object.keys((after ?? before)!).filter(field => field !== "updatedAt" && before?.[field] !== after?.[field]);

/** What a reader needs: the row's name or key, and only the fields that differ. */
export function describeRow(row: RowChange) {
  const { table, before, after } = row;
  const full = (after ?? before)!;
  // A newer version may have saved rows in a table this one does not have.
  const key = Object.fromEntries((TABLES.get(table)?.key ?? []).map(c => [c.field, full[c.field]]));
  const pick = (values: Values | null) => values && Object.fromEntries(changedFields(row)
    .filter(field => !(field in key) && (before && after || values[field] !== null)).map(field => [field, values[field]]));
  return {
    table, key,
    ...(full.name ?? full.payeeName ? { name: full.name ?? full.payeeName } : {}),
    // An edit says only what differs, and the amount tells apart two entries of one payee.
    ...(table === "transactions" && before && after && { amountCents: full.amountCents }), before: pick(before), after: pick(after),
  };
}

/** A row saved while a column still allowed null takes that column's default. */
function upgrade(table: string, values: Values | null) {
  return values && Object.fromEntries(Object.entries(values).map(([field, value]) =>
    [field, value ?? TABLES.get(table)!.columns.find(c => c.field === field)?.fallback ?? null]));
}

/** Put rows back, refusing if a field this change set has moved on since. With `skipGone`, a row that is gone by now stays gone. */
export function restoreRows(tx: DbOrTx, rows: RowChange[], by: Later, skipGone = false) {
  const unknown = rows.find(row => !TABLES.has(row.table));
  if (unknown) throw new DomainError("A newer version of Worthnook made this change. Update Worthnook to undo it.", 409, "change_from_newer_version", { table: unknown.table });
  const conflicts: (RowChange & { deleted: boolean })[] = [];
  for (const saved of rows) {
    const row = { table: saved.table, before: upgrade(saved.table, saved.before), after: upgrade(saved.table, saved.after) };
    const { columns, key } = TABLES.get(row.table)!;
    const table = sql.identifier(row.table);
    const full = (row.after ?? row.before)!;
    const and = (parts: SQL[]) => sql.join(parts, sql` AND `);
    const set = (fields: typeof columns, values: Values) => fields.map(c => sql`${sql.identifier(c.name)} IS ${values[c.field]}`);
    const where = and(set(key, full));
    const changed = changedFields(row);
    const fields = columns.filter(c => changed.includes(c.field) || (row.table === "payee_categories" && c.field === "categoryId"));
    const exists = () => tx.all(sql`SELECT 1 FROM ${table} WHERE ${where}`).length > 0;
    const same = row.after ? tx.all(sql`SELECT 1 FROM ${table} WHERE ${and(set([...key, ...fields], row.after))}`).length > 0 : !exists();
    if (!same) {
      const deleted = !exists();
      if (row.table !== "payee_categories" && !(skipGone && deleted)) conflicts.push({ ...row, deleted });
      continue;
    }
    const { before } = row;
    if (!before) tx.run(sql`DELETE FROM ${table} WHERE ${where}`);
    else if (!row.after) {
      // A row saved by an older version lacks newer columns, which take their defaults.
      const known = columns.filter(c => c.field in before);
      const place = saved.place !== undefined && !tx.all(sql`SELECT 1 FROM ${table} WHERE rowid = ${saved.place}`).length ? [saved.place] : [];
      tx.run(sql`INSERT INTO ${table} (${sql.join([...place.map(() => sql`rowid`), ...known.map(c => sql.identifier(c.name))], sql`, `)})
        VALUES (${sql.join([...place, ...known.map(c => before[c.field])].map(value => sql`${value}`), sql`, `)})`);
    } else {
      const restored = columns.filter(c => c.field === "updatedAt" || fields.includes(c));
      tx.run(sql`UPDATE ${table} SET ${sql.join(restored.map(c => sql`${sql.identifier(c.name)} = ${before[c.field]}`), sql`, `)} WHERE ${where}`);
    }
  }
  if (conflicts.length) throw superseded(tx, conflicts, describeRow(conflicts[0]!), by);
  const removed = rows.flatMap(r => r.table === "categories" && !r.before ? [r.after!.id] : []);
  if (removed.length) tx.run(sql`DELETE FROM payee_categories WHERE category_id IN (SELECT value FROM json_each(${JSON.stringify(removed)}))`);
}
