import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { beforeEach, expect, test } from "vitest";

import * as schema from "./schema.ts";
import type { Db } from "./index.ts";
import { isValidYm, isValidYmd } from "../time.ts";
import { validateProjectedState } from "./integrity.ts";
import { memoryDatabase } from "./test_database.ts";

let db: Db;

beforeEach(() => {
  db = drizzle(memoryDatabase(), { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
});

const base = {
  date: "2026-07-22",
  cleared: false,
  reconciled: false,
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

  txn({ reconciled: true, cleared: false });
  expect(() => validateProjectedState(db)).toThrow(/reconciled but not cleared/);

  txn({ rewardPointsUsed: -1 });
  expect(() => validateProjectedState(db)).toThrow(/rewardPointsUsed cannot be negative/);

  txn({ date: "2026-02-30" });
  expect(() => validateProjectedState(db)).toThrow(/not a real YYYY-MM-DD date/);
});

// integer("amount_cents") is an affinity, not a constraint: SQLite stores 0.5 as a REAL.
// Request schemas reject fractions, so writers that bypass them need the rule here.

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
    .set({
      openingBalanceCents: 10,
      reconciledBalanceCents: 10.5,
      reconciledAt: 1,
    })
    .where(eq(schema.accounts.id, "a1"))
    .run();
  expect(() => validateProjectedState(db)).toThrow(
    /accounts\/a1\.reconciledBalanceCents must be a whole number of minor units/,
  );
  db.update(schema.accounts)
    .set({ reconciledBalanceCents: null, reconciledAt: null })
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
      accountId: "a1",
      amountCents: -1234.5,
      cadence: "monthly",
      nextDate: "2026-08-01",
    })
    .run();
  expect(() => validateProjectedState(db)).toThrow(
    /recurrences\/r1\.amountCents must be a whole number of minor units/,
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

test("tag links accept arbitrary entity ids", () => {
  const transactionId = 'row"\\\n';
  const tagId = 'tag/é';
  db.insert(schema.accounts).values({ id: "bank", name: "Bank" }).run();
  db.insert(schema.transactions).values({ id: transactionId, accountId: "bank", amountCents: 0, date: "2026-01-01" }).run();
  db.insert(schema.tags).values({ id: tagId, name: "Tag" }).run();
  db.insert(schema.transactionTags).values({ transactionId, tagId }).run();
  expect(() => validateProjectedState(db)).not.toThrow();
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
