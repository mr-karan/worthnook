import { eq, sql } from "drizzle-orm";
import { beforeEach, expect, test } from "vitest";

import * as schema from "./schema.ts";
import type { Db } from "./index.ts";
import { isValidYm, isValidYmd } from "../time.ts";
import { validateProjectedState } from "./integrity.ts";
import { migratedTestDb } from "./test_database.ts";

let db: Db;

beforeEach(() => {
  db = migratedTestDb();
});

const base = {
  date: "2026-07-22",
  cleared: false,
  origin: "manual",
} satisfies Partial<schema.NewTransaction>;

test("transfer mirroring is a structural invariant, not a derived projection", () => {
  // A transfer leg's amount is authoritative (mirrored by transfers.ts#propagateEdit); a diverged pair is rejected, not converged.
  db.insert(schema.accounts)
    .values([
      { id: "a1", name: "Checking", kind: "checking" },
      { id: "a2", name: "Savings", kind: "checking" },
    ])
    .run();

  db.insert(schema.transactions)
    .values([
      {
        ...base,
        id: "legA",
        accountId: "a1",
        transferAccountId: "a2",
        transferGroupId: "tg1",
        amountCents: -10_000,
        categoryId: null,
      },
      {
        ...base,
        id: "legB",
        accountId: "a2",
        transferAccountId: "a1",
        transferGroupId: "tg1",
        amountCents: 10_000,
        categoryId: null,
      },
    ])
    .run();
  expect(() => validateProjectedState(db)).not.toThrow();

  db.update(schema.transactions)
    .set({ amountCents: -25_000 })
    .where(eq(schema.transactions.id, "legA"))
    .run();
  expect(() => validateProjectedState(db)).toThrow(
    /transfer tg1 legs do not mirror each other/,
  );
});

test("money and structural invariants named in the ledger contract fail closed", () => {
  db.insert(schema.accounts)
    .values({ id: "a1", name: "A", kind: "checking" })
    .run();
  const txn = (over: Record<string, unknown>) => {
    db.delete(schema.transactions).run();
    db.insert(schema.transactions)
      .values({ ...base, accountId: "a1", id: "t1", amountCents: -100, ...over } as typeof schema.transactions.$inferInsert)
      .run();
  };

  txn({ origin: "transfer" });
  expect(() => validateProjectedState(db)).toThrow(/origin transfer but is not a transfer leg/);

  txn({ transferGroupId: "g1" });
  expect(() => validateProjectedState(db)).toThrow(/must set transferAccountId and transferGroupId together/);

  txn({ recurrenceId: "gone" });
  expect(() => validateProjectedState(db)).toThrow(/recurrenceId references missing entity gone/);

  txn({ date: "2026-02-30" });
  expect(() => validateProjectedState(db)).toThrow(/not a real YYYY-MM-DD date/);
});

// integer() is an SQLite affinity, not a constraint, so a 0.5 stored by a writer that bypasses request schemas needs this rule.

test("a fractional transaction amount is refused and really is stored as a REAL", () => {
  db.insert(schema.accounts)
    .values({ id: "a1", name: "Checking", kind: "checking" })
    .run();
  db.insert(schema.transactions)
    .values({ ...base, id: "t1", accountId: "a1", amountCents: 0.5 })
    .run();

  const stored = db.all<{ amount_cents: number; kind: string }>(
    sql`select amount_cents, typeof(amount_cents) as kind from transactions where id = 't1'`,
  );
  expect(stored[0]).toEqual({ amount_cents: 0.5, kind: "real" });

  expect(() => validateProjectedState(db)).toThrow(
    /transactions\/t1\.amountCents must be a whole number of minor units/,
  );
});

