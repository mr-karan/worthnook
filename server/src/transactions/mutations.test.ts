import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { beforeEach, describe, expect, test } from "vitest";

import * as schema from "../db/schema.ts";
import type { Db } from "../db/index.ts";
import type { NewTransaction } from "../db/schema.ts";
import { createTransaction, patchTransaction } from "./mutations.ts";
import { memoryDatabase } from "../db/test_database.ts";

function makeDb(): Db {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  return db as unknown as Db;
}

const at = 1_700_000_000_000;
let db: Db;

beforeEach(() => {
  db = makeDb();
  db.insert(schema.accounts)
    .values({ id: "acc-1", name: "acc-1", openingBalanceCents: 0, createdAt: at })
    .run();
  db.insert(schema.categoryGroups)
    .values({ id: "grp-1", name: "grp", isIncome: false, sortOrder: 0 })
    .run();
  for (const id of ["cat-groc", "cat-other"]) {
    db.insert(schema.categories)
      .values({ id, name: id, groupId: "grp-1", hidden: false, sortOrder: 0 })
      .run();
  }
});

function learnedRule(payee: string, categoryId: string, id = "rule-learned") {
  db.insert(schema.rules)
    .values({
      id,
      name: `Learned: ${payee} → ${categoryId}`,
      enabled: true,
      stage: "main",
      priority: 100,
      triggerType: "learned",
      triggerPayload: JSON.stringify({
        match: "all",
        conditions: [{ field: "payee", op: "is", value: payee.toLowerCase() }],
      }),
      actionPayload: JSON.stringify({
        actions: [{ type: "set_category", value: categoryId }],
      }),
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

function newRow(over: Partial<NewTransaction> = {}): NewTransaction {
  return {
    id: over.id ?? "txn-1",
    accountId: "acc-1",
    categoryId: null,
    payeeName: "Blinkit",
    amountCents: -12300,
    date: "2026-09-01",
    cleared: false,
    origin: "manual",
    createdAt: at,
    updatedAt: at,
    ...over,
  } as NewTransaction;
}

describe("patchTransaction rules", () => {
  test("an edit re-runs the rules engine", () => {
    const created = createTransaction(db, newRow(), new Set(["accountId"]));
    expect(created.categoryId).toBeNull();
    // Edit notes so the engine runs.
    learnedRule("Blinkit", "cat-groc");
    const outcome = patchTransaction(db, created.id, { notes: "n" });
    expect(outcome.ok).toBe(true);
    expect(outcome.ok && outcome.transaction.categoryId).toBe("cat-groc");
  });

  test("an explicit category edit wins over the rule", () => {
    learnedRule("Blinkit", "cat-groc");
    const created = createTransaction(db, newRow(), new Set(["accountId"]));
    expect(created.categoryId).toBe("cat-groc");
    const outcome = patchTransaction(db, created.id, { categoryId: "cat-other" });
    expect(outcome.ok).toBe(true);
    expect(outcome.ok && outcome.transaction.categoryId).toBe("cat-other");
  });

  test("a rule on a reconciled row changes only its notes", () => {
    db.insert(schema.accounts)
      .values({ id: "acc-2", name: "acc-2", openingBalanceCents: 0, createdAt: at })
      .run();
    db.insert(schema.transactions)
      .values(newRow({ categoryId: "cat-other", reconciled: true, cleared: true }))
      .run();
    db.insert(schema.rules)
      .values({
        id: "rule-all",
        name: "Every field",
        enabled: true,
        stage: "main",
        priority: 100,
        triggerType: "manual",
        triggerPayload: JSON.stringify({ match: "all", conditions: [] }),
        actionPayload: JSON.stringify({
          actions: [
            { type: "set_account", value: "acc-2" },
            { type: "set_payee", value: "Renamed" },
            { type: "set_category", value: "cat-groc" },
            { type: "set_notes", value: { mode: "append", text: "ruled" } },
          ],
        }),
        createdAt: at,
        updatedAt: at,
      })
      .run();
    const outcome = patchTransaction(db, "txn-1", { notes: "typed" });
    expect(outcome.ok).toBe(true);
    expect(outcome.ok && outcome.transaction).toMatchObject({
      accountId: "acc-1",
      payeeName: "Blinkit",
      categoryId: "cat-other",
      notes: "typed",
    });
  });
});

/** A create is one operation: a partial failure must leave nothing, or the client retries and double-books. */
describe("createTransaction is one command", () => {
  const AMEX_SMS = "UPI-AMERICAN EXPRESS-AEBC378282246310005@SC-SCBL0036051-548592736988-P";

  beforeEach(() => {
    db.insert(schema.accounts)
      .values({
        id: "amex",
        name: "Amex Platinum",
        kind: "credit_card",
        openingBalanceCents: 0,
        createdAt: at,
      })
      .run();
  });

  function cardBill() {
    return newRow({ id: "pay-1", payeeName: AMEX_SMS, amountCents: -14_001_00 });
  }

  test("an unambiguous card bill is converted to a transfer on the way in", () => {
    const created = createTransaction(db, cardBill(), new Set(["accountId"]));
    expect(created.transferGroupId).toBeTruthy();
    expect(created.transferAccountId).toBe("amex");
    expect(db.select().from(schema.transactions).all()).toHaveLength(2);
  });

  test("the category the ledger implies is filled inside the same command", () => {
    // The follow-up patch reads the uncommitted insert, proving the create is one transaction.
    for (const [i, id] of ["hist-1", "hist-2"].entries()) {
      db.insert(schema.transactions)
        .values(newRow({ id, payeeName: "Nykaa", categoryId: "cat-groc", date: `2026-08-0${i + 1}` }))
        .run();
    }

    const created = createTransaction(
      db,
      newRow({ id: "fresh", payeeName: "Nykaa" }),
      new Set(["accountId"]),
    );
    expect(created.categoryId).toBe("cat-groc");
    const stored = db
      .select()
      .from(schema.transactions)
      .where(eq(schema.transactions.id, "fresh"))
      .get();
    expect(stored?.categoryId).toBe("cat-groc");
  });

  test("a failed conversion leaves no committed debit behind", () => {
    // The synthetic leg cannot be written; the bank debit must not survive as an ordinary expense.
    db.run(
      sql`CREATE TRIGGER fail_transfer_leg BEFORE INSERT ON transactions
          WHEN NEW.origin = 'transfer'
          BEGIN SELECT RAISE(ABORT, 'injected write failure'); END`,
    );

    expect(() => createTransaction(db, cardBill(), new Set(["accountId"]))).toThrow(
      /injected write failure/,
    );
    expect(db.select().from(schema.transactions).all()).toEqual([]);
  });
});
