import type { Database, Statement } from "bun:sqlite";

import type { DbOrTx } from "../repos/command.ts";
import { scopedChecks, type Subject, validateProjectedState } from "./integrity.ts";

// Lets a command validate only what it touched. By induction: if the last state this connection validated held every
// rule, only rows written since then, and rows that refer to them, can break one.
//
// - TEMP triggers record every row written on this connection, inside or outside a command. A rollback undoes the record too.
// - Each rule reads one row plus whether the rows it refers to exist, or one transfer. So a written row needs its own
//   checks, a written leg needs its old and new transfer checked, and a parent that disappears needs a full check.
// - `readMarks` changes when another connection commits, when any schema changes (which can drop a trigger) or when
//   REPLACE stops firing delete triggers. The next command then runs the full check and reinstalls the triggers.
// - The scoped checks only ever accept. When one finds a problem the full check decides and words the reason.

type RowWrite = "INSERT" | "UPDATE" | "DELETE";

/** Recorded when a row others may refer to is deleted or renamed. */
const PARENT_GONE = "parent_gone";

// No unique key: an outer INSERT OR ABORT would override OR IGNORE here and fail the caller's write on a duplicate.
const TOUCHED_TABLE = "CREATE TEMP TABLE IF NOT EXISTS touched_rows (subject TEXT, key TEXT, month TEXT)";

const record = (subject: string, key: string, when = "true") =>
  `INSERT INTO touched_rows (subject, key) SELECT '${subject}', ${key} WHERE ${when};`;
const recordTransfer = (row: "NEW" | "OLD") =>
  record("transfers", `${row}.transfer_group_id`, `${row}.transfer_group_id IS NOT NULL`);
const recordBudget = "INSERT INTO touched_rows (subject, key, month) VALUES ('budgets', NEW.category_id, NEW.month);";

const parentGone = {
  UPDATE: record(PARENT_GONE, "OLD.id", "OLD.id IS NOT NEW.id"),
  DELETE: record(PARENT_GONE, "OLD.id"),
};
const parent = (table: Subject) => ({
  INSERT: record(table, "NEW.id"),
  UPDATE: record(table, "NEW.id") + parentGone.UPDATE,
  DELETE: parentGone.DELETE,
});
const child = (table: Subject, key: string) => ({ INSERT: record(table, key), UPDATE: record(table, key) });

const TRIGGERS: Record<string, Partial<Record<RowWrite, string>>> = {
  accounts: parent("accounts"),
  categories: parent("categories"),
  recurrences: parent("recurrences"),
  // A group has no rule of its own.
  category_groups: parentGone,
  budgets: { INSERT: recordBudget, UPDATE: recordBudget },
  category_targets: child("category_targets", "NEW.category_id"),
  payee_categories: child("payee_categories", "NEW.normalized_payee"),
  transactions: {
    INSERT: record("transactions", "NEW.id") + recordTransfer("NEW"),
    UPDATE: record("transactions", "NEW.id") + recordTransfer("OLD") + recordTransfer("NEW"),
    DELETE: recordTransfer("OLD"),
  },
};

const among = (column: string, subject: Subject, key = "key") =>
  `${column} IN (SELECT ${key} FROM touched_rows WHERE subject = '${subject}')`;

export const TOUCHED_CHECKS = scopedChecks({
  accounts: among("r.id", "accounts"),
  budgets: among("(r.category_id, r.month)", "budgets", "key, month"),
  categories: among("r.id", "categories"),
  category_targets: among("r.category_id", "category_targets"),
  payee_categories: among("r.normalized_payee", "payee_categories"),
  recurrences: among("r.id", "recurrences"),
  transactions: among("r.id", "transactions"),
  transfers: among("r.transfer_group_id", "transfers"),
});

const MARKS = [
  "PRAGMA main.data_version",
  "PRAGMA main.schema_version",
  "PRAGMA temp.schema_version",
  "PRAGMA recursive_triggers",
];

type Prepared = {
  subjects: Statement;
  checks: { subject: Subject; statement: Statement }[];
  clear: Statement;
};

class ConnectionValidator {
  /** The marks at the last commit whose state is known to hold every rule. */
  private validAt: string | null = null;
  private pending: string | null = null;
  private readonly marks: Statement[];
  private prepared: Prepared | null = null;

  constructor(private readonly sqlite: Database) {
    this.marks = MARKS.map((pragma) => sqlite.prepare(pragma));
  }

  // Read inside the transaction, so the marks describe the snapshot being validated.
  private readMarks(): string {
    return this.marks.map((mark) => mark.values()[0]?.[0]).join();
  }

  private touchedRowsHold({ subjects, checks }: Prepared): boolean {
    const touched = new Set(subjects.values().map(([subject]) => subject));
    if (touched.has(PARENT_GONE)) return false;
    return checks.every(({ subject, statement }) => !touched.has(subject) || statement.values().length === 0);
  }

  private install(): Prepared {
    // Without this, a row deleted by REPLACE fires no delete trigger.
    this.sqlite.run("PRAGMA recursive_triggers = ON");
    this.sqlite.run(TOUCHED_TABLE);
    for (const [table, writes] of Object.entries(TRIGGERS)) {
      for (const [write, body] of Object.entries(writes)) {
        const name = `touched_${table}_${write.toLowerCase()}`;
        // Recreated, not kept: a trigger follows its table through a rename.
        this.sqlite.run(`DROP TRIGGER IF EXISTS temp.${name}`);
        this.sqlite.run(`CREATE TEMP TRIGGER ${name} AFTER ${write} ON main.${table} BEGIN ${body} END`);
      }
    }
    return (this.prepared ??= {
      subjects: this.sqlite.prepare("SELECT DISTINCT subject FROM touched_rows"),
      checks: TOUCHED_CHECKS.map(({ subject, sql }) => ({ subject, statement: this.sqlite.prepare(sql) })),
      clear: this.sqlite.prepare("DELETE FROM touched_rows"),
    });
  }

  validate(tx: DbOrTx): void {
    this.pending = null;
    const marks = this.readMarks();
    if (this.prepared !== null && marks === this.validAt) {
      if (!this.touchedRowsHold(this.prepared)) validateProjectedState(tx);
      this.prepared.clear.run();
      this.pending = marks;
      return;
    }
    validateProjectedState(tx);
    this.install().clear.run();
    this.pending = this.readMarks();
  }

  /** Only a commit makes the validated state the new baseline. After a rollback the old baseline and its record still stand. */
  committed(): void {
    this.validAt = this.pending;
  }
}

const validators = new WeakMap<Database, ConnectionValidator>();

const FULL_CHECK = { validate: validateProjectedState, committed: () => {} };

/** Call before the command's transaction opens. */
export function commandValidation(db: DbOrTx): { validate(tx: DbOrTx): void; committed(): void } {
  // Inside someone else's transaction the command does not decide the commit, so it cannot set the baseline.
  if (!("$client" in db) || db.$client.inTransaction) return FULL_CHECK;
  let validator = validators.get(db.$client);
  if (!validator) validators.set(db.$client, (validator = new ConnectionValidator(db.$client)));
  return validator;
}
