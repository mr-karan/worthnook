import { eq } from "drizzle-orm";
import { beforeEach, expect, test } from "vitest";

import * as schema from "../db/schema.ts";
import type { Db } from "../db/index.ts";
import { type DbOrTx, recordCommand } from "./command.ts";
import { migratedTestDb } from "../db/test_database.ts";

let db: Db;

beforeEach(() => {
  db = migratedTestDb();
});

function account(id: string, name: string) {
  return {
    id,
    name,
    kind: "checking" as const,
    openingBalanceCents: 0,
    archived: false,
    sortOrder: 0,
    createdAt: 1,
  };
}

test("a command commits every write in one transaction", () => {
  recordCommand(db, (tx) => {
    tx.insert(schema.accounts).values(account("a1", "One")).run();
    tx.insert(schema.accounts).values(account("a2", "Two")).run();
  });
  expect(db.select().from(schema.accounts).all()).toHaveLength(2);
});

test("a failed command leaves no partial write behind", () => {
  expect(() =>
    recordCommand(db, (tx) => {
      tx.insert(schema.accounts).values(account("a1", "One")).run();
      throw new Error("domain rejected the command");
    }),
  ).toThrow("domain rejected the command");
  expect(db.select().from(schema.accounts).all()).toHaveLength(0);
});

test("a nested command joins the outer transaction instead of committing early", () => {
  expect(() =>
    recordCommand(db, (tx) => {
      recordCommand(tx, (inner) => {
        inner.insert(schema.accounts).values(account("a1", "One")).run();
      });
      throw new Error("outer command failed after the nested write");
    }),
  ).toThrow("outer command failed after the nested write");
  expect(db.select().from(schema.accounts).all()).toHaveLength(0);
});

test("a command returns the callback result", () => {
  const created = recordCommand(db, (tx) => {
    tx.insert(schema.accounts).values(account("a1", "One")).run();
    return "a1";
  });
  expect(created).toBe("a1");
});

function orphanTransaction(id: string) {
  return {
    id,
    accountId: "no-such-account",
    amountCents: -1000,
    date: "2026-01-01",
    createdAt: 1,
    updatedAt: 1,
  };
}

test("an escaped command handle cannot write after the command returns", () => {
  const escaped = recordCommand(db, (tx) => () => {
    tx.insert(schema.transactions).values(orphanTransaction("t1")).run();
  });
  expect(escaped).toThrow(/command has ended/);
  expect(db.select().from(schema.transactions).all()).toHaveLength(0);
});

test("a nested command handle is sealed while the outer command keeps writing", () => {
  let escaped!: () => void;
  recordCommand(db, (tx) => {
    recordCommand(tx, (inner) => {
      escaped = () => {
        inner.insert(schema.transactions).values(orphanTransaction("t2")).run();
      };
    });
    tx.insert(schema.accounts).values(account("a1", "One")).run();
  });
  expect(escaped).toThrow(/command has ended/);
  expect(db.select().from(schema.accounts).all()).toHaveLength(1);
  expect(db.select().from(schema.transactions).all()).toHaveLength(0);
});

test("an async callback is refused and its continuation cannot write", async () => {
  let outcome: unknown = "the callback never resumed";
  let signalResumed!: () => void;
  const resumed = new Promise<void>((resolve) => {
    signalResumed = resolve;
  });

  expect(() =>
    // @ts-expect-error a command callback must be synchronous
    recordCommand(db, async (tx: DbOrTx) => {
      await Promise.resolve();
      try {
        tx.insert(schema.transactions).values(orphanTransaction("t3")).run();
        outcome = "the escaped continuation wrote to the database";
      } catch (error) {
        outcome = error;
      }
      signalResumed();
    }),
  ).toThrow(/synchronous/);

  await resumed;
  expect(String(outcome)).toMatch(/command has ended/);
  expect(db.select().from(schema.transactions).all()).toHaveLength(0);
});

test("a scoped edit checks the former transfer group and nested unknown writes force full validation", () => {
  db.insert(schema.accounts).values([account("a", "A"), account("b", "B")]).run();
  db.insert(schema.transactions).values([
    { ...orphanTransaction("left"), accountId: "a", transferAccountId: "b", transferGroupId: "pair" },
    { ...orphanTransaction("right"), amountCents: 1000, accountId: "b", transferAccountId: "a", transferGroupId: "pair" },
  ]).run();
  const scope = { transactionIds: ["left"] };
  expect(() => recordCommand(db, tx => {
    tx.update(schema.transactions).set({ transferGroupId: null, transferAccountId: null })
      .where(eq(schema.transactions.id, "left")).run();
  }, scope)).toThrow(/exactly two legs/);
  expect(() => recordCommand(db, tx => {
    recordCommand(tx, nested => nested.insert(schema.transactions).values(orphanTransaction("bad")).run());
  }, scope)).toThrow(/missing entity/);
  expect(db.select().from(schema.transactions).all().map(t => t.transferGroupId)).toEqual(["pair", "pair"]);
});