test("an amount past 2^53 is refused because its low digits are already gone", () => {
  db.insert(schema.accounts)
    .values({ id: "a1", name: "Checking", kind: "checking" })
    .run();
  db.insert(schema.transactions)
    .values({ ...base, id: "t1", accountId: "a1", amountCents: 2 ** 53 })
    .run();
  expect(() => validateProjectedState(db)).toThrow(
    /transactions\/t1\.amountCents must be a whole number of minor units/,
  );
});

test("zero stays a legal amount", () => {
  db.insert(schema.accounts)
    .values({ id: "a1", name: "Checking", kind: "checking" })
    .run();
  db.insert(schema.transactions)
    .values({ ...base, id: "t1", accountId: "a1", amountCents: 0 })
    .run();
  expect(() => validateProjectedState(db)).not.toThrow();
});

test("fractional account balances, budgets and recurrences are refused", () => {
  db.insert(schema.accounts)
    .values({ id: "a1", name: "Checking", kind: "checking" })
    .run();
  db.insert(schema.categoryGroups).values({ id: "g1", name: "Living" }).run();
  db.insert(schema.categories)
    .values({ id: "c1", name: "Groceries", groupId: "g1" })
    .run();

  db.update(schema.accounts)
    .set({ openingBalanceCents: 10.5 })
    .where(eq(schema.accounts.id, "a1"))
    .run();
  expect(() => validateProjectedState(db)).toThrow(
    /accounts\/a1\.openingBalanceCents must be a whole number of minor units/,
  );
  db.update(schema.accounts)
    .set({ openingBalanceCents: 10 })
    .where(eq(schema.accounts.id, "a1"))
    .run();

  db.insert(schema.budgets)
    .values({ categoryId: "c1", month: "2026-07", assignedCents: 99.9 })
    .run();
  expect(() => validateProjectedState(db)).toThrow(
    /budgets\/c1\/2026-07\.assignedCents must be a whole number of minor units/,
  );
  db.delete(schema.budgets).run();

  db.insert(schema.recurrences)
    .values({
      id: "r1",
      name: "Rent",
      accountId: "a1",
      amountCents: -1234.5,
      cadence: "monthly",
      nextDueDate: "2026-08-01",
    })
    .run();
  expect(() => validateProjectedState(db)).toThrow(
    /recurrences\/r1\.amountCents must be a non-zero whole number of minor units/,
  );
});

test("only a credit card may carry a statement or payment due day", () => {
  db.insert(schema.accounts)
    .values({ id: "card", name: "Card", kind: "credit_card", statementDay: 31, paymentDueDay: 20 })
    .run();
  expect(() => validateProjectedState(db)).not.toThrow();
  db.insert(schema.accounts)
    .values({ id: "chk", name: "Checking", kind: "checking", paymentDueDay: 5 })
    .run();
  expect(() => validateProjectedState(db)).toThrow(/accounts\/chk .* not a credit_card/);
});

test("the database refuses a billing day outside 1..31", () => {
  expect(() =>
    db.insert(schema.accounts)
      .values({ id: "card", name: "Card", kind: "credit_card", statementDay: 32 })
      .run(),
  ).toThrow(/accounts_statement_day_valid/);
});

test.each([
  "0000-02-29", "0099-02-28", "1900-02-29", "2000-02-29", "2024-02-29",
  "2026-02-29", "2026-04-31", "2026-00-01", "2026-13-01", "2026-01-00",
  "2026-2-01", "2026-01-01T00:00:00", "9999-12-31",
])("SQL date validation agrees with the civil calendar for %s", (date) => {
  db.insert(schema.accounts).values({ id: "bank", name: "Bank" }).run();
  db.insert(schema.transactions).values({ id: "dated", accountId: "bank", amountCents: 0, date }).run();
  if (isValidYmd(date)) expect(() => validateProjectedState(db)).not.toThrow();
  else expect(() => validateProjectedState(db)).toThrow(/not a real YYYY-MM-DD/);
});

