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

test("zero stays a legal amount", () => {
  db.insert(schema.accounts)
    .values({ id: "a1", name: "Checking", kind: "checking" })
    .run();
  db.insert(schema.transactions)
    .values({ ...base, id: "t1", accountId: "a1", amountCents: 0 })
    .run();
  expect(() => validateProjectedState(db)).not.toThrow();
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

test("the database refuses an account kind outside the four and a last4 that is not 1-4 digits", () => {
  expect(() => db.insert(schema.accounts).values({ id: "x", name: "Loan", kind: "loan" as never }).run()).toThrow(/accounts_kind_valid/);
  expect(() => db.insert(schema.accounts).values({ id: "y", name: "Card", last4: "12345" }).run()).toThrow(/accounts_last4_valid/);
  expect(() => db.insert(schema.accounts).values({ id: "z", name: "Card", last4: "77a0" }).run()).toThrow(/accounts_last4_valid/);
  db.insert(schema.accounts).values({ id: "ok", name: "Card", kind: "credit_card", last4: "7730" }).run();
});

// SQL edits, because SQLite stores what a writer that skips the request schemas sends it: 0.5 stays 0.5.
const invalidEdits = [
  ["UPDATE transactions SET account_id='gone' WHERE id='a'", "transactions/a.accountId references missing entity gone"],
  ["UPDATE transactions SET category_id='gone' WHERE id='a'", "transactions/a.categoryId references missing entity gone"],
  ["UPDATE transactions SET recurrence_id='gone' WHERE id='a'", "transactions/a.recurrenceId references missing entity gone"],
  ["UPDATE transactions SET transfer_account_id='gone' WHERE id='a'", "transactions/a.transferAccountId references missing entity gone"],
  ["UPDATE transactions SET date='2026-02-30' WHERE id='a'", "transactions/a.date is not a real YYYY-MM-DD date"],
  ["UPDATE transactions SET amount_cents=0.5 WHERE id='a'", "transactions/a.amountCents must be a whole number of minor units"],
  ["UPDATE transactions SET amount_cents=9007199254740992 WHERE id='a'", "transactions/a.amountCents must be a whole number of minor units"],
  ["UPDATE transactions SET transfer_account_id=NULL WHERE id='a'", "transactions/a must set transferAccountId and transferGroupId together"],
  ["UPDATE transactions SET transfer_group_id=NULL WHERE id='a'", "transactions/a must set transferAccountId and transferGroupId together"],
  ["UPDATE transactions SET category_id='cat' WHERE id='a'", "transactions/a is a transfer leg and cannot carry a category"],
  ["UPDATE transactions SET transfer_group_id=NULL, transfer_account_id=NULL, origin='transfer' WHERE id='a'", "transactions/a has origin transfer but is not a transfer leg"],
  ["UPDATE transactions SET transfer_group_id='other' WHERE id='a'", "must contain exactly two legs"],
  ["UPDATE transactions SET account_id='right' WHERE id='a'", "transfer pair legs do not mirror each other"],
  ["UPDATE transactions SET transfer_account_id='left' WHERE id='a'", "transfer pair legs do not mirror each other"],
  ["UPDATE transactions SET amount_cents=1 WHERE id='a'", "transfer pair legs do not mirror each other"],
  ["UPDATE transactions SET date='2026-02-03' WHERE id='a'", "transfer pair legs do not mirror each other"],
  ["UPDATE transactions SET notes='different' WHERE id='a'", "transfer pair legs do not mirror each other"],
  ["UPDATE transactions SET recurrence_id='gone' WHERE id='b'", "transactions/b.recurrenceId references missing entity gone"],
  ["INSERT INTO transactions(id, account_id, date, amount_cents, transfer_account_id, transfer_group_id) VALUES ('c','left','2026-07-22',-1,'right','pair')", "transfer pair must contain exactly two legs"],
  ["UPDATE accounts SET opening_balance_cents=1.5 WHERE id='left'", "accounts/left.openingBalanceCents must be a whole number of minor units"],
  ["UPDATE categories SET group_id='gone'", "categories/cat.groupId references missing entity gone"],
  ["INSERT INTO budgets VALUES('cat','2026-99',10)", "budgets/cat/2026-99.month is not a real YYYY-MM month"],
  ["INSERT INTO budgets VALUES('cat','2026-07',99.9)", "budgets/cat/2026-07.assignedCents must be a whole number of minor units"],
  ["INSERT INTO budgets VALUES('gone','2026-01',10)", "budgets/gone/2026-01.categoryId references missing entity gone"],
  ["INSERT INTO payee_categories(normalized_payee,category_id) VALUES('shop','gone')", "payee_categories/shop references missing category gone"],
  ["INSERT INTO category_targets(category_id,kind,amount_cents) VALUES('cat','monthly',-1)", "category_targets/cat.amountCents must be a positive whole number of minor units"],
  ["INSERT INTO category_targets(category_id,kind,behavior,amount_cents,start_month) VALUES('cat','monthly','refill',1,'2026-13')", "category_targets/cat.startMonth is not a real YYYY-MM month"],
  ["INSERT INTO category_targets(category_id,kind,behavior,amount_cents,start_month,end_month) VALUES('cat','monthly','refill',1,'2026-05','2026-04')", "category_targets/cat.endMonth is not a real YYYY-MM month on or after its start"],
  ["INSERT INTO category_targets(category_id,kind,behavior,amount_cents,start_month,end_month) VALUES('cat','monthly','refill',1,'','2026-04'),('cat','monthly','refill',1,'2026-04',NULL)", "category_targets/cat has two targets for the same month"],
  ["INSERT INTO recurrences(id,name,account_id,amount_cents,cadence,next_due_date) VALUES('r','Test','gone',-1,'monthly','2026-07-22')", "recurrences/r.accountId references missing entity gone"],
  ["INSERT INTO recurrences(id,name,account_id,amount_cents,cadence,next_due_date) VALUES('r','Rent','left',-1234.5,'monthly','2026-08-01')", "recurrences/r.amountCents must be a non-zero whole number of minor units"],
] as const;

test.each(invalidEdits)("%s is refused, with the row and rule named, in full and scoped checks", (edit, reason) => {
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
  const refusal = expect.objectContaining({ code: "projection_invalid", message: expect.stringContaining(reason) });
  expect(() => validateProjectedState(db)).toThrow(refusal);
  expect(() => validateProjectedState(db, scope)).toThrow(refusal);
});
