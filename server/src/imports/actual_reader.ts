/**
 * Reads one Actual export from stdin and writes its rows as JSON to stdout.
 * The file may come from a stranger, so this runs as its own process, without the ledger, its settings or its secrets.
 * Everything stays in memory: no temporary file is written, so none is left behind.
 */
import { Database } from "bun:sqlite";
import { writeSync } from "node:fs";
import { crc32, inflateRawSync } from "node:zlib";

const MB = 1024 * 1024, unpacked = 64 * MB;
// A full 25,000 entries come to about 6 MB.
const mostText = 24 * MB;

function stop(error: "not_actual" | "too_large" | "too_many_entries" | "unknown_version" | "damaged"): never {
  writeSync(1, JSON.stringify({ error }));
  process.exit(0);
}

/** The one db.sqlite in the zip, unpacked in memory. No file is written, so the names in the zip can do no harm. */
function database(zip: Buffer) {
  const end = zip.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
  if (end < 0 || end + 22 > zip.length) stop("not_actual");
  let at = zip.readUInt32LE(end + 16), found: Buffer | undefined;
  const files = zip.readUInt16LE(end + 10);
  if (files > 100) stop("not_actual");
  for (let left = files; left > 0; left--) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) stop("damaged");
    const nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    // Only this one is read. Folders in its name mean nothing here, and a second one is refused.
    if (name.split("/").at(-1) === "db.sqlite") {
      const method = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 20), local = zip.readUInt32LE(at + 42);
      if (found || zip.readUInt16LE(at + 8) & 1 || (method !== 0 && method !== 8)) stop("damaged");
      if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) stop("damaged");
      if (zip.readUInt32LE(at + 24) > unpacked) stop("too_large");
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);
      try {
        found = method ? inflateRawSync(data, { maxOutputLength: unpacked }) : Buffer.from(data);
      } catch (error) {
        stop((error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" ? "too_large" : "damaged");
      }
      if (crc32(found) !== zip.readUInt32LE(at + 16)) stop("damaged");
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  if (!found || found.toString("latin1", 0, 16) !== "SQLite format 3\0") stop("not_actual");
  // A copy taken in write-ahead mode cannot be opened from memory. Both bytes at 1 is the ordinary mode.
  found[18] = found[19] = 1;
  return found;
}

/** The columns that are read, by the only type of value each may hold besides null. */
const needed: Record<string, { text?: string; integer?: string; number?: string }> = {
  accounts: { text: "id name", integer: "offbudget closed tombstone", number: "sort_order" },
  category_groups: { text: "id name", integer: "is_income tombstone hidden", number: "sort_order" },
  categories: { text: "id name cat_group", integer: "tombstone hidden", number: "sort_order" },
  category_mapping: { text: "id transferId" }, payee_mapping: { text: "id targetId" }, payees: { text: "id name transfer_acct" },
  transactions: { text: "id parent_id acct category description notes transferred_id",
    integer: "isParent isChild amount date starting_balance_flag tombstone cleared", number: "sort_order" },
  zero_budgets: { text: "category", integer: "month amount carryover" }, zero_budget_months: { text: "id", integer: "buffered" },
  preferences: { text: "id value" }, schedules: { text: "id", integer: "tombstone" }, rules: { text: "id", integer: "tombstone" },
};
const allowed = { text: "'text', 'null'", integer: "'integer', 'null'", number: "'integer', 'real', 'null'" };

function read(db: Database) {
  db.run("PRAGMA trusted_schema = OFF");
  db.run("PRAGMA cell_size_check = ON");
  db.run("PRAGMA temp_store = MEMORY");
  db.run(`PRAGMA hard_heap_limit = ${unpacked + 96 * MB}`);
  for (const [table, types] of Object.entries(needed)) {
    // Only ordinary tables with stored columns. A view, a virtual table, a trigger or a computed column would bring SQL of the file's own.
    const kind = db.query<{ type: string }, []>(`PRAGMA main.table_list(${table})`).all();
    const made = db.query<{ type: string; rootpage: number }, [string]>("SELECT type, rootpage FROM main.sqlite_master WHERE lower(name) = ?").all(table);
    const triggers = db.query("SELECT 1 FROM main.sqlite_master WHERE type = 'trigger' AND lower(tbl_name) = ?").get(table);
    if (kind.length !== 1 || kind[0]!.type !== "table" || made.length !== 1 || made[0]!.type !== "table" || !made[0]!.rootpage || triggers) stop("unknown_version");
    const stored = db.query<{ name: string; hidden: number }, []>(`PRAGMA main.table_xinfo(${table})`).all();
    const columns = Object.entries(types).flatMap(([type, names]) => names.split(" ").map(name => ({ name, type: type as keyof typeof allowed })));
    if (stored.some(c => c.hidden) || columns.some(({ name }) => !stored.some(c => c.name === name))) stop("unknown_version");
    if (db.query(`SELECT 1 FROM ${table} WHERE ${columns.map(c => `typeof(${c.name}) NOT IN (${allowed[c.type]})`).join(" OR ")} LIMIT 1`).get()) stop("damaged");
  }
  let size = 0;
  // Counted row by row, so a small file that repeats a long text stops here and not when the memory is full.
  const rows = <T = unknown>(sql: string, limit: number) => {
    const found: T[] = [];
    for (const row of db.query<T, []>(`${sql} LIMIT ${limit + 1}`).iterate()) {
      if (found.push(row) > limit) stop("too_many_entries");
      if ((size += JSON.stringify(row).length) > mostText) stop("too_large");
    }
    return found;
  };
  const id = (column: string) => `substr(${column}, 1, 100)`, name = (column: string) => `substr(trim(${column}), 1, 201)`;
  const counted = (sql: string) => db.query<{ n: number }, []>(`SELECT count(*) AS n FROM ${sql}`).get()!.n;
  const preference = (key: string) => db.query<{ value: string }, [string]>("SELECT substr(value, 1, 100) AS value FROM preferences WHERE id = ?").get(key)?.value ?? null;
  // The same rows as Actual's own view of the live entries.
  const live = `FROM transactions t LEFT JOIN transactions p ON p.id = t.parent_id AND t.isChild = 1
    WHERE ifnull(t.tombstone, 0) = 0 AND t.date IS NOT NULL AND t.acct IS NOT NULL AND (ifnull(t.isChild, 0) = 0 OR p.tombstone = 0)`;
  const entries = rows<{ id: string }>(`SELECT ${id("t.id")} AS id, ifnull(t.isParent, 0) AS isParent, iif(t.isChild = 1, ${id("t.parent_id")}, NULL) AS parentId,
      ${id("t.acct")} AS accountId, ${id("t.category")} AS categoryId, ifnull(t.amount, 0) AS amount, t.date AS date,
      substr(t.notes, 1, 2001) AS notes, ifnull(t.starting_balance_flag, 0) AS isOpening, ${id("t.transferred_id")} AS otherId,
      ifnull(t.cleared, 0) AS cleared, ${name("y.name")} AS payee, ${id("y.transfer_acct")} AS payeeAccountId
    ${live.replace("WHERE", "LEFT JOIN payee_mapping m ON m.id = t.description LEFT JOIN payees y ON y.id = ifnull(m.targetId, t.description) WHERE")}
    ORDER BY t.date, t.sort_order DESC, t.id`, 50_000);
  // Actual's own tables can't repeat an ID. A file that does would count an entry twice.
  if (new Set(entries.map(e => e.id)).size !== entries.length) stop("damaged");
  return {
    entries,
    budgetType: preference("budgetType"),
    currency: preference("flags.currency") === "true" ? preference("defaultCurrencyCode") : null,
    accounts: rows(`SELECT ${id("id")} AS id, ${name("name")} AS name, ifnull(offbudget, 0) AS offBudget, ifnull(closed, 0) AS closed
      FROM accounts WHERE ifnull(tombstone, 0) = 0 ORDER BY sort_order, id`, 1000),
    groups: rows(`SELECT ${id("id")} AS id, ${name("name")} AS name, ifnull(is_income, 0) AS isIncome, ifnull(hidden, 0) AS hidden
      FROM category_groups WHERE ifnull(tombstone, 0) = 0 ORDER BY is_income DESC, sort_order, id`, 1000),
    categories: rows(`SELECT ${id("id")} AS id, ${name("name")} AS name, ${id("cat_group")} AS groupId, ifnull(hidden, 0) AS hidden
      FROM categories WHERE ifnull(tombstone, 0) = 0 ORDER BY sort_order, id`, 5000),
    merged: rows(`SELECT ${id("id")} AS id, ${id("transferId")} AS target FROM category_mapping WHERE id <> transferId`, 5000),
    assigned: rows(`SELECT month, ${id("category")} AS categoryId, ifnull(amount, 0) AS amount, ifnull(carryover, 0) AS carries
      FROM zero_budgets WHERE category IS NOT NULL AND (ifnull(amount, 0) <> 0 OR ifnull(carryover, 0) <> 0) ORDER BY month, category`, 100_000),
    held: rows(`SELECT ${id("id")} AS month, buffered AS amount FROM zero_budget_months WHERE ifnull(buffered, 0) <> 0`, 5000),
    schedules: counted("schedules WHERE ifnull(tombstone, 0) = 0"), rules: counted("rules WHERE ifnull(tombstone, 0) = 0"),
  };
}

const bytes = database(Buffer.from(await Bun.stdin.arrayBuffer()));
try {
  process.stdout.write(JSON.stringify(read(Database.deserialize(bytes, { readonly: true }))));
} catch (error) {
  stop(/memory|too big/i.test(String(error)) ? "too_large" : "damaged");
}