test.each(["0000-01", "2026-00", "2026-13", "2026-07", "0099-02", "9999-12"])("SQL month validation agrees with the shared calendar check for %s", (month) => {
  db.insert(schema.categoryGroups).values({ id: "group", name: "Group" }).run();
  db.insert(schema.categories).values({ id: "category", groupId: "group", name: "Category" }).run();
  db.insert(schema.budgets).values({ categoryId: "category", month, assignedCents: 100 }).run();
  if (isValidYm(month)) expect(() => validateProjectedState(db)).not.toThrow();
  else expect(() => validateProjectedState(db)).toThrow(/month is not a real YYYY-MM month/);
});

test("recurrence shapes are checked: weekly has no anchor, reminders stay in range, the account must exist", () => {
  db.insert(schema.accounts).values({ id: "bank", name: "Bank" }).run();
  const bill = (over: Partial<typeof schema.recurrences.$inferInsert>) => {
    db.delete(schema.recurrences).run();
    db.insert(schema.recurrences).values({
      id: "r1", name: "Gym", accountId: "bank", amountCents: -1500_00, cadence: "monthly", nextDueDate: "2026-08-31", ...over,
    }).run();
  };
  bill({ anchorDay: 31 });
  expect(() => validateProjectedState(db)).not.toThrow();
  bill({ cadence: "weekly", anchorDay: 3 });
  expect(() => validateProjectedState(db)).toThrow(/weekly and cannot set anchorDay/);
  bill({ remindDaysBefore: 31 });
  expect(() => validateProjectedState(db)).toThrow(/remindDaysBefore must be between 0 and 30/);
  bill({ nextDueDate: "2026-02-30" });
  expect(() => validateProjectedState(db)).toThrow(/nextDueDate is not a real YYYY-MM-DD date/);
  bill({ accountId: "gone" });
  expect(() => validateProjectedState(db)).toThrow(/recurrences\/r1\.accountId references missing entity gone/);
  expect(() => db.insert(schema.recurrences).values({
    id: "r2", name: "Daily", accountId: "bank", amountCents: -1, cadence: "daily" as never, nextDueDate: "2026-08-01",
  }).run()).toThrow(/recurrences_cadence_valid/);
});

test("payee memory must point at a live category", () => {
  db.insert(schema.payeeCategories).values({ normalizedPayee: "swiggy", categoryId: "gone" }).run();
  expect(() => validateProjectedState(db)).toThrow(/payee_categories\/swiggy references missing category gone/);
});

test("the database refuses an account kind outside the four and a last4 that is not 1-4 digits", () => {
  expect(() => db.insert(schema.accounts).values({ id: "x", name: "Loan", kind: "loan" as never }).run()).toThrow(/accounts_kind_valid/);
  expect(() => db.insert(schema.accounts).values({ id: "y", name: "Card", last4: "12345" }).run()).toThrow(/accounts_last4_valid/);
  expect(() => db.insert(schema.accounts).values({ id: "z", name: "Card", last4: "77a0" }).run()).toThrow(/accounts_last4_valid/);
  db.insert(schema.accounts).values({ id: "ok", name: "Card", kind: "credit_card", last4: "7730" }).run();
});

test.each([
  { patch: { accountId: "missing" }, field: "accountId", entity: "entity" },
  { patch: { categoryId: "missing" }, field: "categoryId", entity: "entity" },
  { patch: { transferAccountId: "missing" }, field: "transferAccountId", entity: "entity" },
])("transaction reference errors retain the field and missing id: $field", ({ patch, field, entity }) => {
  db.insert(schema.accounts).values({ id: "bank", name: "Bank" }).run();
  db.insert(schema.transactions).values({ id: "row", accountId: "bank", date: "2026-07-22", amountCents: 0, ...patch }).run();
  expect(() => validateProjectedState(db)).toThrow(`transactions/row.${field} references missing ${entity} missing`);
});

const invalidEdits = [
  "UPDATE transactions SET account_id='gone' WHERE id='a'",
  "UPDATE transactions SET category_id='gone' WHERE id='a'",
  "UPDATE transactions SET recurrence_id='gone' WHERE id='a'",
  "UPDATE transactions SET transfer_account_id='gone' WHERE id='a'",
  "UPDATE transactions SET date='2026-02-30' WHERE id='a'",
  "UPDATE transactions SET amount_cents=0.5 WHERE id='a'",
  "UPDATE transactions SET amount_cents=9007199254740992 WHERE id='a'",
  "UPDATE transactions SET transfer_account_id=NULL WHERE id='a'",
  "UPDATE transactions SET transfer_group_id=NULL WHERE id='a'",
  "UPDATE transactions SET category_id='cat' WHERE id='a'",
  "UPDATE transactions SET transfer_group_id=NULL, transfer_account_id=NULL, origin='transfer' WHERE id='a'",
  "UPDATE transactions SET transfer_group_id='other' WHERE id='a'",
  "UPDATE transactions SET account_id='right' WHERE id='a'",
  "UPDATE transactions SET transfer_account_id='left' WHERE id='a'",
  "UPDATE transactions SET amount_cents=1 WHERE id='a'",
  "UPDATE transactions SET date='2026-02-03' WHERE id='a'",
  "UPDATE transactions SET notes='different' WHERE id='a'",
  "UPDATE transactions SET recurrence_id='gone' WHERE id='b'",
  "INSERT INTO transactions(id, account_id, date, amount_cents, transfer_account_id, transfer_group_id) VALUES ('c','left','2026-07-22',-1,'right','pair')",
  "UPDATE accounts SET opening_balance_cents=1.5",
  "UPDATE categories SET group_id='gone'",
  "INSERT INTO budgets VALUES('cat','2026-99',10)",
  "INSERT INTO budgets VALUES('gone','2026-01',10)",
  "INSERT INTO payee_categories(normalized_payee,category_id) VALUES('shop','gone')",
  "INSERT INTO category_targets(category_id,kind,amount_cents) VALUES('cat','monthly',-1)",
  "INSERT INTO category_targets(category_id,kind,behavior,amount_cents,start_month) VALUES('cat','monthly','refill',1,'2026-13')",
  "INSERT INTO category_targets(category_id,kind,behavior,amount_cents,start_month,end_month) VALUES('cat','monthly','refill',1,'2026-05','2026-04')",
  "INSERT INTO category_targets(category_id,kind,behavior,amount_cents,start_month,end_month) VALUES('cat','monthly','refill',1,'','2026-04'),('cat','monthly','refill',1,'2026-04',NULL)",
  "INSERT INTO recurrences(id,name,account_id,amount_cents,cadence,next_due_date) VALUES('r','Test','gone',-1,'monthly','2026-07-22')",
];

test.each(invalidEdits)("scoped integrity agrees with full validation for %s", edit => {
  db.insert(schema.accounts).values([{ id: "left", name: "Bank" }, { id: "right", name: "Cash" }]).run();
  db.insert(schema.categoryGroups).values({ id: "group", name: "Needs" }).run();
  db.insert(schema.categories).values({ id: "cat", groupId: "group", name: "Food" }).run();
  db.insert(schema.transactions).values([
    { ...base, id: "a", accountId: "left", transferAccountId: "right", transferGroupId: "pair", amountCents: -5 },
    { ...base, id: "b", accountId: "right", transferAccountId: "left", transferGroupId: "pair", amountCents: 5 },
  ]).run();
  const scope = { transactionIds: ["a"] };
  validateProjectedState(db);
  validateProjectedState(db, scope);
  db.$client.run(edit);
  expect(() => validateProjectedState(db)).toThrow(expect.objectContaining({ code: "projection_invalid" }));
  expect(() => validateProjectedState(db, scope)).toThrow(expect.objectContaining({ code: "projection_invalid" }));
});
